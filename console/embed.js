/**
 * WeaveEmbed v1 —— 一行代码把 WEAVE 的能力嵌进你自己的页面
 *
 *   <script src="https://<平台域>/sdk/v1/embed.js"></script>
 *   <weave-todo data-token="…" limit="5"></weave-todo>
 *
 * ── 为什么是 Web Component，不是 iframe，也不是微前端 ────────────────────
 *
 *   iframe       拿走你整张页面（外面还套一层壳），强交互场景做不了；
 *   微前端       拿走你的依赖（共用 React 实例，我们升级你要跟着升）；
 *   Web Component 只拿走那一块矩形：真实 DOM、Shadow DOM 物理隔离样式、
 *                不挑技术栈（Vue/Svelte/纯 HTML 都能用）、我们的升级不会
 *                把你弄坏。
 *
 * ── 三条硬约束（文档 §6.2）──────────────────────────────────────────────
 *   · 身份来自 WEAVE，不在这里自建账号；
 *   · 数据一律走 /sdk/v1/embed/*，不缓存、不落 localStorage；
 *   · 失败不白屏 —— 任何错误都渲染成一块可读的提示，并派发 weave:error 事件，
 *     宿主页面可以据此决定灰掉入口还是提示用户重新登录。
 */
(function () {
  'use strict';

  var API = '/sdk/v1/embed';
  var VERSION = 'v1';

  // ---------------------------------------------------------------- 取 token
  // 三种来源，优先级从高到低：属性 > 全局注入 > 父级配置。
  // 生产环境推荐由宿主**服务端**换好 token 再渲染，不要在这里做握手。
  function tokenOf(el) {
    var t = el.getAttribute('data-token');
    if (t) return t;
    if (window.WeaveEmbed && window.WeaveEmbed.token) return window.WeaveEmbed.token;
    return '';
  }

  function call(path, token) {
    return fetch(API + path, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',   // 票据即身份，不依赖第三方 cookie（跨域时 cookie 也带不过去）
    })
      .then(function (res) {
        return res.json().catch(function () {
          return { ok: false, code: 'bad_response' };
        }).then(function (data) {
          if (!res.ok || data.ok === false) {
            var err = new Error(data.reason || data.code || ('http_' + res.status));
            err.code = data.code || ('http_' + res.status);
            err.status = res.status;
            throw err;
          }
          return data;
        });
      })
      .catch(function (e) {
        if (e.code) throw e;
        var err = new Error('连不上底座：' + (e && e.message ? e.message : e));
        err.code = 'base_unavailable';
        throw err;
      });
  }

  // 入站调用（应用 → 智能层）用 POST。与 call() 共用错误归一化，只是方法/body 不同。
  // 58 §4.1.1：POST /sdk/v1/embed/agent/:id/invoke，票据即身份，不依赖 cookie。
  function callPost(path, token, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(body || {}),
    })
      .then(function (res) {
        return res.json().catch(function () {
          return { ok: false, code: 'bad_response' };
        }).then(function (data) {
          if (!res.ok || data.ok === false) {
            var err = new Error(data.reason || data.code || ('http_' + res.status));
            err.code = data.code || ('http_' + res.status);
            err.status = res.status;
            throw err;
          }
          return data;
        });
      })
      .catch(function (e) {
        if (e.code) throw e;
        var err = new Error('连不上底座：' + (e && e.message ? e.message : e));
        err.code = 'base_unavailable';
        throw err;
      });
  }

  // ---------------------------------------------------------------- 样式
  // 全部走 :host 变量，宿主可以覆盖 --weave-accent 等换成自己的品牌色。
  // 用变量而不是主题类，是因为 Shadow DOM 里的选择器不外泄、外面的也不进来。
  var BASE_CSS = [
    ':host{',
    '  --weave-accent:var(--weave-accent,#0e7490);',
    '  --weave-bg:#ffffff;',
    '  --weave-fg:#101828;',
    '  --weave-muted:#667085;',
    '  --weave-line:#e6e9ef;',
    '  display:block;',
    '  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    '  color:var(--weave-fg);',
    '  font-size:13px;',
    '  line-height:1.5;',
    '}',
    ':host([hidden]){display:none}',
    '.wrap{',
    '  border:1px solid var(--weave-line);',
    '  border-radius:10px;',
    '  background:var(--weave-bg);',
    '  overflow:hidden;',
    '}',
    '.hd{',
    '  display:flex;align-items:center;justify-content:space-between;',
    '  gap:8px;padding:10px 14px;border-bottom:1px solid var(--weave-line);',
    '}',
    '.hd b{font-size:13px;font-weight:600;letter-spacing:.01em}',
    '.hd .cnt{font-size:11px;color:var(--weave-muted)}',
    '.list{list-style:none;margin:0;padding:0}',
    '.row{',
    '  display:flex;align-items:flex-start;gap:10px;',
    '  padding:10px 14px;border-top:1px solid var(--weave-line);',
    '}',
    '.row:first-child{border-top:0}',
    '.dot{',
    '  width:6px;height:6px;border-radius:50%;margin-top:6px;flex:0 0 auto;',
    '  background:var(--weave-muted);',
    '}',
    '.dot.open{background:#dc2626}',
    '.dot.doing{background:var(--weave-accent)}',
    '.dot.waiting_human{background:#d97706}',
    '.dot.done{background:#16a34a}',
    '.body{flex:1;min-width:0}',
    '.title{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.meta{font-size:11px;color:var(--weave-muted);margin-top:2px}',
    '.st{',
    '  font-size:10px;padding:1px 6px;border-radius:999px;',
    '  border:1px solid var(--weave-line);color:var(--weave-muted);flex:0 0 auto;margin-top:2px;',
    '}',
    '.st.open{color:#b42318;border-color:#fecdca;background:#fef3f2}',
    '.st.doing{color:var(--weave-accent);border-color:#a5f3fc;background:#ecfeff}',
    '.st.waiting_human{color:#b54708;border-color:#fedf89;background:#fffaeb}',
    '.st.done{color:#067647;border-color:#abefc6;background:#ecfdf3}',
    '.empty,.err{padding:20px 14px;font-size:12px;color:var(--weave-muted);text-align:center}',
    '.err{color:#b42318}',
    '.err code{background:#fef3f2;padding:1px 4px;border-radius:4px;font-size:11px}',
    '.ft{padding:8px 14px;border-top:1px solid var(--weave-line);text-align:right}',
    '.ft a{font-size:11px;color:var(--weave-accent);text-decoration:none}',
    '.ft a:hover{text-decoration:underline}',
    '@media (prefers-color-scheme:dark){',
    '  :host{--weave-bg:#0f1620;--weave-fg:#e6edf5;--weave-muted:#8b98a9;--weave-line:#25303d}',
    '}',
  ].join('\n');

  var STATUS_CN = { open: '待接', doing: '进行中', waiting_human: '待人', done: '完成', rejected: '退回' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    return (d.getMonth() + 1) + '-' + d.getDate();
  }

  // ---------------------------------------------------------------- 品牌名（07 P1-16）
  // 服务端在 /sdk/v1/embed/* 的响应里下发 brand。组件只渲染接口给的值，
  // 不硬编码品牌词 —— 运营改 appearance.aiName 后不用重发 SDK、不用重启。
  // 接口没给（旧版底座）时回落到中性文案，绝不猜一个名字出来。
  function brandOf(data) {
    var b = data && data.brand;
    if (typeof b === 'string' && b.trim()) return b.trim();
    if (b && typeof b.name === 'string' && b.name.trim()) return b.name.trim();
    return '智能助理';
  }

  // ---------------------------------------------------------------- 基类
  // 所有 weave-* 元素共享：Shadow DOM 初始化、错误渲染、事件派发。
  function baseClass(tag) {
    return class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this._root = this.shadowRoot;
        this._state = 'idle';
      }

      // 宿主页面监听：el.addEventListener('weave:error', e => e.detail.code)
      emit(name, detail) {
        this.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true, composed: true }));
      }

      paint(html, extraCss) {
        this._root.innerHTML =
          '<style>' + BASE_CSS + (extraCss || '') + '</style>' + html;
      }

      fail(e) {
        this._state = 'error';
        var code = (e && e.code) || 'unknown';
        var hint = {
          unauthenticated: '票据无效或已过期，请重新从 WEAVE 进入',
          app_suspended: '该应用已被平台停用',
          org_mismatch: '当前账号不属于该应用的组织',
          base_unavailable: '连不上 WEAVE，稍后重试',
        }[code] || (e && e.message) || '加载失败';
        this.paint(
          '<div class="wrap"><div class="err">' + esc(hint) +
          '<br><code>' + esc(code) + '</code></div></div>'
        );
        this.emit('weave:error', { code: code, message: hint });
      }
    };
  }

  // ---------------------------------------------------------------- <weave-todo>
  var TodoEl = (function () {
    var Base = baseClass('weave-todo');
    return class extends Base {
      static get observedAttributes() { return ['data-token', 'limit', 'title', 'href']; }

      connectedCallback() { this.load(); }
      attributeChangedCallback(name, oldV, newV) {
        if (oldV === newV || this._state === 'idle') return;
        this.load();
      }

      load() {
        var self = this;
        var token = tokenOf(this);
        var limit = Math.min(Math.max(parseInt(this.getAttribute('limit') || '5', 10) || 5, 1), 50);
        if (!token) {
          this.fail({ code: 'unauthenticated', message: '缺少 data-token' });
          return;
        }
        this._state = 'loading';
        this.paint(
          '<div class="wrap"><div class="empty">加载中…</div></div>'
        );
        call('/tasks/mine?limit=' + limit, token)
          .then(function (data) {
            self._state = 'ready';
            self.render(data.items || [], limit);
            self.emit('weave:ready', { count: (data.items || []).length });
          })
          .catch(function (e) { self.fail(e); });
      }

      render(items, limit) {
        var title = this.getAttribute('title') || '我的待办';
        var href = this.getAttribute('href') || '/workbench';
        var head =
          '<div class="hd"><b>' + esc(title) + '</b>' +
          '<span class="cnt">' + items.length + ' 条</span></div>';

        if (!items.length) {
          this.paint(
            '<div class="wrap">' + head +
            '<div class="empty">没有待办，清空了。</div></div>'
          );
          return;
        }

        var rows = items.map(function (t) {
          var st = t.status || 'open';
          return (
            '<li class="row">' +
              '<span class="dot ' + esc(st) + '"></span>' +
              '<div class="body">' +
                '<div class="title">' + esc(t.title) + '</div>' +
                '<div class="meta">' + esc(t.type || 'generic') +
                  ' · ' + esc(fmtTime(t.updated_at)) + '</div>' +
              '</div>' +
              '<span class="st ' + esc(st) + '">' + esc(STATUS_CN[st] || st) + '</span>' +
            '</li>'
          );
        }).join('');

        this.paint(
          '<div class="wrap">' + head +
          '<ul class="list">' + rows + '</ul>' +
          '<div class="ft"><a href="' + esc(href) + '" target="_blank" rel="noopener">在工作台打开</a></div>' +
          '</div>'
        );
      }
    };
  })();

  // ---------------------------------------------------------------- <weave-stat>
  // 一个极小的第二组件，用来证明「一行代码」不是只能嵌一块 —— 同一套票据能拼出别的形状。
  var StatEl = (function () {
    var Base = baseClass('weave-stat');
    return class extends Base {
      static get observedAttributes() { return ['data-token']; }

      connectedCallback() { this.load(); }
      // token 常常是页面在事件里后置注入的（登录完才知道），所以必须监听属性，
      // 不能只在 connectedCallback 里读一次 —— 否则先挂载、后给票的场景永远是空的。
      attributeChangedCallback(name, oldV, newV) {
        if (oldV === newV || this._state === 'idle') return;
        this.load();
      }

      load() {
        var self = this;
        var token = tokenOf(this);
        if (!token) { this.fail({ code: 'unauthenticated', message: '缺少 data-token' }); return; }
        call('/stats', token)
          .then(function (d) {
            var s = d.stats || {};
            self._root.innerHTML = '<style>' + BASE_CSS + [
              '.grid{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--weave-line);border-radius:10px;overflow:hidden;background:var(--weave-bg)}',
              '.cell{padding:12px 8px;text-align:center;border-left:1px solid var(--weave-line)}',
              '.cell:first-child{border-left:0}',
              '.n{font-size:18px;font-weight:600;line-height:1.2}',
              '.k{font-size:11px;color:var(--weave-muted);margin-top:2px}',
            ].join('\n') + '</style>' +
              '<div class="grid">' +
                '<div class="cell"><div class="n">' + (s.open || 0) + '</div><div class="k">待接</div></div>' +
                '<div class="cell"><div class="n">' + (s.doing || 0) + '</div><div class="k">进行中</div></div>' +
                '<div class="cell"><div class="n">' + (s.waiting || 0) + '</div><div class="k">待人</div></div>' +
                '<div class="cell"><div class="n">' + (s.done || 0) + '</div><div class="k">完成</div></div>' +
              '</div>';
            self.emit('weave:ready', s);
          })
          .catch(function (e) { self.fail(e); });
      }
    };
  })();

  // ---------------------------------------------------------------- <weave-workbench>
  // 把 stat + todo 拼成一整块工作台。仍只认同一张票据、仍只走 /sdk/v1/embed/*。
  // 两次请求并行，任一失败整块降级成可读错误 —— 不出现「一半有数据一半空白」。
  var WorkbenchEl = (function () {
    var Base = baseClass('weave-workbench');
    return class extends Base {
      static get observedAttributes() { return ['data-token', 'limit', 'href']; }

      connectedCallback() { this.load(); }
      attributeChangedCallback(name, oldV, newV) {
        if (oldV === newV || this._state === 'idle') return;
        this.load();
      }

      load() {
        var self = this, token = tokenOf(this);
        if (!token) { this.fail({ code: 'unauthenticated', message: '缺少 data-token' }); return; }
        var limit = Math.min(Math.max(parseInt(this.getAttribute('limit') || '5', 10) || 5, 1), 50);
        this._state = 'loading';
        this.paint('<div class="wrap"><div class="empty">加载中…</div></div>');
        Promise.all([call('/stats', token), call('/tasks/mine?limit=' + limit, token)])
          .then(function (rs) { self._state = 'ready'; self.render(rs[0], rs[1], limit); })
          .catch(function (e) { self.fail(e); });
      }

      render(statData, todoData, limit) {
        var s = statData.stats || {}, items = todoData.items || [];
        var brand = brandOf(statData);
        var href = this.getAttribute('href') || '/workbench';
        var cells = [
          ['open', '待接'], ['doing', '进行中'], ['waiting', '待人'], ['done', '完成'],
        ].map(function (p) {
          return '<div class="cell"><div class="n">' + (s[p[0]] || 0) + '</div><div class="k">' + p[1] + '</div></div>';
        }).join('');
        var rows = items.map(function (t) {
          var st = t.status || 'open';
          return '<li class="row"><span class="dot ' + esc(st) + '"></span>' +
            '<div class="body"><div class="title">' + esc(t.title) + '</div>' +
            '<div class="meta">' + esc(t.type || 'generic') + ' · ' + esc(fmtTime(t.updated_at)) + '</div></div>' +
            '<span class="st ' + esc(st) + '">' + esc(STATUS_CN[st] || st) + '</span></li>';
        }).join('');
        var extra = [
          '.wb-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px}',
          '.wb-hd b{font-size:13px;font-weight:600}',
          '.wb-hd .cnt{font-size:11px;color:var(--weave-muted)}',
          '.grid{display:grid;grid-template-columns:repeat(4,1fr);border-top:1px solid var(--weave-line);border-bottom:1px solid var(--weave-line);background:var(--weave-bg)}',
          '.cell{padding:12px 8px;text-align:center;border-left:1px solid var(--weave-line)}',
          '.cell:first-child{border-left:0}',
          '.n{font-size:18px;font-weight:600;line-height:1.2}',
          '.k{font-size:11px;color:var(--weave-muted);margin-top:2px}',
          '.ft a{font-size:11px;color:var(--weave-accent);text-decoration:none}',
          '.ft a:hover{text-decoration:underline}',
        ].join('\n');
        this.paint(
          '<div class="wrap">' +
            '<div class="wb-hd"><b>' + esc(brand) + ' · 工作台</b>' +
            '<span class="cnt">' + items.length + ' 条待办</span></div>' +
            '<div class="grid">' + cells + '</div>' +
            (items.length
              ? '<ul class="list">' + rows + '</ul>'
              : '<div class="empty">没有待办，清空了。</div>') +
            '<div class="ft"><a href="' + esc(href) + '" target="_blank" rel="noopener">打开完整工作台</a></div>' +
          '</div>', extra);
        this.emit('weave:ready', { stats: s, count: items.length, brand: brand });
      }
    };
  })();

  // ---------------------------------------------------------------- <weave-agent>
  // 唯一的对话入口对象（26 号：一个对象，先判断再执行）。
  // 名字来自接口下发的 brand，不硬编码；组件只发事件、不自建第二条执行链 ——
  // 真正的判断/执行归底座，避免在接入方页面里复制一套调度。
  var AgentEl = (function () {
    var Base = baseClass('weave-agent');
    return class extends Base {
      static get observedAttributes() { return ['data-token', 'placeholder', 'href']; }

      connectedCallback() { this.load(); }
      attributeChangedCallback(name, oldV, newV) {
        if (oldV === newV || this._state === 'idle') return;
        this.load();
      }

      load() {
        var self = this, token = tokenOf(this);
        if (!token) { this.fail({ code: 'unauthenticated', message: '缺少 data-token' }); return; }
        this._state = 'loading';
        this.paint('<div class="wrap"><div class="empty">加载中…</div></div>');
        call('/stats', token)
          .then(function (d) { self._state = 'ready'; self.render(d); })
          .catch(function (e) { self.fail(e); });
      }

      render(data) {
        var brand = brandOf(data);
        var ph = this.getAttribute('placeholder') || '说点什么，我来安排';
        var href = this.getAttribute('href') || '/workbench';
        var extra = [
          '.ag{display:flex;align-items:center;gap:10px;padding:12px 14px}',
          '.av{width:30px;height:30px;border-radius:9px;flex:0 0 auto;',
          '  background:var(--weave-accent);color:#fff;display:flex;align-items:center;justify-content:center;',
          '  font-size:14px;font-weight:600}',
          '.nm{font-size:13px;font-weight:600}',
          '.sub{font-size:11px;color:var(--weave-muted);margin-top:1px}',
          '.frm{display:flex;gap:8px;padding:0 14px 12px}',
          '.frm input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--weave-line);',
          '  border-radius:8px;background:var(--weave-bg);color:var(--weave-fg);font-size:12px;outline:none}',
          '.frm input:focus{border-color:var(--weave-accent)}',
          '.frm button{padding:8px 14px;border:0;border-radius:8px;background:var(--weave-accent);',
          '  color:#fff;font-size:12px;cursor:pointer}',
          '.frm button:disabled{opacity:.5;cursor:default}',
        ].join('\n');
        this.paint(
          '<div class="wrap">' +
            '<div class="ag"><span class="av">' + esc(brand.slice(0, 1)) + '</span>' +
            '<div><div class="nm">' + esc(brand) + '</div>' +
            '<div class="sub">安排、执行、交付都由我接</div></div></div>' +
            '<form class="frm"><input type="text" placeholder="' + esc(ph) + '" />' +
            '<button type="submit">发送</button></form>' +
          '</div>', extra);
        var self = this;
        var form = this._root.querySelector('.frm');
        form.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var input = form.querySelector('input');
          var text = String(input.value || '').trim();
          if (!text) return;
          // 不在这里自己跑模型：交给宿主决定是跳工作台还是在自己页面里继续。
          self.emit('weave:ask', { text: text, brand: brand, href: href });
          input.value = '';
        });
        this.emit('weave:ready', { brand: brand });
      }
    };
  })();

  // ---------------------------------------------------------------- <weave-invoke>
  // 真正「应用调智能层」的组件（58 §4.1.1）。与 <weave-agent> 的区别：
  //   · weave-agent 只是收集输入、抛 weave:ask 事件，由宿主决定怎么处理（只读壳）；
  //   · weave-invoke 直接 POST 到 invoke 端点，真的让平台智能体干活并显示结果。
  // 用法：<weave-invoke data-token="…" data-agent="agent_video" placeholder="说点什么"></weave-invoke>
  var InvokeEl = (function () {
    var Base = baseClass('weave-invoke');
    return class extends Base {
      static get observedAttributes() { return ['data-token', 'data-agent', 'placeholder']; }

      connectedCallback() { this.ready(); }
      attributeChangedCallback() { if (this._state) this.ready(); }

      ready() {
        var self = this, token = tokenOf(this);
        var agent = this.getAttribute('data-agent');
        if (!token) { this.fail({ code: 'unauthenticated', message: '缺少 data-token' }); return; }
        if (!agent) { this.fail({ code: 'missing_agent', message: '缺少 data-agent' }); return; }
        this._token = token; this._agent = agent;
        this._state = 'ready';
        this.render();
      }

      render(result) {
        var self = this;
        var ph = this.getAttribute('placeholder') || '说点什么，交给智能体';
        var extra = [
          '.iv{padding:12px 14px;border-bottom:1px solid var(--weave-line)}',
          '.iv h4{margin:0 0 3px;font-size:13px}',
          '.iv p{margin:0;font-size:11px;color:var(--weave-muted)}',
          '.frm{display:flex;gap:8px;padding:12px 14px}',
          '.frm input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--weave-line);',
          '  border-radius:8px;background:var(--weave-bg);color:var(--weave-fg);font-size:12px;outline:none}',
          '.frm input:focus{border-color:var(--weave-accent)}',
          '.frm button{padding:8px 14px;border:0;border-radius:8px;background:var(--weave-accent);',
          '  color:#fff;font-size:12px;cursor:pointer}',
          '.frm button:disabled{opacity:.5;cursor:default}',
          '.out{padding:12px 14px;font-size:12px;white-space:pre-wrap;word-break:break-word}',
          '.out pre{margin:6px 0 0;padding:10px;background:var(--weave-bg);border:1px solid var(--weave-line);',
          '  border-radius:8px;font-size:11px;overflow:auto;max-height:220px}',
          '.meta{font-size:11px;color:var(--weave-muted);margin-top:6px}',
        ].join('\n');
        var outHtml = '';
        if (result) {
          var txt = result.output && result.output.result
            ? (typeof result.output.result === 'string' ? result.output.result : JSON.stringify(result.output.result, null, 2))
            : JSON.stringify(result, null, 2);
          var out = result.output || {};
          var usage = result.usage || {};
          outHtml = '<div class="out"><b>智能体返回</b><pre>' + esc(txt) + '</pre>' +
            '<div class="meta">' + esc(out.agent || this._agent) + ' · ' +
            esc(out.model || '') + ' · ' +
            esc(usage.tokens == null ? '' : usage.tokens) + ' tokens' +
            (result.duplicate ? ' · 幂等命中' : '') + '</div></div>';
        }
        this.paint(
          '<div class="wrap">' +
            '<div class="iv"><h4>调用智能层</h4><p>当前智能体：<code>' + esc(this._agent) + '</code></p></div>' +
            '<form class="frm"><input type="text" placeholder="' + esc(ph) + '" />' +
            '<button type="submit">调用</button></form>' + outHtml +
          '</div>', extra);
        var form = this._root.querySelector('.frm');
        var btn = form.querySelector('button');
        form.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var input = form.querySelector('input');
          var text = String(input.value || '').trim();
          if (!text) return;
          btn.disabled = true; btn.textContent = '调用中…';
          callPost('/agent/' + encodeURIComponent(self._agent) + '/invoke', self._token, {
            input: { text: text },
          })
            .then(function (d) { self.render(d); self.emit('weave:invoke', d); })
            .catch(function (e) { self.fail(e); })
            .finally(function () { btn.disabled = false; btn.textContent = '调用'; });
        });
        if (result) this.emit('weave:ready', { agent: this._agent });
      }
    };
  })();

  // ---------------------------------------------------------------- 注册
  if (!window.customElements.get('weave-todo')) window.customElements.define('weave-todo', TodoEl);
  if (!window.customElements.get('weave-stat')) window.customElements.define('weave-stat', StatEl);
  if (!window.customElements.get('weave-workbench')) window.customElements.define('weave-workbench', WorkbenchEl);
  if (!window.customElements.get('weave-agent')) window.customElements.define('weave-agent', AgentEl);
  if (!window.customElements.get('weave-invoke')) window.customElements.define('weave-invoke', InvokeEl);

  /**
   * 命令式入口。适合宿主已经有 DOM 结构、不想写自定义标签的场景：
   *   WeaveEmbed.mount('#todo-box', { token, limit: 8 })
   */
  var WeaveEmbed = {
    version: VERSION,
    token: '',
    mount: function (target, opts) {
      var host = typeof target === 'string' ? document.querySelector(target) : target;
      if (!host) return null;
      var o = opts || {};
      var tags = ['weave-todo', 'weave-stat', 'weave-workbench', 'weave-agent', 'weave-invoke'];
      var tag = tags.indexOf(o.component) >= 0 ? o.component : 'weave-todo';
      var el = document.createElement(tag);
      if (o.token) el.setAttribute('data-token', o.token);
      if (o.agent) el.setAttribute('data-agent', o.agent);
      if (o.limit) el.setAttribute('limit', String(o.limit));
      if (o.title) el.setAttribute('title', o.title);
      if (o.placeholder) el.setAttribute('placeholder', o.placeholder);
      if (o.href) el.setAttribute('href', o.href);
      host.innerHTML = '';
      host.appendChild(el);
      return el;
    },
  };

  window.WeaveEmbed = window.WeaveEmbed || WeaveEmbed;
  // 混合赋值：保留早先设置过的 token（脚本可能在标签之前执行）
  Object.keys(WeaveEmbed).forEach(function (k) {
    if (k === 'token' && window.WeaveEmbed.token && !WeaveEmbed.token) return;
    window.WeaveEmbed[k] = WeaveEmbed[k];
  });
})();
