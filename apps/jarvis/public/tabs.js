/* docs/248：参赛四 tab 共用工具。零依赖，不写平台库、不写引擎库。 */
(function () {
  'use strict';

  // 通用挂载前缀：兼容本地 /、平台 /jarvis/、测试服 /base-test/app/jarvis/。
  const APP_PREFIX = (function () {
    const p = location.pathname || '/';
    if (/\.html$/.test(p)) return p.replace(/\/[^/]+$/, '');
    return p.replace(/\/+$/, '');
  })();

  const PAGES = [
    ['chat', '对话', '◇', 'index.html'],
    ['overview', '概览', '◉', 'overview.html'],
    ['memory', '记忆', '▤', 'memory.html'],
    ['todo', '待办', '☑', 'todo.html'],
    ['tools', '工具', '⚙', 'tools.html'],
    ['settings', '设置', '⋯', 'settings.html'],
    ['board', '四域数据', '◫', 'app.html'],
  ];

  async function api(path, init) {
    const r = await fetch(APP_PREFIX + path, { credentials: 'same-origin', ...(init || {}) });
    if (r.status === 401) { location.href = APP_PREFIX + '/auth/start'; throw new Error('relogin'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) {
      const e = new Error(d.reason || d.error || '请求失败');
      e.code = d.code;
      throw e;
    }
    return d;
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmt(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function setupNav(current) {
    const menu = document.getElementById('nav-menu');
    const btn = document.getElementById('nav-btn');
    if (!menu || !btn) return;
    menu.innerHTML = PAGES.map(([key, label, icon, file]) =>
      `<a href="${APP_PREFIX}/${file}" data-page="${key}"${key === current ? ' class="active"' : ''}><i>${icon}</i>${esc(label)}</a>`
    ).join('');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!menu.contains(e.target)) menu.classList.add('hidden');
    });
  }

  async function boot(current) {
    setupNav(current);
    try {
      await api('/api/me');
      document.querySelectorAll('[data-auth-hide]').forEach((el) => el.classList.remove('hidden'));
      return true;
    } catch (e) {
      if (e && e.message === 'relogin') return false;
      toast('连接失败：' + e.message);
      return false;
    }
  }

  window.JarvisTabs = { APP_PREFIX, PAGES, api, toast, esc, fmt, setupNav, boot };
})();
