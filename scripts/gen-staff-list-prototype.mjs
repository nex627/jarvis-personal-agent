/**
 * 生成「数字员工列表页」重设计原型。
 *
 * 数据不手写：直接读 output/roster.json（来自 GET /api/bot-groups/team-directory 的真实返回），
 * 所以原型里的名字、职位、一句话职责、环节分组、人数全部与线上名册一致。
 *
 * 用法：
 *   node scripts/tmp-roster.mjs          # 先刷新 output/roster.json（需本地 8787 已登录账号）
 *   node scripts/gen-staff-list-prototype.mjs
 * 产物：prototype/staff-list-redesign.html（同时复制到 web/public/prototype/ 便于本地预览）
 */
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'output/roster.json'), 'utf8'));

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const initials = (name) => String(name || '?').slice(0, 1);

function avatar(it) {
  const emoji = it.avatar_emoji || initials(it.name);
  const color = it.avatar_color || '#9a6b32';
  if (it.avatar_url) {
    return `<span class="ava" style="--c:${esc(color)}">
      <img src="${esc(it.avatar_url)}" alt="" loading="lazy"
           onerror="this.remove();this.parentNode.insertAdjacentHTML('beforeend','<b>${esc(emoji)}</b>')">
    </span>`;
  }
  return `<span class="ava" style="--c:${esc(color)}"><b>${esc(emoji)}</b></span>`;
}

function card(it, opts = {}) {
  return `<article class="card${opts.dashed ? ' dashed' : ''}" data-name="${esc(it.name)} ${esc(it.title)}" data-blurb="${esc(it.blurb)}">
    ${avatar(it)}
    <div class="who">
      <h3>${esc(it.name)}</h3>
      <p class="title">${esc(it.title)}</p>
    </div>
    <p class="blurb">${esc(it.blurb)}</p>
    <div class="acts">
      <button type="button" class="summon">叫它来帮忙</button>
      <a class="more" href="#">详情 ›</a>
    </div>
  </article>`;
}

const groups = roster.processGroups || [];
const total = roster.totals?.all ?? groups.reduce((n, g) => n + g.entries.length, 0);
const selfBuilt = roster.selfBuilt || [];

const anchors = [
  `<a class="anchor on" href="#all"><b>全部</b><i>${total}</i></a>`,
  ...groups.map(
    (g) => `<a class="anchor" href="#g-${g.key}"><b>${esc(g.label)}</b><i>${g.entries.length}</i></a>`,
  ),
  selfBuilt.length
    ? `<a class="anchor" href="#g-custom"><b>自建</b><i>${selfBuilt.length}</i></a>`
    : '',
].join('\n');

const sections = groups
  .map(
    (g) => `<section class="sec" id="g-${g.key}">
      <header class="sec-head">
        <h2>${esc(g.label)}</h2>
        <span class="hint">${esc(g.hint || '')}</span>
        <span class="count">${g.entries.length} 位</span>
      </header>
      <div class="grid">
${g.entries.map((it) => card(it)).join('\n')}
      </div>
    </section>`,
  )
  .join('\n');

const customSection = selfBuilt.length
  ? `<section class="sec" id="g-custom">
      <header class="sec-head">
        <h2>自建</h2>
        <span class="hint">你自己建的，只有你这里能看到</span>
        <span class="count">${selfBuilt.length} 位</span>
      </header>
      <div class="grid">
${selfBuilt.map((it) => card(it, { dashed: true })).join('\n')}
      </div>
    </section>`
  : '';

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>数字员工列表页 · 重设计原型</title>
<style>
  :root{
    --bg:#f7f4ee; --card:#fff; --line:#e7dfd1; --line-soft:#f0e9dd;
    --ink:#29251f; --ink-2:#51483b; --muted:#756d62; --faint:#9b8d79;
    --accent:#9a6b32; --accent-deep:#805626; --accent-wash:#fffdf9;
    --radius:18px; --radius-sm:12px;
  }
  *{box-sizing:border-box}
  body{margin:0;background:#efeae0;color:var(--ink);
    font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;
    line-height:1.6;-webkit-font-smoothing:antialiased}
  .stage{max-width:1180px;margin:0 auto;padding:28px 20px 64px}

  /* 顶部说明条（只存在于原型，不进产品） */
  .brief{background:#fff;border:1px solid var(--line);border-radius:var(--radius);
    padding:18px 22px;margin-bottom:18px;box-shadow:0 1px 2px rgba(60,40,20,.04)}
  .brief .tag{display:inline-block;font-size:10px;font-weight:600;color:var(--accent);
    background:#f6efe3;border:1px solid #e8d9be;border-radius:999px;padding:2px 9px;margin-bottom:8px}
  .brief h1{margin:0;font-size:15px;letter-spacing:.01em}
  .brief ul{margin:8px 0 0;padding-left:18px;font-size:12px;color:var(--muted)}
  .brief li{margin:2px 0}
  .brief code{background:#f4efe6;border-radius:4px;padding:0 4px;font-size:11px;color:var(--ink-2)}

  .page{background:var(--bg);border:1px solid var(--line);border-radius:var(--radius);
    overflow:hidden;box-shadow:0 6px 24px rgba(60,40,20,.06)}
  .crumbs{display:flex;align-items:center;gap:8px;padding:13px 24px;
    background:#fff;border-bottom:1px solid var(--line);font-size:11px;color:var(--muted)}
  .crumbs b{color:var(--ink);font-weight:600}
  .crumbs .sep{color:#c9bda9}

  .head{padding:22px 24px 0}
  .head-row{display:flex;align-items:flex-start;gap:16px;flex-wrap:wrap}
  .head h1{margin:0;font-size:21px;letter-spacing:.01em}
  .head p.sub{margin:4px 0 0;font-size:12.5px;color:var(--muted)}
  .head-tools{margin-left:auto;display:flex;gap:8px;align-items:center}
  .search{position:relative}
  .search input{width:268px;height:36px;border:1px solid var(--line);border-radius:10px;
    background:#fff;padding:0 12px 0 32px;font-size:12.5px;color:var(--ink);outline:none}
  .search input:focus{border-color:#c8a675;box-shadow:0 0 0 3px rgba(154,107,50,.08)}
  .search svg{position:absolute;left:10px;top:10px;color:var(--faint)}
  .btn-new{height:36px;border:1px solid var(--line);background:#fff;border-radius:10px;
    padding:0 13px;font-size:12.5px;color:var(--ink-2);cursor:pointer}
  .btn-new:hover{border-color:#c8a675;color:var(--accent-deep)}

  /* 环节锚点条 */
  .anchors{position:sticky;top:0;z-index:5;display:flex;gap:6px;flex-wrap:wrap;
    padding:14px 24px 12px;background:linear-gradient(#f7f4ee 70%,rgba(247,244,238,.86));
    backdrop-filter:blur(6px)}
  .anchor{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;
    border:1px solid var(--line);background:#fff;font-size:12px;color:var(--ink-2);text-decoration:none}
  .anchor i{font-style:normal;font-size:10.5px;color:var(--faint)}
  .anchor:hover{border-color:#c8a675}
  .anchor.on{background:#f6ecdd;border-color:#d9bf95;color:#7e561f}
  .anchor.on i{color:#9a6b32}

  .body{padding:4px 24px 26px}
  .sec{padding-top:18px;scroll-margin-top:64px}
  .sec + .sec{border-top:1px solid var(--line-soft);margin-top:18px}
  .sec-head{display:flex;align-items:baseline;gap:10px;margin-bottom:12px}
  .sec-head h2{margin:0;font-size:14.5px;letter-spacing:.01em}
  .sec-head .hint{font-size:11.5px;color:var(--faint)}
  .sec-head .count{margin-left:auto;font-size:11px;color:var(--faint)}

  .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
  @media (max-width:980px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media (max-width:640px){.grid{grid-template-columns:1fr}.search input{width:100%}}

  .card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;
    display:grid;grid-template-columns:44px 1fr;grid-template-rows:auto 1fr auto;
    column-gap:11px;row-gap:8px;transition:border-color .15s,box-shadow .15s,transform .15s}
  .card:hover{border-color:#d9c6a6;box-shadow:0 4px 16px rgba(90,65,35,.07);transform:translateY(-1px)}
  .card.dashed{border-style:dashed;background:#fffdf9}
  .ava{width:44px;height:44px;border-radius:12px;background:#f0e3cd;border:1px solid #e2d0b2;
    display:grid;place-items:center;overflow:hidden;grid-row:1/3}
  .ava img{width:100%;height:100%;object-fit:cover}
  .ava b{font-size:17px;color:var(--accent-deep)}
  .who{min-width:0}
  .who h3{margin:0;font-size:13.5px;font-weight:650;letter-spacing:.01em}
  .who .title{margin:1px 0 0;font-size:11px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .blurb{grid-column:1/3;margin:0;font-size:12px;color:var(--ink-2);line-height:1.65;
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .acts{grid-column:1/3;display:flex;align-items:center;gap:10px;padding-top:2px}
  .summon{height:28px;padding:0 12px;border-radius:8px;border:1px solid #d9bf95;
    background:#f9f1e3;color:#7e561f;font-size:11.5px;font-weight:600;cursor:pointer}
  .summon:hover{background:#f4e6d0}
  .more{margin-left:auto;font-size:11.5px;color:var(--faint);text-decoration:none}
  .more:hover{color:var(--accent-deep)}

  .empty{display:none;padding:40px 0;text-align:center;font-size:12.5px;color:var(--faint)}
  .foot{padding:14px 24px;border-top:1px solid var(--line);background:#fff;
    font-size:11px;color:var(--faint);display:flex;gap:14px}
</style>
</head>
<body>
<div class="stage">
  <div class="brief">
    <span class="tag">原型 · 不进产品</span>
    <h1>数字员工列表页 · 重设计</h1>
    <ul>
      <li>卡片只回答「找谁」：头像 / 名字 / 职位 / 一句话职责 / 叫它来帮忙 / 详情。删掉状态角标、<code>承接 N 项场景</code>、关键词 chips、会议标签。</li>
      <li>环节从「筛选」改成「分区 + 锚点条」：一屏能滑完 39 位，不用点 9 次筛选；找人找活都用搜索框。</li>
      <li>数据取自真实名册（${total} 位 = ${roster.totals?.roster ?? 38} 编制 + ${selfBuilt.length} 自建），文案为库里原文，未改写。</li>
    </ul>
  </div>

  <div class="page">
    <div class="crumbs"><b>智能工作台</b><span class="sep">/</span>数字员工</div>

    <div class="head">
      <div class="head-row">
        <div>
          <h1>数字员工</h1>
          <p class="sub">${total} 位同事，按业务环节排班。说清你要干什么，它们接。</p>
        </div>
        <div class="head-tools">
          <label class="search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="q" type="search" placeholder="找人或找活，如「报价」「领英」" aria-label="搜索数字员工" />
          </label>
          <button class="btn-new" type="button">新建智能体</button>
        </div>
      </div>
    </div>

    <nav class="anchors" id="anchors">${anchors}</nav>

    <div class="body" id="body">
${sections}
${customSection}
      <p class="empty" id="empty">没有匹配的同事。换个说法试试，或清空搜索。</p>
    </div>

    <div class="foot"><span>共 ${total} 位</span><span>${groups.length} 个业务环节 + 自建</span><span>点「叫它来帮忙」= 把这位同事放进对话，不代你开口</span></div>
  </div>
</div>

<script>
  // 搜索：按名字 / 职位 / 职责过滤，空分区自动隐藏
  const q = document.getElementById('q');
  const body = document.getElementById('body');
  const empty = document.getElementById('empty');
  const sections = [...body.querySelectorAll('.sec')];

  q.addEventListener('input', () => {
    const kw = q.value.trim().toLowerCase();
    let shown = 0;
    sections.forEach((sec) => {
      let hit = 0;
      sec.querySelectorAll('.card').forEach((c) => {
        const hay = (c.dataset.name + ' ' + c.dataset.blurb).toLowerCase();
        const ok = !kw || hay.includes(kw);
        c.style.display = ok ? '' : 'none';
        if (ok) hit++;
      });
      sec.style.display = hit ? '' : 'none';
      shown += hit;
    });
    empty.style.display = shown ? 'none' : 'block';
  });

  // 锚点：点击滚动定位，滚动时高亮当前环节
  const anchors = [...document.querySelectorAll('.anchor')];
  anchors.forEach((a) => a.addEventListener('click', (e) => {
    const id = a.getAttribute('href').slice(1);
    const el = document.getElementById(id);
    if (!el) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    e.preventDefault();
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    anchors.forEach((x) => x.classList.toggle('on', x === a));
  }));
  const obs = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const id = en.target.id;
      anchors.forEach((x) => x.classList.toggle('on', x.getAttribute('href') === '#' + id));
    });
  }, { rootMargin: '-72px 0px -70% 0px' });
  sections.forEach((s) => obs.observe(s));
</script>
</body>
</html>`;

const out = path.join(ROOT, 'prototype/staff-list-redesign.html');
fs.writeFileSync(out, html, 'utf8');
const pub = path.join(ROOT, 'web/public/prototype');
fs.mkdirSync(pub, { recursive: true });
fs.writeFileSync(path.join(pub, 'staff-list-redesign.html'), html, 'utf8');
console.log('written', out, (html.length / 1024).toFixed(1) + 'KB');
console.log('sections', groups.length, 'cards', total, 'selfBuilt', selfBuilt.length);
