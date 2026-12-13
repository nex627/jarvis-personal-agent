/**
 * docs/263 — 写入意图解析（确定性前端规则，零依赖）
 *
 * 设计要点：解析的是**用户的输入**，不是模型的输出。
 * 模型输出不可信（它会编「设好了」）；用户的输入是可信的写入意图源。
 *
 * 浏览器：window.JarvisIntents
 * Node（验收脚本）：require('./intents.js')
 */
(function (root, factory) {
  // 不做 module.exports：项目 type=module，require 会拿到空 namespace。
  // 浏览器与 Node 验收脚本统一从 globalThis.JarvisIntents 取。
  root.JarvisIntents = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 触发词按类型分组；匹配时长词优先，避免「帮我记下」被「帮我记」切成两半
  const TRIGGERS = {
    goal: ['定个目标', '定个目标', '目标是', '我要在'],
    record: ['记一笔', '花了', '收入', '支出'],
    task: ['帮我记下', '提醒我', '要记得', '帮我记', '记一下', '记下', '待办', '记得'],
  };
  const ORDER = ['goal', 'record', 'task'];

  // 模型空口承诺的常见措辞。只在「用户有写入意图 + 模型说了这些 + 库里没回执」三条件同时成立时标注。
  const PROMISE_WORDS = [
    '设好了', '设置好了', '设好了的', '已设置', '已设定', '已安排', '已提醒',
    '已记录', '已添加', '已记下', '记下了', '已写入', '帮你设好', '帮你记下',
    '提醒你了', '已经设', '已经记', '搞定了', '办好了',
  ];

  const TYPE_META = {
    task: { label: '待办', domain: 'assistant', table: '/api/tasks' },
    record: { label: '记录', domain: 'wealth', table: '/api/records' },
    goal: { label: '目标', domain: 'wealth', table: '/api/goals' },
  };

  function hasPromise(text) {
    const s = String(text || '');
    return PROMISE_WORDS.some((w) => s.includes(w));
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  /** 解析时间短语。返回 null 表示这句话里没有可用时间。 */
  function parseTime(text, baseMs) {
    const s = String(text || '');
    const now = baseMs ? new Date(baseMs) : new Date();

    let dayOffset = null;
    if (/今天/.test(s)) dayOffset = 0;
    else if (/明天/.test(s)) dayOffset = 1;
    else if (/后天/.test(s)) dayOffset = 2;

    let hour = null, minute = 0, matched = '', prefix = '';
    let m = s.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (m) {
      hour = Number(m[1]); minute = Number(m[2]); matched = m[0]; prefix = s.slice(0, m.index);
    } else {
      m = s.match(/(\d{1,2})\s*点(半)?/);
      if (m) {
        hour = Number(m[1]); minute = m[2] ? 30 : 0; matched = m[0]; prefix = s.slice(0, m.index);
      }
    }

    if (dayOffset === null && !matched) return null;

    const d = new Date(now.getTime());
    if (dayOffset !== null) d.setDate(d.getDate() + dayOffset);

    if (matched) {
      if (/晚上|夜里|晚/.test(prefix) && hour < 12) hour += 12;
      else if (/下午|傍晚/.test(prefix) && hour < 12) hour += 12;
      else if (/早上|上午/.test(prefix) && hour === 12) hour = 0;
      d.setHours(hour, minute, 0, 0);
    } else {
      // 只有「明天」没有时点：默认 09:00，卡片上如实显示
      d.setHours(9, 0, 0, 0);
    }

    const due = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const dayLabel = dayOffset === 0 ? '今天' : dayOffset === 1 ? '明天' : dayOffset === 2 ? '后天' : '';
    return { due, label: dayLabel ? `${dayLabel} ${pad(d.getHours())}:${pad(d.getMinutes())}` : due, matched, explicit: !!matched };
  }

  function cleanTitle(text, type, timeMatched, amountText) {
    let s = String(text || '');
    const words = [...TRIGGERS[type]].sort((a, b) => b.length - a.length);
    for (const w of words) s = s.split(w).join('');
    for (const w of ['提醒我', '帮我', '一下', '今天', '明天', '后天', '早上', '上午', '下午', '晚上', '夜里', '傍晚']) s = s.split(w).join('');
    if (timeMatched) s = s.split(timeMatched).join('');
    if (amountText) s = s.split(amountText).join('');
    // 收入/支出这类金额词本身不是内容（如「记一笔 收入 5000」）
    if (type === 'record') s = s.split('收入').join('').split('进账').join('').split('支出').join('');
    s = s.replace(/[，,。！!？?、；;：: "~"'()（）]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s;
  }

  /**
   * 解析用户输入，命中写入意图返回卡片描述，否则返回 null。
   * @param {string} text 用户输入原文
   * @param {number} [baseMs] 用于计算相对日期的基准时间（验收时固定，便于断言）
   */
  function parse(text, baseMs) {
    const s = String(text || '').trim();
    if (!s) return null;

    let type = null, trigger = '';
    for (const t of ORDER) {
      const words = [...TRIGGERS[t]].sort((a, b) => b.length - a.length);
      const hit = words.find((w) => s.includes(w));
      if (hit) { type = t; trigger = hit; break; }
    }
    if (!type) return null;

    const time = parseTime(s, baseMs);
    const am = s.match(/(\d+(?:\.\d+)?)\s*(?:元|块|¥|￥)/);
    const title = cleanTitle(s, type, time && time.matched, am && am[0]);
    if (!title) return null; // 只说了触发词，没内容 → 不出卡，避免空标题写库

    const meta = TYPE_META[type];
    const card = {
      type,
      label: meta.label,
      title,
      domain: meta.domain,
      table: meta.table,
      trigger,
      due_at: type === 'task' && time ? time.due : null,
      time_label: time ? time.label : null,
      explicit_time: time ? time.explicit : false,
    };

    if (type === 'record') {
      card.kind = /收入|进账/.test(s) ? 'income' : 'expense';
      card.amount = am ? Number(am[1]) : null;
    }
    return card;
  }

  /** 由卡片描述生成写库 payload（与 app.html 的写入口径逐字一致）。 */
  function payload(card) {
    if (card.type === 'task') {
      return { title: card.title, domain: card.domain, status: 'pending', due_at: card.due_at || null };
    }
    if (card.type === 'record') {
      const p = { content: card.title, kind: card.kind, domain: card.domain };
      if (card.amount !== null && card.amount !== undefined) p.amount = card.amount;
      return p;
    }
    if (card.type === 'goal') {
      return { title: card.title, domain: card.domain, status: 'active' };
    }
    return null;
  }

  // ── docs/266：从模型回复里提取应用定义标签 ──────────────────────
  // 与 docs/264 同一套心智：标签只是**待确认建议**，不点「创建」一行都不写。
  // 这里只做骨架校验（够不够渲染卡片）；字段类型/select/ref 由服务端 validateSchema 定生死。
  const APP_RE = /<!--\s*JARVIS_APP\s*:\s*([\s\S]*?)\s*-->/;
  const APP_ID_RE = /^[a-z][a-z0-9_]{1,31}$/;

  /**
   * @returns {{app: object|null, text: string, reason?: string}}
   */
  function extractApp(content) {
    const raw = String(content == null ? '' : content);
    const m = raw.match(APP_RE);
    if (!m) return { app: null, text: raw };
    const text = raw.replace(APP_RE, '').trim();
    let data;
    try { data = JSON.parse(m[1]); } catch (e) {
      return { app: null, text, reason: 'bad-json' };
    }
    if (!data || typeof data !== 'object' || data.v !== 1) return { app: null, text, reason: 'bad-version' };
    if (data.action !== 'create') return { app: null, text, reason: 'bad-action' };
    const s = data.app && typeof data.app === 'object' ? data.app : null;
    if (!s) return { app: null, text, reason: 'bad-app' };

    const id = String(s.id == null ? '' : s.id).trim();
    if (!APP_ID_RE.test(id)) return { app: null, text, reason: 'bad-id' };
    const title = String(s.title == null ? '' : s.title).trim();
    if (!title || title.length > 20) return { app: null, text, reason: 'bad-title' };

    const ents = s.entities && typeof s.entities === 'object' ? s.entities : null;
    if (!ents || !Object.keys(ents).length) return { app: null, text, reason: 'bad-entities' };

    const entities = [];
    for (const [ek, ent] of Object.entries(ents)) {
      if (!APP_ID_RE.test(ek)) return { app: null, text, reason: 'bad-entity-key' };
      const fields = Array.isArray(ent?.fields) ? ent.fields : [];
      if (!fields.length) return { app: null, text, reason: 'bad-fields' };
      entities.push({
        key: ek,
        label: String(ent?.label || ek).slice(0, 20),
        fields: fields.map((f) => ({
          key: String(f?.key || ''),
          label: String(f?.label || f?.key || ''),
          type: String(f?.type || ''),
          required: f?.required === true,
          options: Array.isArray(f?.options) ? f.options.map(String).slice(0, 20) : null,
          target: f?.target ? String(f.target) : null,
        })),
      });
    }

    // raw 原样带上：提交时交给服务端做权威校验，前端不重写定义
    return { app: { id, title, icon: s.icon ? String(s.icon).slice(0, 16) : null, entities, raw: s }, text };
  }

  // ── docs/264：从模型回复里提取意图标签 ────────────────────────────
  // 标签是**不可信输入**：只认白名单字段，绝不把模型给的对象直接写库。
  // 返回 { card, text }：card 为 null 时 text 为原文；命中时 text 已剥离标签。
  const INTENT_RE = /<!--\s*JARVIS_INTENT\s*:\s*([\s\S]*?)\s*-->/;
  const LABEL_BY_TYPE = { task: '待办', record: '一笔', goal: '目标' };

  function validDate(s) {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return false;
    const [d, t] = s.split(' ');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi] = t.split(':').map(Number);
    const dt = new Date(y, mo - 1, da, h, mi, 0, 0);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === da &&
      h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
  }

  /**
   * 从模型回复正文中提取一个 JARVIS_INTENT 标签并校验。
   * @returns {{card: object|null, text: string, reason?: string}}
   */
  function extractIntent(content) {
    const raw = String(content == null ? '' : content);
    const m = raw.match(INTENT_RE);
    if (!m) return { card: null, text: raw };
    const text = raw.replace(INTENT_RE, '').trim();
    let data;
    try { data = JSON.parse(m[1]); } catch (e) {
      return { card: null, text, reason: 'bad-json' };
    }
    if (!data || typeof data !== 'object' || data.v !== 1) return { card: null, text, reason: 'bad-version' };
    const type = data.type;
    if (!TYPE_META[type]) return { card: null, text, reason: 'bad-type' };
    const title = String(data.title == null ? '' : data.title).trim();
    if (!title || title.length > 80) return { card: null, text, reason: 'bad-title' };

    const meta = TYPE_META[type];
    const due = typeof data.due_at === 'string' && data.due_at.trim() ? data.due_at.trim() : null;
    const dueOk = due === null || validDate(due);
    const card = {
      type,
      label: LABEL_BY_TYPE[type] || meta.label,
      title,
      domain: meta.domain,
      table: meta.table,
      trigger: 'model-intent',
      due_at: dueOk ? due : null,
      time_label: dueOk ? due : null,
      explicit_time: !!dueOk,
      time_unconfirmed: !!due && !dueOk,
    };
    if (type === 'record') {
      // 模型可给 amount（数字）；非法则忽略，写入时省略金额字段
      const am = Number(data.amount);
      card.kind = data.kind === 'income' ? 'income' : 'expense';
      card.amount = Number.isFinite(am) && am > 0 ? am : null;
    }
    return { card, text, ...(dueOk ? {} : { reason: due ? 'bad-time' : 'no-time' }) };
  }

  return { parse, payload, hasPromise, parseTime, extractIntent, extractApp, TRIGGERS, PROMISE_WORDS, TYPE_META };
});
