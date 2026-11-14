/**
 * BaseSDK v1 —— 产品侧唯一要读的东西
 * 由底座提供：<script src="/base-sdk/v1/base.js"></script>
 *
 * 契约（架构与迁移设计.md §13）：
 *   - 产品不解析 cookie、不查库、不碰模型 key、不知道积分怎么算
 *   - 失败一律返回 {ok:false, code, reason}，绝不抛异常（抛了产品就白屏）
 *   - URL 带版本号；加字段在 v1，改语义开 v2
 */
(function (global) {
  'use strict';
  const API = '/base-sdk/v1';

  async function call(pathname, options) {
    try {
      const res = await fetch(API + pathname, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      const data = await res.json().catch(() => ({ ok: false, code: 'bad_response' }));
      if (!res.ok) {
        // 保留服务端附加字段（例如降级的 task_status / ref_id），不能只回 code + reason，
        // 否则产品侧拿不到「任务已转人工」这个事实。原四个字段语义不变。
        return { ...data, ok: false, code: data.code || 'http_' + res.status,
                 reason: data.reason, status: res.status };
      }
      return { ok: true, ...data, status: res.status };
    } catch (e) {
      // 底座不可达：降级信号，产品侧自行决定灰掉哪个入口，不许白屏
      return { ok: false, code: 'base_unavailable', reason: String(e && e.message || e) };
    }
  }
  const post = (p, body) => call(p, { method: 'POST', body: JSON.stringify(body || {}) });
  const patch = (p, body) => call(p, { method: 'PATCH', body: JSON.stringify(body || {}) });

  function newRefId() {
    return 'ref-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  const BaseSDK = {
    version: 'v1',
    newRefId,

    me: () => call('/me'),

    async requireLogin() {
      const r = await call('/me');
      if (!r.ok && r.code === 'unauthenticated') {
        global.location.href = '/';
        return r;
      }
      return r;
    },

    resources: (type, opts) =>
      call('/resources' + (type ? '?type=' + encodeURIComponent(type) : '')),

    register: (resource) => post('/register', resource),

    agent: {
      /** 重试必须复用同一个 ref_id；重复提交底座返回 duplicate:true，不重复扣费 */
      invoke: (agentId, input, opt) => {
        const o = opt || {};
        return post('/agent/' + encodeURIComponent(agentId), {
          input: input || {},
          ref_id: o.ref_id || newRefId(),
          task_ref: o.task_ref,
          root_ref_id: o.root_ref_id,
          parent_ref_id: o.parent_ref_id,
        });
      },
    },

    tasks: {
      create: (task) => post('/tasks', task),
      mine: () => call('/tasks/mine'),
      update: (id, change) => patch('/tasks/' + encodeURIComponent(id), change),
    },

    avatar: {
      /**
       * 分身调度：任务 → 本人分身 → 可见的产品智能体 → 调用 → 计量。
       * 失败返回结构化对象（不抛异常），任务转 waiting_human 等人接手、不扣积分。
       * 重试必须复用同一个 ref_id；重复提交返回 duplicate。
       */
      dispatch: (payload) => post('/avatar/dispatch', payload || {}),
    },

    /** 调用成功即扣，不因业务结果回滚；要退就发一条负数流水冲正 */
    usage: (payload) => post('/usage', payload),

    logout: async () => {
      try { await fetch('/dev/logout', { method: 'POST' }); } catch (_) { /* 忽略 */ }
      global.location.reload();
    },
  };

  global.BaseSDK = BaseSDK;
})(window);
