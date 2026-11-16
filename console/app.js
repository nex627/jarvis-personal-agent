/* 智能底座 · 管理平台（DEV）
   只通过底座接口取数，不解析 cookie、不直连数据库、不碰模型地址。
   身份由 BaseSDK.me() 换回；底座不可用时页面照常渲染，只把智能体入口置灰。 */

const S = { user: null, mode: 'normal', org: 'sanshi', page: 'overview', down: false, lastDispatch: null };
const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v) => v === null || v === undefined || v === '' ? '—' : esc(v);

// happyclaw 原版前端挂载地址：智能层三项（工作台/自动化/智能体）通过 iframe 引用它，不重写原版。
// 默认 /hc（可由 base-server 挂载 happyclaw web 构建产物，或由 index.html 注入 window.HAPPYCLAW_WEB_BASE 覆盖）。
const HAPPYCLAW_WEB_BASE = (window.HAPPYCLAW_WEB_BASE || '/hc').replace(/\/$/, '');

async function api(pathname, options = {}) {
  try {
    const res = await fetch(pathname, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await res.json().catch(() => ({ ok: false, code: 'bad_response' }));
    setDown(res.status === 503 || data.code === 'base_unavailable');
    return { ...data, ok: res.ok && data.ok !== false, status: res.status };
  } catch (e) {
    setDown(true);
    return { ok: false, code: 'base_unavailable', reason: String(e && e.message || e) };
  }
}
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body || {}) });
const patch = (p, body) => api(p, { method: 'PATCH', body: JSON.stringify(body || {}) });

function setDown(flag) {
  S.down = !!flag;
  $('#downgrade').classList.toggle('hidden', !S.down);
  document.querySelectorAll('[data-needs-base]').forEach((el) => { el.disabled = S.down; });
  // 智能层引用 happyclaw 原版：底座不可用时入口置灰（业务层照常）
  document.querySelectorAll('#nav button[data-layer="intel"]').forEach((b) => {
    b.classList.toggle('is-disabled', S.down);
  });
}

function head(title, desc) {
  return `<div class="page-head"><h2>${esc(title)}</h2><p>${esc(desc)}</p></div>`;
}
function table(cols, rows) {
  if (!rows.length) return '<div class="empty">暂无数据</div>';
  return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table>`;
}
function tag(text, tone) {
  const map = { private: '', shared: 'tag--info', team: 'tag--warn', org: 'tag--ok' };
  return `<span class="tag ${map[text] || tone || ''}">${esc(text)}</span>`;
}
// 任务五档的视觉权重：waiting_human 是唯一「卡住等人」的档，用 warn；done 才算完成；
// rejected 用 danger。open/doing 用中性色，避免满屏彩色。
const STATUS_TONE = { open: '', doing: 'tag--info', waiting_human: 'tag--warn', done: 'tag--ok', rejected: 'tag--danger' };
const statusTag = (s) => tag(s, STATUS_TONE[s] || '');

// ---------------------------------------------------------------- 各页
async function renderOverview() {
  const r = await api('/admin/v1/overview');
  const c = r.counts || {};
  return head('概览', '一个组织 = 一个公司；平台在组织之上，组织之间硬隔离') +
    `<div class="grid grid--4">
      ${metric(c.accounts, '账号')}${metric(c.agents, '智能体')}
      ${metric(c.products, '产品容器')}${metric(c.tasks, '任务')}
     </div>
     <div class="card" style="margin-top:var(--space-4)">
       <h3>这一期要证明的三件事</h3>
       <p class="muted">① 组织 / 账号 / 分权能注册并生效　② 智能体能被调用且流水查得到　③ 底座挂了页面照常开</p>
       <p style="font-size:var(--text-sm);margin-bottom:0">
         当前组织 <strong>${esc(S.org)}</strong> · 我的余额 <strong>${fmt(c.balance)}</strong> ·
         流水 <strong>${fmt(c.ledger)}</strong> 条 · 运行模式 <strong>${esc(S.mode)}</strong>
       </p>
     </div>
     <div class="card">
       <h3>模型出口</h3>
       <p style="font-size:var(--text-sm);margin-bottom:0">
         provider <strong>${fmt(r.model && r.model.provider)}</strong> ·
         模型 <strong>${fmt(r.model && r.model.model)}</strong> ·
         密钥 <strong>${fmt(r.model && r.model.key_hint)}</strong> ·
         熔断 <strong>${fmt(r.model && r.model.circuit)}</strong>
       </p>
       <p class="muted">${r.model && r.model.degraded
         ? esc(r.model.degraded)
         : '真实调用由底座统一发起；产品侧只调 SDK，拿不到密钥与模型地址。'}</p>
     </div>
     <div class="card">
       <h3>层级</h3>
       <pre class="json">平台（底座）\n └ 组织（一级，不嵌套）—— ${esc(S.org)}\n     └ 账号（人 + 权限）\n         └ 分身（待办汇聚）· 智能体 / 产品 / 工具（注册进来，开放协作）</pre>
       <p class="muted">产品是容器：Odoo 下有销售、采购两个智能体；视频下可以有多个。分身负责调度，执行仍在各智能体。</p>
     </div>`;
}

async function renderOrgs() {
  const r = await api('/admin/v1/orgs');
  const rows = (r.items || []).map((o) => `<tr>
    <td><strong>${fmt(o.org_id)}</strong></td><td>${fmt(o.display_name)}</td>
    <td>${tag(o.status, 'tag--ok')}</td><td>${fmt(o.created_at)}</td></tr>`).join('');
  return head('组织（公司）', '三施是平台上的一个组织；将来有别的公司就再建一个平级组织') +
    `<div class="card"><h3>全部组织</h3>${table(['标识', '名称', '状态', '创建时间'], [rows])}</div>
     <div class="card"><h3>新建组织</h3>
       <form data-form="org" class="form-row">
         <div class="field"><label>组织标识（小写）</label><input name="org_id" placeholder="acme" required></div>
         <div class="field"><label>显示名称</label><input name="display_name" placeholder="某某科技"></div>
         <button class="btn" type="submit" data-needs-base>创建组织</button>
       </form>
       <p class="muted">创建时自动带一个 dev_admin 超管账号（含分身与初始额度），可直接切换过去。</p>
     </div>`;
}

async function renderAccounts() {
  const r = await api('/admin/v1/accounts');
  const rows = (r.items || []).map((a) => `<tr>
    <td><strong>${fmt(a.username)}</strong><br><span class="muted">${fmt(a.user_id)}</span></td>
    <td>${fmt(a.role)}</td><td>${fmt(a.team_id)}</td>
    <td>${a.avatar_resource_id ? '<span class="tag tag--ok">已分配分身</span>' : '<span class="tag tag--warn">缺分身</span>'}</td>
    <td>${a.is_active ? '正常' : '停用'}</td>
    <td><div class="row-actions">
      <select data-role-for="${esc(a.user_id)}">
        ${['admin', 'member', 'viewer'].map((x) => `<option value="${x}" ${x === a.role ? 'selected' : ''}>${x}</option>`).join('')}
      </select>
      <button class="btn btn--ghost" data-action="set-role" data-id="${esc(a.user_id)}" data-needs-base>改权限</button>
    </div></td></tr>`).join('');
  return head('账号与分权', '注册后自动分配一个分身智能体；分权只改角色与团队，不改余额') +
    `<div class="card"><h3>组织内账号</h3>${table(['账号', '角色', '团队', '分身', '状态', '分权'], [rows])}</div>
     <div class="card"><h3>开通账号</h3>
       <form data-form="account" class="form-row">
         <div class="field"><label>用户名</label><input name="username" placeholder="zhangsan" required></div>
         <div class="field"><label>角色</label><select name="role">
           <option value="member">member</option><option value="admin">admin</option><option value="viewer">viewer</option>
         </select></div>
         <div class="field"><label>团队（可空）</label><input name="team_id" placeholder="t_sales"></div>
         <button class="btn" type="submit" data-needs-base>开通并分配分身</button>
       </form>
       <p class="muted">初始额度 100 是一条 grant 流水，不是「修改余额」字段。账本只追加。</p>
     </div>`;
}

async function renderAgents() {
  const r = await api('/base-sdk/v1/resources');
  const items = r.items || [];
  const rows = items.map((a) => `<tr>
    <td>${tag(a.type)}</td><td><strong>${fmt(a.name)}</strong><br><span class="muted">${fmt(a.summary)}</span></td>
    <td><code>${fmt(a.id)}</code></td><td>${fmt(a.product_id)}</td>
    <td>${tag(a.visibility)}</td><td>${fmt(a.price)}</td>
    <td>${a.type === 'agent'
      ? `<button class="btn btn--ghost" data-action="invoke" data-id="${esc(a.id)}" data-needs-base>调用一次</button>`
      : ''}</td></tr>`).join('');
  const products = items.filter((x) => x.type === 'product');
  return head('智能体与产品', '产品是容器，可以挂多个智能体；工具与智能体共用同一张注册表') +
    `<div class="card"><h3>注册表（${items.length}）</h3>${table(['类型', '名称', 'ID', '所属产品', '可见性', '单价', '操作'], [rows])}</div>
     <div class="card"><h3>注册智能体</h3>
       <form data-form="agent" class="form-row">
         <div class="field"><label>名称</label><input name="name" placeholder="图片智能体" required></div>
         <div class="field"><label>产品容器</label><select name="product_id">
           <option value="">（无）</option>
           ${products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
         </select></div>
         <div class="field"><label>可见性（四档）</label><select name="visibility">
           <option value="team">team</option><option value="org">org</option>
           <option value="shared">shared</option><option value="private">private</option>
         </select></div>
         <div class="field"><label>单价</label><input name="price" type="number" step="0.5" value="1"></div>
       </form>
       <p class="muted">注册完不需要改底座代码。调用一次会产生一条流水，可以在「积分流水」里查到 charged_to / consumed_by。</p>
     </div>
     <div class="card"><h3>调用结果</h3><div id="invoke-out" class="muted">尚未调用。</div></div>`;
}

async function renderTasks() {
  const r = await api('/admin/v1/tasks');
  const mine = await api('/base-sdk/v1/tasks/mine');
  const statuses = ['open', 'doing', 'waiting_human', 'done', 'rejected'];
  const rows = (r.items || []).map((t) => `<tr>
    <td><strong>${fmt(t.title)}</strong><br><span class="muted">${fmt(t.id)}</span></td>
    <td>${fmt(t.type)}</td><td>${fmt(t.requester)}</td><td>${fmt(t.assignee)}</td>
    <td>${tag(t.status, t.status === 'waiting_human' ? 'tag--warn' : '')}</td>
    <td><div class="row-actions">
      <select data-status-for="${esc(t.id)}">
        ${statuses.map((x) => `<option value="${x}" ${x === t.status ? 'selected' : ''}>${x}</option>`).join('')}
      </select>
      <button class="btn btn--ghost" data-action="set-status" data-id="${esc(t.id)}" data-needs-base>更新</button>
    </div></td></tr>`).join('');
  return head('待办与任务', 'waiting_human 是人工节点的统一表达；底座不实现编排，只认这个状态') +
    `<div class="card"><h3>跨产品任务</h3>${table(['任务', '类型', '派活人', '接活方', '状态', '操作'], [rows])}</div>
     <div class="card"><h3>我的待办（按分身汇聚）</h3>
       ${mine.items && mine.items.length
         ? `<p class="muted">共 ${mine.items.length} 条，来自 ${fmt(S.user && S.user.avatar_id)}</p>` +
           table(['任务', '状态'], mine.items.map((t) =>
             `<tr><td>${fmt(t.title)}</td><td>${tag(t.status)}</td></tr>`))
         : '<div class="empty">当前分身下没有待办</div>'}
     </div>
     <div class="card"><h3>派一个任务</h3>
       <form data-form="task" class="form-row">
         <div class="field" style="min-width:260px"><label>任务标题</label><input name="title" placeholder="给新品做一条介绍视频" required></div>
         <div class="field"><label>指派给</label><input name="assignee" placeholder="agent_video" required></div>
         <div class="field"><label>类型</label><input name="type" value="generic"></div>
         <button class="btn" type="submit" data-needs-base>派活</button>
       </form>
       <p class="muted">任务本身不消耗积分；真正调智能体去干活时才产生流水。涉钱任务只存 order_ref 指向 Odoo 采购单。</p>
     </div>`;
}

// ───────────────── 协作：一条任务的两端（54 号 MVP 的演示面） ─────────────────
// ⚠️ 本文件是**兜底壳**：只有当 web/dist 不存在时，server.mjs 才把 console/ 当主站。
// 正常情况下 8787 服务的是 web/ 构建出来的 React 应用，**这一页在那里看不到**。
// 真正给用户用的是 web/src/pages/HandoffPage.tsx（/handoff）。这里保留一份，
// 是为了在没有前端产物时仍能直连底座自证接口可用。
//
// 左 = /tasks/mine（派给我的，按分身 + user_id 汇聚）；右 = /tasks/sent（我发出去的，按 user_id 认）。
// 两端口径不同：自己派出、又落在自己分身上的任务会两栏同时出现，那不是重复计数。
// 只读 + 改状态，不建表、不碰编排规则（那属 56 号 §4，尚未落地）。
async function renderCollab() {
  const [mine, sent] = await Promise.all([
    api('/base-sdk/v1/tasks/mine'),
    api('/base-sdk/v1/tasks/sent'),
  ]);
  const statuses = ['open', 'doing', 'waiting_human', 'done', 'rejected'];
  const mineItems = mine.items || [];
  const sentItems = sent.items || [];
  const u = S.user || {};

  const mineRows = mineItems.map((t) => `<tr>
    <td><strong>${fmt(t.title)}</strong><br><span class="muted">${fmt(t.id)}</span></td>
    <td>${fmt(t.requester)}</td>
    <td>${statusTag(t.status)}</td>
    <td><div class="row-actions">
      <select data-status-for="${esc(t.id)}">
        ${statuses.map((x) => `<option value="${x}" ${x === t.status ? 'selected' : ''}>${x}</option>`).join('')}
      </select>
      <button class="btn btn--ghost" data-action="set-status" data-id="${esc(t.id)}" data-needs-base>更新</button>
    </div></td></tr>`).join('');

  const sentRows = sentItems.map((t) => `<tr>
    <td><strong>${fmt(t.title)}</strong><br><span class="muted">${fmt(t.id)}</span></td>
    <td>${fmt(t.assignee)}</td>
    <td>${statusTag(t.status)}</td>
    <td>${t.status === 'done'
      ? `<code>${fmt(t.result_ref)}</code><br><span class="muted">${fmt(t.finished_at)}</span>`
      : '<span class="muted">等待接活方</span>'}</td></tr>`).join('');

  return head('协作', '一条任务的两端：派出去的等结果，收到的动手做。') +
    `<div class="card">
       <h3>当前身份</h3>
       <p style="font-size:var(--text-sm);margin-bottom:0">
         <strong>${fmt(u.username)}</strong> · ${fmt(u.role)} · 组织 <strong>${fmt(u.org_id)}</strong> ·
         分身 <code>${fmt(u.avatar_id)}</code> · user_id <code>${fmt(u.user_id)}</code>
       </p>
       <p class="muted">待办按「分身 + user_id」汇聚；发出的活按 user_id 认。所以换账号登录，两端各看各的。</p>
     </div>
     <div class="grid grid--2" style="margin-top:var(--space-4)">
       <div class="card"><h3>我收到的 · ${mineItems.length} 条</h3>
         ${mineItems.length
           ? table(['任务', '派活人', '状态', '操作'], [mineRows])
           : '<div class="empty">没有派给你的活。换 <code>dev_admin</code> 登录，或让另一个账号派一条过来。</div>'}
       </div>
       <div class="card"><h3>我发出的 · ${sentItems.length} 条</h3>
         ${sentItems.length
           ? table(['任务', '接活方', '状态', '结果'], [sentRows])
           : '<div class="empty">还没派出过活。用下面的表单派一条，这里会立刻出现。</div>'}
       </div>
     </div>
     <div class="card" style="margin-top:var(--space-4)"><h3>派一条</h3>
       <form data-form="task" class="form-row">
         <div class="field" style="min-width:260px"><label>任务标题</label><input name="title" placeholder="把新品介绍剪成 60 秒竖屏" required></div>
         <div class="field"><label>接活方（账号或智能体）</label><input name="assignee" placeholder="agent_video" required></div>
         <div class="field"><label>类型</label><input name="type" value="generic"></div>
         <button class="btn" type="submit" data-needs-base>派活</button>
       </form>
       <p class="muted">派完留在本页：右侧「我发出的」多一条 open；换接活方账号在左侧改状态，回来就能看到 done 与结果引用。</p>
     </div>
     <div class="card"><h3>这一页说明了什么</h3>
       <p style="font-size:var(--text-sm);margin-bottom:0">
         底座只做 <strong>pull（可查）</strong>：<code>/tasks/mine</code> 与 <code>/tasks/sent</code>
         一个按分身、一个按发起人。两者口径不同 —— 同一条任务若既是自己派出的、又落在自己分身上，
         两栏都会出现，那反映的是「我既发起又承接」，不是重复计数。<strong>push（自动通知发起方）</strong>属事件驱动，
         随编排的 P-e 一起做，本页不做——所以现在要「刷新才看到结果」，这是已知边界，不是缺陷。
       </p>
     </div>`;
}

async function renderLedger() {
  const r = await api('/admin/v1/ledger');
  const rows = (r.items || []).map((l) => `<tr>
    <td>${fmt(l.created_at)}</td><td><code>${fmt(l.ref_id)}</code></td>
    <td>${fmt(l.charged_to)}</td><td>${fmt(l.consumed_by)}</td>
    <td>${fmt(l.root_ref_id)}</td>
    <td><strong style="color:${Number(l.amount) < 0 ? 'var(--danger)' : 'var(--success)'}">${fmt(l.amount)}</strong></td>
    <td>${tag(l.kind)}</td><td>${fmt(l.note)}</td></tr>`).join('');
  const me = await api('/base-sdk/v1/me');
  return head('积分流水', '余额 = 流水求和；只追加，退费是负数流水冲正，界面没有「修改余额」') +
    `<div class="card"><h3>当前余额：${fmt(me.credits && me.credits.balance)}</h3>
       <p class="muted">charged_to 由底座从会话解出，产品传了也不采信。ref_id 幂等，重复提交不重复扣。</p></div>
     <div class="card"><h3>最近 100 条</h3>
       ${table(['时间 (UTC)', 'ref_id', 'charged_to', 'consumed_by', 'root_ref_id', '金额', '类型', '备注'], [rows])}
     </div>
     <div class="card"><h3>手工记一笔 / 冲正</h3>
       <form data-form="usage" class="form-row">
         <div class="field"><label>consumed_by</label><input name="consumed_by" value="agent_sales" required></div>
         <div class="field"><label>金额（负数为冲正）</label><input name="amount" type="number" step="0.5" value="1" required></div>
         <div class="field"><label>ref_id</label><input name="ref_id" placeholder="留空自动生成"></div>
         <button class="btn" type="submit" data-needs-base>记账</button>
       </form>
     </div>`;
}

async function renderModels() {
  const r = await api('/admin/v1/model-calls');
  const m = r.model || {};
  const rows = (r.items || []).map((x) => `<tr>
    <td>${fmt(x.created_at)}</td><td><code>${fmt(x.ref_id)}</code></td>
    <td>${fmt(x.agent_id)}</td><td>${fmt(x.provider)} / ${fmt(x.model)}</td>
    <td>${fmt(x.prompt_tokens)} / ${fmt(x.completion_tokens)} / <strong>${fmt(x.total_tokens)}</strong></td>
    <td>${fmt(x.latency_ms)} ms</td><td>${tag(x.status, x.status === 'error' ? 'tag--danger' : '')}</td>
    </tr>`).join('');
  return head('模型调用', '真实 token 用量记在 M1 遥测表；余额仍只由 ledger 求和，两张表互不干扰') +
    `<div class="card"><h3>当前出口（唯一模型出口在底座）</h3>
       <div class="grid grid--4">
         ${metric(m.provider, 'provider')}${metric(m.model, '模型')}
         ${metric(m.key_hint, '密钥（脱敏）')}${metric(m.circuit, '熔断')}
       </div>
       <p class="muted" style="margin-bottom:0">${m.degraded
         ? esc(m.degraded)
         : '超时 ' + fmt(m.timeout_ms) + ' ms · 单次输出上限 ' + fmt(m.max_tokens) +
           ' tokens；连续失败 3 次自动熔断 30 秒。模型失败返回结构化错误且不扣积分。'}</p>
     </div>
     <div class="card"><h3>最近 50 次调用</h3>
       ${table(['时间 (UTC)', 'ref_id', '智能体', '出口 / 模型', '输入 / 输出 / 合计 tokens', '耗时', '状态'], [rows])}
     </div>
     <div class="card"><h3>边界</h3>
       <p class="muted" style="margin-bottom:0">token 是遥测，价格是账。当前按注册单价扣积分，
       token 只用于成本归因；将来改按 token 计价，只需换算价逻辑，流水表结构不动。</p>
     </div>`;
}

const cents = (x) => Math.round((Number(x) || 0) * 10) / 10;

async function renderBilling() {
  const r = await api('/admin/v1/billing/report');
  const rep = r.report || {};
  const s = rep.summary || {};
  const rate = rep.rate || {};
  const dayRows = (rep.by_day || []).map((d) => `<tr>
    <td>${fmt(d.date)}</td><td>${fmt(d.count)}</td>
    <td>${fmt(cents(d.peak))}</td><td>${fmt(cents(d.valley))}</td>
    <td><strong>${fmt(cents(d.peak + d.valley))}</strong></td></tr>`).join('');
  const agentRows = (rep.by_agent || []).map((a) => `<tr>
    <td><code>${fmt(a.agent_id)}</code></td><td>${fmt(a.count)}</td>
    <td>${fmt(a.tokens)}</td><td><strong>${fmt(cents(a.credits))}</strong></td></tr>`).join('');
  const prodRows = (rep.by_product || []).map((p) => `<tr>
    <td><code>${fmt(p.product_id)}</code></td><td>${fmt(p.count)}</td>
    <td>${fmt(p.tokens)}</td><td><strong>${fmt(cents(p.credits))}</strong></td></tr>`).join('');
  return head('计费（派生）', '从已计量的 model_calls 读时推导 token 成本；不改账本，余额仍只由 ledger 求和') +
    `<div class="card"><h3>当前费率（峰/谷，每百万 tokens）</h3>
       <div class="grid grid--4">
         ${metric(rate.version, '费率版本')}
         ${metric(rate.peak_hours || '—', '高峰时段 (UTC+8)')}
         ${metric(`${rate.peak?.input ?? '—'} / ${rate.peak?.output ?? '—'}`, '峰 输入/输出')}
         ${metric(`${rate.valley?.input ?? '—'} / ${rate.valley?.output ?? '—'}`, '谷 输入/输出')}
       </div></div>
     <div class="card"><h3>计量 vs 计费 对账</h3>
       <div class="grid grid--3">
         ${metric(s.call_count, '调用次数')}
         ${metric(cents(s.metering_charge_points), '固定单价已扣(分)')}
         ${metric(cents(s.token_estimated_credits), 'token 派生成本(分)')}
       </div>
       <p class="muted" style="margin-bottom:0">两者之差 <strong>${fmt(cents(s.delta_points))}</strong> 分，即「当前按固定单价」
       与「将来按 token 计价」的口径差。要正式按 token 计费，把这份派生结果落地为 ledger 的 charge 即可，
       model_calls 结构不动——这就是适配层要解决的「计量 vs 计费」桥。
       （当前演示调用的 token 量极小，按每百万 20/60 分计价约 0.0 分；万级 token 的真实用量才会显现差。</p>
     </div>
     <div class="card"><h3>按日（峰/谷）</h3>${table(['上海自然日', '调用数', '高峰(分)', '低谷(分)', '合计(分)'], [dayRows]) || '<p class="muted">暂无计量数据</p>'}</div>
     <div class="card"><h3>按智能体</h3>${table(['智能体', '调用数', 'tokens', '派生成本(分)'], [agentRows]) || '<p class="muted">暂无计量数据</p>'}</div>
     <div class="card"><h3>按产品</h3>${table(['产品', '调用数', 'tokens', '派生成本(分)'], [prodRows]) || '<p class="muted">暂无计量数据</p>'}</div>
     <div class="card"><h3>边界</h3>
       <p class="muted" style="margin-bottom:0">旧引擎 src/credits/ 是 TypeScript + Postgres 的完整计费闭环（钱包、兑换码、月上限），
       与底座 Node24+SQLite 运行时不同，本次只移植其「峰谷定价纯函数」。钱包余额、兑换、月上限等计费闭环，
       留待第一个付费客户时再接——届时复用本页派生口径即可。</p>
     </div>`;
}

async function renderContract() {
  const lines = [];
  const push = (name, res) => lines.push({ name, ok: !!res.ok, data: res });
  push('BaseSDK.me()', await window.BaseSDK.me());
  push("BaseSDK.resources('agent')", await window.BaseSDK.resources('agent'));
  push('BaseSDK.tasks.mine()', await window.BaseSDK.tasks.mine());
  const agents = await window.BaseSDK.resources('agent');
  const first = (agents.items || [])[0];
  if (first) {
    const ref = window.BaseSDK.newRefId();
    push('BaseSDK.agent.invoke(...)', await window.BaseSDK.agent.invoke(first.id, { action: 'smoke' }, { ref_id: ref }));
    push('同一个 ref_id 重放 → duplicate', await window.BaseSDK.agent.invoke(first.id, { action: 'smoke' }, { ref_id: ref }));
  }
  const rows = lines.map((l) => `<tr>
    <td>${fmt(l.name)}</td><td>${l.ok ? '<span class="tag tag--ok">ok</span>' : '<span class="tag tag--danger">fail</span>'}</td>
    <td><code>${esc(JSON.stringify(l.data).slice(0, 220))}</code></td></tr>`).join('');
  return head('契约自检', '用产品侧 SDK 跑一遍六组接口；重复 ref_id 应返回 duplicate 而不是再扣一次') +
    `<div class="card"><h3>SDK v1</h3>${table(['调用', '结果', '返回（截断）'], [rows])}</div>
     <div class="card"><h3>降级测法</h3>
       <p class="muted">点顶栏「底座挂了」：本页仍能打开，SDK 所有方法返回结构化 503 而不是抛异常；
       智能体入口置灰。再点「正常」恢复。这对应验收清单第四条。</p>
     </div>`;
}

async function renderDispatch() {
  const runs = await api('/admin/v1/dispatch-runs');
  const agents = await api('/base-sdk/v1/resources?type=agent');
  const tasks = await api('/admin/v1/tasks');
  const tone = (s) => s === 'ok' ? 'tag--ok'
    : (s === 'forbidden' || s === 'model_error' ? 'tag--danger' : 'tag--warn');
  const rows = (runs.items || []).map((x) => `<tr>
    <td>${fmt(x.created_at)}</td><td><code>${fmt(x.ref_id)}</code></td>
    <td>${fmt(x.avatar_id)}</td><td>${fmt(x.charged_to)}</td>
    <td>${fmt(x.product_id)}</td><td>${fmt(x.agent_id)}</td>
    <td>${tag(x.status, tone(x.status))}</td><td>${fmt(x.latency_ms)} ms</td>
    <td>${fmt(x.error_code)}</td></tr>`).join('');
  const last = S.lastDispatch;
  return head('分身调度链', '每一跳都记 org / 产品 / 耗时 / 状态；模型失败转 waiting_human 且不扣积分') +
    `<div class="card"><h3>最近 50 次调度</h3>
       ${table(['时间 (UTC)', 'ref_id', '分身', '记在谁头上', '产品', '智能体', '状态', '耗时', '错误码'], [rows])}
     </div>
     <div class="card"><h3>交给分身执行</h3>
       <form data-form="dispatch" class="form-row">
         <div class="field"><label>选已有任务</label><select name="task_id">
           <option value="">（新建任务）</option>
           ${(tasks.items || []).map((t) =>
             `<option value="${esc(t.id)}">${esc(t.title)} · ${esc(t.status)}</option>`).join('')}
         </select></div>
         <div class="field"><label>任务标题（新建时）</label><input name="title" placeholder="给新品做一条介绍视频"></div>
         <div class="field"><label>指定智能体</label><select name="agent_id">
           <option value="">（用任务上的接活方）</option>
           ${(agents.items || []).map((a) =>
             `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
         </select></div>
         <button class="btn" type="submit" data-needs-base>交给分身执行</button>
       </form>
       <p class="muted">分身只能由本人发起；消耗记在发起账号上。重复 ref_id 不重复扣费，
       配额或模型失败时任务转人工节点，不静默失败。</p>
     </div>
     <div class="card"><h3>最近一次结果</h3>
       <div id="dispatch-out" class="${last ? '' : 'muted'}">${last
         ? `<pre class="json">${esc(JSON.stringify(last, null, 2))}</pre>` : '尚未调度。'}</div>
     </div>`;
}

function metric(value, label) {
  return `<div class="metric"><strong>${fmt(value)}</strong><span>${esc(label)}</span></div>`;
}

// ───────────────── 智能层：引用 happyclaw 原版（iframe 挂载，不重写） ─────────────────
async function renderIntelPage(title, desc, route) {
  const url = HAPPYCLAW_WEB_BASE + route + (route.includes('?') ? '&' : '?') + 'org=' + encodeURIComponent(S.org);
  return head(title, desc) +
    `<div class="ref-note"><span class="k">架构约定</span><div>本页引用 <b>happyclaw 原版</b> 的${esc(title)}能力，后台<b>只挂载、不重写</b>。底座不可用时入口自动置灰，业务层照常。</div></div>
     <div class="embed">
       <div class="embed__bar">
         <span class="embed__dot"></span><span class="embed__dot"></span><span class="embed__dot"></span>
         <span class="embed__url">${esc(HAPPYCLAW_WEB_BASE + route)}</span>
         <span class="topbar__spacer"></span>
         <button class="btn btn--sm btn--ghost" onclick="window.open('${esc(url)}','_blank')">新标签打开原版</button>
       </div>
       <iframe src="${esc(url)}" title="${esc(title)} · happyclaw 原版" loading="lazy"></iframe>
       <div class="embed__note">若此区域空白，说明 happyclaw 原版前端未启动（默认挂载在 ${esc(HAPPYCLAW_WEB_BASE)}）。后台不重写原版，启动后此处即显示原版界面。</div>
     </div>`;
}
const renderWorkbench = () => renderIntelPage('工作台', '用一句话创建组织、开通账号。后台只注入当前组织与管理员上下文，不重写界面。', '/workbench');
const renderAutomation = () => renderIntelPage('自动化', '触发 → 条件 → 动作 的流程编排，由 happyclaw 原版提供。', '/automation');
const renderAgent = () => renderIntelPage('智能体', '与已注册智能体对话 / 测试（happyclaw 原版）。注册与配置在业务层「智能体管理」做。', '/agents');

// ───────────────── 权限：角色分权 + 四档可见性 ─────────────────
async function renderPermissions() {
  const r = await api('/base-sdk/v1/resources');
  const items = r.items || [];
  const visRows = items.map((a) => `<tr>
    <td><strong>${fmt(a.name)}</strong><br><span class="muted">${fmt(a.id)}</span></td>
    <td>${tag(a.type)}</td><td>${fmt(a.product_id)}</td>
    <td>${tag(a.visibility)}</td></tr>`).join('');
  const matrix = [
    ['查看组织 / 账号', '✓', '✓', '✓'],
    ['创建组织 / 账号', '✓', '—', '—'],
    ['改角色 / 权限', '✓', '—', '—'],
    ['发放 / 冲正积分', '✓', '—', '—'],
    ['注册 / 上下架智能体', '✓', '—', '—'],
    ['调用智能体（消耗积分）', '✓', '✓', '—'],
  ].map((row) => `<tr><td>${esc(row[0])}</td>${row.slice(1).map((c) =>
    `<td style="text-align:center;color:${c === '✓' ? 'var(--success)' : 'var(--text-quaternary)'}">${c}</td>`).join('')}</tr>`).join('');
  return head('权限', '角色分权（谁能做什么）+ 资源四档可见性（谁能看见 / 调）是两个正交维度') +
    `<div class="card"><h3>角色分权矩阵</h3>
       ${table(['能力', 'admin', 'member', 'viewer'], [matrix])}</div>
     <div class="card"><h3>资源四档可见性</h3>
       ${table(['档位', '含义', '典型场景'], [
         ['private', '仅创建者本人', '个人草稿智能体'],
         ['specified', '指定组织 / 账号', '跨团队共享工具'],
         ['org', '组织内全员', '部门级知识库'],
         ['public', '平台公开', '通用公开智能体'],
       ])}
       <p class="muted">可见性是资源注册表的字段，创建时一次性定下；与角色分权正交。</p></div>
     <div class="card"><h3>本组织资源可见性分布</h3>
       ${visRows ? table(['资源', '类型', '所属产品', '可见性'], [visRows]) : '<div class="empty">暂无资源</div>'}</div>`;
}

// ───────────────── 积分管理：余额 + 流水 + 派生计费（合并原「积分流水 / 计费」两页） ─────────────────
async function renderCredits() {
  const me = await api('/base-sdk/v1/me');
  const led = await api('/admin/v1/ledger');
  const bil = await api('/admin/v1/billing/report');
  const lr = (led.items || []).map((l) => `<tr>
    <td>${fmt(l.created_at)}</td><td><code>${fmt(l.ref_id)}</code></td>
    <td>${fmt(l.charged_to)}</td><td>${fmt(l.consumed_by)}</td>
    <td><strong style="color:${Number(l.amount) < 0 ? 'var(--danger)' : 'var(--success)'}">${fmt(l.amount)}</strong></td>
    <td>${tag(l.kind)}</td></tr>`).join('');
  const s = (bil.report && bil.report.summary) || {};
  const cents = (x) => Math.round((Number(x) || 0) * 10) / 10;
  return head('积分管理', '余额 = 流水求和；只追加，退费是负数流水冲正。界面没有任何「修改余额」输入框。') +
    `<div class="card"><h3>当前余额：${fmt(me.credits && me.credits.balance)}</h3>
       <p class="muted">charged_to 由底座从会话解出，产品传了也不采信。ref_id 幂等，重复提交不重复扣。</p></div>
     <div class="card"><h3>派生计费对账</h3>
       <div class="grid grid--3">
         ${metric(s.call_count, '调用次数')}
         ${metric(cents(s.metering_charge_points), '固定单价已扣(分)')}
         ${metric(cents(s.token_estimated_credits), 'token 派生成本(分)')}
       </div></div>
     <div class="card"><h3>最近 100 条流水</h3>
       ${table(['时间 (UTC)', 'ref_id', 'charged_to', 'consumed_by', '金额', '类型'], [lr])}
     </div>
     <div class="card"><h3>手工记一笔 / 冲正</h3>
       <form data-form="usage" class="form-row">
         <div class="field"><label>consumed_by</label><input name="consumed_by" value="agent_sales" required></div>
         <div class="field"><label>金额（负数为冲正）</label><input name="amount" type="number" step="0.5" value="1" required></div>
         <div class="field"><label>ref_id</label><input name="ref_id" placeholder="留空自动生成"></div>
         <button class="btn" type="submit" data-needs-base>记账</button>
       </form>
     </div>`;
}

// ---------------------------------------------------------------- 渲染与事件
const PAGES = {
  overview: renderOverview,
  workbench: renderWorkbench, automation: renderAutomation, agent: renderAgent,
  orgs: renderOrgs, accounts: renderAccounts, permissions: renderPermissions,
  credits: renderCredits, agents: renderAgents,
  collab: renderCollab,
  tasks: renderTasks, dispatch: renderDispatch, models: renderModels, contract: renderContract,
};

async function render() {
  // 底座挂了且当前在智能层 → 退回概览（智能层入口已置灰）
  const cur = document.querySelector(`#nav button[data-page="${S.page}"]`);
  if (S.down && cur && cur.dataset.layer === 'intel') S.page = 'overview';
  document.querySelectorAll('#nav button').forEach((b) =>
    b.classList.toggle('is-active', b.dataset.page === S.page && !b.classList.contains('is-disabled')));
  $('#main').innerHTML = '<div class="empty">加载中…</div>';
  if (!S.user) {
    $('#main').innerHTML = head('未登录', '请在弹层中登录本地 DEV 实例') +
      '<div class="card"><p class="muted">身份由底座写入会话，页面不解析 cookie。</p></div>';
    return;
  }
  const fn = PAGES[S.page] || renderOverview;
  try { $('#main').innerHTML = await fn(); }
  catch (e) { $('#main').innerHTML = `<div class="notice notice--danger">渲染失败：${esc(e.message)}</div>`; }
}

function toast(text, tone) {
  const el = document.createElement('div');
  el.className = 'notice ' + (tone === 'danger' ? 'notice--danger' : 'notice--warn');
  el.textContent = text;
  $('#main').prepend(el);
  setTimeout(() => el.remove(), 4000);
}

async function handleForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  const kind = form.dataset.form;
  let r;
  if (kind === 'org') r = await post('/admin/v1/orgs', data);
  else if (kind === 'account') r = await post('/admin/v1/accounts', data);
  else if (kind === 'agent') r = await post('/base-sdk/v1/register', {
    type: 'agent', name: data.name, product_id: data.product_id || null,
    visibility: data.visibility, price: Number(data.price) || 0,
    summary: '在管理平台注册', endpoint: 'mock://local',
  });
  else if (kind === 'task') r = await post('/base-sdk/v1/tasks', data);
  else if (kind === 'dispatch') {
    S.lastDispatch = await window.BaseSDK.avatar.dispatch({
      task_id: data.task_id || undefined,
      title: data.title || undefined,
      agent_id: data.agent_id || undefined,
    });
    r = S.lastDispatch;
  }
  else if (kind === 'usage') r = await post('/base-sdk/v1/usage', {
    ...data, ref_id: data.ref_id || window.BaseSDK.newRefId(), amount: Number(data.amount),
  });
  else return;
  // 调度失败也要把结构化错误显示在结果面板里，不能只弹一个 toast
  if (!r.ok) {
    toast(`操作失败：${r.code || ''} ${r.reason || ''}`, 'danger');
    if (kind === 'dispatch') await render();
    return;
  }
  await loadOrgs();
  await render();
}

async function handleAction(btn) {
  const id = btn.dataset.id;
  if (btn.dataset.action === 'set-role') {
    const sel = document.querySelector(`[data-role-for="${id}"]`);
    const r = await patch('/admin/v1/accounts/' + encodeURIComponent(id), { role: sel.value });
    if (!r.ok) { toast('改权限失败：' + r.code, 'danger'); return; }
    await render();
  } else if (btn.dataset.action === 'set-status') {
    const sel = document.querySelector(`[data-status-for="${id}"]`);
    const r = await patch('/base-sdk/v1/tasks/' + encodeURIComponent(id), { status: sel.value });
    if (!r.ok) { toast('改状态失败：' + r.code, 'danger'); return; }
    await render();
  } else if (btn.dataset.action === 'invoke') {
    const r = await window.BaseSDK.agent.invoke(id, { action: 'from-console' });
    const out = $('#invoke-out');
    if (out) {
      out.className = r.ok ? '' : 'notice notice--danger';
      out.innerHTML = `<pre class="json">${esc(JSON.stringify(r, null, 2))}</pre>`;
    }
  }
}

async function loadOrgs() {
  const r = await api('/admin/v1/orgs');
  const list = r.items || [];
  $('#org-switch').innerHTML = list.map((o) =>
    `<option value="${esc(o.org_id)}" ${o.org_id === S.org ? 'selected' : ''}>${esc(o.display_name || o.org_id)}</option>`).join('');
  $('#login-org').innerHTML = list.map((o) =>
    `<option value="${esc(o.org_id)}">${esc(o.display_name || o.org_id)}</option>`).join('');
}

async function login(orgId, username) {
  const r = await post('/dev/login', { org_id: orgId, username });
  if (!r.ok) return r;
  S.user = r.user; S.org = r.user.org_id;
  $('#login-mask').classList.add('hidden');
  $('#who').textContent = `${r.user.username} · ${r.user.role} · ${r.user.org_id}`;
  await loadOrgs();
  await render();
  return r;
}

async function boot() {
  const w = await api('/dev/whoami');
  S.mode = w.mode || 'normal';
  document.querySelectorAll('#mode-switch button').forEach((b) =>
    b.classList.toggle('is-active', b.dataset.mode === S.mode));
  if (!w.user) {
    $('#login-mask').classList.remove('hidden');
    await loadOrgs();
    await render();
    return;
  }
  S.user = w.user; S.org = w.user.org_id;
  $('#who').textContent = `${w.user.username} · ${w.user.role} · ${w.user.org_id}`;
  await loadOrgs();
  await render();
}

// 事件绑定
$('#nav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-page]');
  if (!b || b.classList.contains('is-disabled')) return;
  S.page = b.dataset.page;
  render();
});
$('#main').addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  handleForm(form);
});
$('#main').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-action]');
  if (b && !b.disabled) handleAction(b);
});
$('#mode-switch').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  const r = await post('/dev/mode', { mode: b.dataset.mode });
  if (!r.ok) return;
  S.mode = r.mode;
  document.querySelectorAll('#mode-switch button').forEach((x) =>
    x.classList.toggle('is-active', x.dataset.mode === S.mode));
  setDown(S.mode === 'base_down');
  await render();
});
$('#org-switch').addEventListener('change', async (e) => {
  // 每个新建组织都自带 dev_admin，直接用它切过去
  const r = await login(e.target.value, 'dev_admin');
  if (!r.ok) toast('切换失败：' + (r.reason || r.code), 'danger');
});
$('#login-submit').addEventListener('click', async () => {
  const r = await login($('#login-org').value, $('#login-user').value.trim());
  if (!r.ok) $('#login-error').textContent = r.reason || r.code;
});

boot();
