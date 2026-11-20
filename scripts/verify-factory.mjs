/**
 * 通用智能应用工厂验收（docs/weave/64 号 T1/T2/T3）。
 *
 * 验的是「工厂成立」：
 *   1. R1 门禁：所有配方过检（字段/视图无 Odoo 厂商痕迹），且门禁能抓到故意塞的违规配方
 *   2. 配方驱动：/recipes 返回 crm + sale 两份，导航/字段/阶段从配方读
 *   3. CRM 打样：从 Odoo 读到 5 条测试 crm_lead，canonical 映射正确，中文阶段标签
 *   4. T3 工厂验证：订单模块只靠加 JSON 出数（sale.order 2 条），前端/Core 零改动
 *   5. 漏斗聚合：按阶段分组、金额求和正确
 *   6. 只读无副作用：GET 不改 Odoo 数据（前后 count 一致）
 *   7. 安全反例：不存在的 appKey=404、未登录=401
 *
 * 副本演练：复制底座库 → 临时端口实例 → 实测 → finally 恢复配置/删副本/关进程。
 * 工厂取数只读连 Odoo（admin/admin 本地库），不写底座 sqlite 真库，不碰 8787。
 *
 *   node scripts/verify-factory.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { killAndWait, rmFile, rmFileAsync } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-factory.db';
const testDb = path.join(root, testDbRel);
/**
 * 端口要"探到能 listen 再用"，不能纯随机。
 * 纯随机 8910~8979 会撞上本机常驻服务或上一个还没退干净的临时实例，
 * 表现是「临时实例 15 秒起不来」—— 旧代码在那条分支里直接 return，
 * 不打印「结果：N PASS / N FAIL」，于是 verify-all 解析不到结论行，整轮门禁误判。
 */
const freePort = () => new Promise((resolve, reject) => {
  let tries = 0;
  const attempt = () => {
    const p = 8910 + Math.floor(Math.random() * 70);
    const srv = net.createServer();
    srv.once('error', () => { srv.close(); if (++tries > 40) reject(new Error('找不到空闲端口')); else attempt(); });
    srv.once('listening', () => srv.close(() => resolve(p)));
    srv.listen(p, '127.0.0.1');
  };
  attempt();
});
const PORT = Number(process.env.VERIFY_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}`;

// 先清上次遗留的副本：收尾删除会被环境的 safe-delete 钩子偶尔拦下（转回收站失败），
// 与其在退出时死磕，不如在启动时兜住，保证残留不累积。
await rmFileAsync(testDb, { tries: 3, waitMs: 100 });
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function req(p, { cookie = '' } = {}) {
  const r = await fetch(BASE + p, { headers: cookie ? { Cookie: cookie } : {} });
  let data = {};
  try { data = await r.json(); } catch { /* non-json */ }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') || '' };
}
async function login() {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
  });
  const h = r.headers.get('set-cookie') || '';
  const sid = (h.match(/base_sid=([^;]+)/) || [])[1] || '';
  return `base_sid=${sid}`;
}
const FACTORY = '/base-sdk/v1/app/factory';

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/dev/whoami')).ok) { up = true; break; } } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) {
      console.error(`临时实例没起来（端口 ${PORT}）：\n` + serverLog.slice(-2000));
      failCount++;
      // 结论行必须打印：verify-all 靠它读结果，缺了会让"启动失败"变成"解析失败"，掩盖真因
      console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
      process.exitCode = 1;
      return;
    }
    const cookie = await login();
    // W3 起读路径也要角色：给验收账号 owner + 全组织范围（副本库，不碰真库）
    const boot = await bootstrapPerm(BASE, cookie);
    check('授予 owner + override 后能读全量', boot.every((b) => b.ok), JSON.stringify(boot));

    console.log('\n[1] R1 门禁');
    const recipes = await req(FACTORY + '/recipes', { cookie });
    check('recipes 端点 200', recipes.status === 200, JSON.stringify(recipes.data).slice(0, 200));
    check('含 crm 与 sale 两份配方', !!recipes.data.recipes?.crm && !!recipes.data.recipes?.sale);
    const sc = recipes.data.selfCheck || [];
    check('所有配方 R1=PASS', sc.length >= 2 && sc.every((x) => x.r1 === 'PASS'), JSON.stringify(sc));
    check('所有配方有 Connector', sc.every((x) => x.connector === true));

    // docs/87：AI 工作台是可复用模块，不是跳平台页。配方的 chat 项必须是
    // 应用内 view，不能是 to:/workbench（那会整页跳走，用户明确否决）。
    const crmRecipe = JSON.parse(fs.readFileSync(path.join(root, 'recipes/crm.json'), 'utf8'));
    const chatNav = crmRecipe?.nav?.flatMap((g) => g.items || []).find((i) => i.key === 'chat');
    check('CRM 的 AI工作台是应用内 view', chatNav?.view === 'chat' && !chatNav?.to, JSON.stringify(chatNav));
    check('CRM 配方声明 chat 视图', crmRecipe?.views?.chat?.type === 'chat');

    // 源码静态门禁：模块无路由跳转、不直接读全局组织；三端都走同一个模块
    const readSrc = (p) => fs.readFileSync(path.join(root, p), 'utf8');
    const wbMod = readSrc('web/src/components/workbench/AiWorkbench.tsx');
    check('AiWorkbench 无 useNavigate', !/useNavigate\s*\(/.test(wbMod));
    check('AiWorkbench 不直接读全局组织', !/getActiveOrg\s*\(/.test(wbMod));
    check('AiWorkbench 收集三端 scope', /'platform'/.test(wbMod) && /'app'/.test(wbMod) && /'org'/.test(wbMod));
    // 禁止 Router 嵌套：只看真实 import / JSX 标签，忽略注释里的说明文字
    const wbCode = wbMod.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    check('AiWorkbench 不嵌套 Router', !/from ['"]react-router-dom['"][^;]*Router|<\s*(MemoryRouter|HashRouter|BrowserRouter|Router)[\s/>]/.test(wbCode));
    const factorySrc = readSrc('web/src/factory/GenericAppPage.tsx');
    const chatBranch = factorySrc.slice(factorySrc.indexOf("type === 'chat'"), factorySrc.indexOf("type === 'chat'") + 400);
    check('工厂 chat 视图渲染 AiWorkbench', /<AiWorkbench/.test(chatBranch) && !/AppEmpty/.test(chatBranch));
    const pageSrc = readSrc('web/src/pages/WorkbenchPage.tsx');
    check('平台 /chat 薄壳复用模块', /AiWorkbench/.test(pageSrc) && /conversationId/.test(pageSrc));

    // docs/88：智能体/协作记录做成应用内模块；自动化从 CRM 导航隐藏（暂缓）
    const allNav = crmRecipe?.nav?.flatMap((g) => g.items || []);
    const staffNav = allNav.find((i) => i.key === 'staff');
    const collabNav = allNav.find((i) => i.key === 'collab');
    check('CRM 智能体是应用内 view', staffNav?.view === 'staff' && !staffNav?.to, JSON.stringify(staffNav));
    check('CRM 协作记录是应用内 view', collabNav?.view === 'collab' && !collabNav?.to, JSON.stringify(collabNav));
    check('CRM 自动化已从导航隐藏', !allNav.some((i) => i.key === 'automation' || i.to === '/automation'), JSON.stringify(allNav.map((i) => i.key)));
    check('CRM 配方声明 productId', crmRecipe?.meta?.productId === 'prod_sszz_crm', crmRecipe?.meta?.productId);
    check('CRM 配方声明 staff/collab 视图', crmRecipe?.views?.staff?.type === 'staff' && crmRecipe?.views?.collab?.type === 'collab');
    const staffMod = readSrc('web/src/components/workbench/StaffModule.tsx');
    const collabMod = readSrc('web/src/components/workbench/CollabModule.tsx');
    check('StaffModule 按 product_id 过滤专属 agent', /product_id\s*===\s*scope\.productId/.test(staffMod));
    check('StaffModule 数据源是 base-sdk resources', /base-sdk\/v1\/resources\?type=agent/.test(staffMod));
    check('StaffModule 无路由跳转/无全局组织', !/useNavigate\s*\(/.test(staffMod) && !/getActiveOrg\s*\(/.test(staffMod));
    const collabCode = collabMod.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    check('CollabModule 无路由跳转/无全局组织', !/useNavigate\s*\(/.test(collabCode) && !/getActiveOrg\s*\(/.test(collabCode) && !/PageShell/.test(collabCode));
    const staffBranch = factorySrc.slice(factorySrc.indexOf("type === 'staff'"), factorySrc.indexOf("type === 'staff'") + 420);
    const collabBranch = factorySrc.slice(factorySrc.indexOf("type === 'collab'"), factorySrc.indexOf("type === 'collab'") + 240);
    check('工厂 staff 视图渲染 StaffModule 且传 productId', /<StaffModule/.test(staffBranch) && /productId/.test(staffBranch));
    check('工厂 collab 视图渲染 CollabModule', /<CollabModule/.test(collabBranch));
    const collabPageSrc = readSrc('web/src/pages/admin/AdminCollabPage.tsx');
    check('平台 /collab 薄壳复用 CollabModule', /CollabModule/.test(collabPageSrc) && /PageShell/.test(collabPageSrc));

    // 2026-11-19 UI 微调：漏斗去重复标题、智能体/协作记录换图标、通知入口移除
    const funnelFn = factorySrc.slice(factorySrc.indexOf('function FunnelView'), factorySrc.indexOf('function FunnelView') + 700);
    check('FunnelView 不再重复「销售漏斗」标题', !/<h2[^>]*>销售漏斗<\/h2>/.test(funnelFn) && !/按阶段分布 · 共/.test(funnelFn));
    check('FunnelView 保留截断边界提示', /funnelPartial/.test(funnelFn));
    const iconLine = factorySrc.split('\n').find((l) => /staff:\s*Users/.test(l)) || '';
    check('智能体图标用 Users（不再与工作台撞 Bot）', /staff:\s*Users\b/.test(iconLine));
    check('协作记录图标用 MessagesSquare', /collab:\s*MessagesSquare\b/.test(iconLine));
    const viewIconBlock = factorySrc.slice(factorySrc.indexOf('const VIEW_ICON'), factorySrc.indexOf('const LINK_ICON'));
    check('应用内视图 VIEW_ICON 含 staff/collab 图标', /staff:\s*Users\b/.test(viewIconBlock) && /collab:\s*MessagesSquare\b/.test(viewIconBlock));
    const shellSrc = readSrc('web/src/factory/shell/AppShell.tsx');
    check('外壳不再有通知铃铛入口', !/NotificationBell|to="\/handoff"|aria-label.*通知/.test(shellSrc));

    // 2026-11-19 导航分组合并：智能层在顶（chat/staff/collab）、业务层在下（list/funnel + includeStages）
    const navGroups = crmRecipe?.nav || [];
    check('CRM 导航只有两组', navGroups.length === 2, navGroups.map((g) => g.group).join('/'));
    check('CRM 第一组是智能层且含 AI工作台/智能体/协作记录',
      navGroups[0]?.group === '智能层'
      && ['chat', 'staff', 'collab'].every((k) => navGroups[0]?.items?.some((i) => i.key === k)),
      JSON.stringify(navGroups[0]?.items?.map((i) => i.key)));
    check('CRM 第二组是业务层且含商机列表/销售漏斗',
      navGroups[1]?.group === '业务层'
      && ['list', 'funnel'].every((k) => navGroups[1]?.items?.some((i) => i.key === k)),
      JSON.stringify(navGroups[1]?.items?.map((i) => i.key)));
    check('CRM 旧分组名「业务数据/智能能力」已消失', !navGroups.some((g) => ['业务数据', '智能能力'].includes(g.group)));
    check('业务层声明 includeStages（阶段并入而非单列）', navGroups[1]?.includeStages === true);
    check('工厂按 includeStages 并入阶段且保留独立兜底',
      /g\.includeStages && renderStageItems\(\)/.test(factorySrc) && /!hasStageHost/.test(factorySrc));

    // docs/90：第二智能应用（订单管理）= Odoo 家族第二个模块，配方升级成 CRM 同构新范式
    const saleRecipe = JSON.parse(fs.readFileSync(path.join(root, 'recipes/sale.json'), 'utf8'));
    const saleNavGroups = saleRecipe?.nav || [];
    const saleAllNav = saleNavGroups.flatMap((g) => g.items || []);
    check('sale 配方声明 productId=prod_sszz_odoo（Odoo 家族）', saleRecipe?.meta?.productId === 'prod_sszz_odoo', saleRecipe?.meta?.productId);
    check('sale 导航只有两组', saleNavGroups.length === 2, saleNavGroups.map((g) => g.group).join('/'));
    check('sale 第一组智能层含三件套 view（chat/staff/collab，无 to）',
      saleNavGroups[0]?.group === '智能层'
      && ['chat', 'staff', 'collab'].every((k) => {
        const it = saleNavGroups[0]?.items?.find((i) => i.key === k);
        return it?.view === k && !it?.to;
      }), JSON.stringify(saleNavGroups[0]?.items));
    check('sale 第二组业务层含 list/funnel 且 includeStages',
      saleNavGroups[1]?.group === '业务层' && saleNavGroups[1]?.includeStages === true
      && ['list', 'funnel'].every((k) => saleNavGroups[1]?.items?.some((i) => i.key === k)),
      JSON.stringify(saleNavGroups[1]));
    check('sale 声明 navStages + staff/collab 视图',
      saleRecipe?.navStages === true && saleRecipe?.views?.staff?.type === 'staff' && saleRecipe?.views?.collab?.type === 'collab');
    check('sale 自动化未加入导航', !saleAllNav.some((i) => i.key === 'automation' || i.to === '/automation'));
    const saleConn = JSON.parse(fs.readFileSync(path.join(root, 'base-server/connectors/odoo/sale.json'), 'utf8'));
    check('sale connector 补了 stage 字符串反查映射（阶段导航条数/筛选依赖）',
      (saleRecipe?.stages || []).every((s) => saleConn?.write?.stage?.reverse?.[s.key] != null),
      JSON.stringify(saleConn?.write?.stage?.reverse));
    check('sale stage reverse 是字符串值（state 是 selection 非 m2o）',
      Object.values(saleConn?.write?.stage?.reverse || {}).every((v) => typeof v === 'string'));

    // R1 负例：直接调 factory.checkR1 塞违规配方
    const factory = await import('../base-server/factory.mjs');
    const bad = { id: 'x', meta: {}, nav: [], views: { list: { type: 'list', fields: ['sale.order.state'] } }, fields: [{ key: 'sale.order.state', label: 'x', type: 'text' }] };
    check('R1 能抓到 Odoo 模型名违规', factory.checkR1(bad).some((v) => v.includes('模型名')));
    const bad2 = { id: 'x', meta: {}, nav: [], views: {}, fields: [{ key: 'stage_id', label: 'x', type: 'text' }] };
    check('R1 能抓到 Odoo 厂商字段违规', factory.checkR1(bad2).some((v) => v.includes('厂商字段')));

    console.log('\n[2] CRM 打样（Odoo 真实数据 + canonical 映射）');
    const crmBefore = await req(FACTORY + '/data/crm', { cookie });
    check('crm 端点 200', crmBefore.status === 200, JSON.stringify(crmBefore.data).slice(0, 200));
    check('ok=true', crmBefore.data.ok === true);
    check('source=odoo-jsonrpc', crmBefore.data.source === 'odoo-jsonrpc');
    const items = crmBefore.data.items || [];
    check('读到 5 条测试商机', items.length === 5, '实际=' + items.length);
    check('全带【测试】前缀', items.every((i) => String(i.name).startsWith('【测试】')));
    check('canonical 字段齐全', items.length > 0 && ['id', 'name', 'customer', 'stage', 'amount', 'owner'].every((k) => k in items[0]));
    check('阶段是 canonical key', items.every((i) => i.stage && ['new', 'qualified', 'proposal', 'won'].includes(i.stage.key)));
    check('阶段中文标签（非 Odoo 英文）', items.some((i) => i.stage.label === '新建' || i.stage.label === '赢得'));
    check('客户名为中文（m2o/文本正确）', items.some((i) => /三施|华远|星辰|蓝海|恒信/.test(String(i.customer))));
    check('id 为 odoo: 前缀', items.every((i) => i.id.startsWith('odoo:')));

    console.log('\n[3] 漏斗聚合');
    const funnel = crmBefore.data.funnel || [];
    check('漏斗 4 阶段', funnel.length === 4, JSON.stringify(funnel));
    const newBucket = funnel.find((f) => f.key === 'new');
    check('新建阶段 1 条 / 12万', newBucket && newBucket.count === 1 && newBucket.amount === 120000, JSON.stringify(newBucket));
    const wonBucket = funnel.find((f) => f.key === 'won');
    check('赢得阶段 1 条 / 36万', wonBucket && wonBucket.count === 1 && wonBucket.amount === 360000, JSON.stringify(wonBucket));
    check('漏斗标签为中文', funnel.every((f) => /[一-龥]/.test(f.label)));

    console.log('\n[4] T3 工厂验证：订单模块零代码出数');
    const sale = await req(FACTORY + '/data/sale', { cookie });
    check('sale 端点 200', sale.status === 200);
    check('读到 2 条真实订单', (sale.data.items || []).length === 2, JSON.stringify(sale.data.error || ''));
    check('订单 stage=草稿（canonical）', (sale.data.items || []).every((i) => i.stage?.key === 'draft'));
    check('订单金额正确映射', (sale.data.items || []).some((i) => i.amount > 100000));
    check('订单 deadLine=false 已归一为 null', (sale.data.items || []).every((i) => i.deadline === null || typeof i.deadline === 'string'));

    console.log('\n[5] 只读无副作用');
    const crmAfter = await req(FACTORY + '/data/crm', { cookie });
    check('两次读取条数一致', crmAfter.data.items?.length === items.length);
    check('数据未被 GET 改写', JSON.stringify(crmAfter.data.items) === JSON.stringify(items));

    console.log('\n[6] 安全反例');
    const noRecipe = await req(FACTORY + '/data/nonexistent', { cookie });
    check('不存在 appKey = 404', noRecipe.status === 404, 'status=' + noRecipe.status);
    const noAuth = await req(FACTORY + '/data/crm');
    check('未登录 = 401', noAuth.status === 401, 'status=' + noAuth.status);

    // 阶段导航（配方 navStages）：侧栏每档要带条数，且筛选后只返回该档
    const won = await req(FACTORY + '/data/crm?stage=won', { cookie });
    check('按阶段筛选只返回该档',
      won.status === 200 && (won.data.items || []).every((i) => i.stage?.key === 'won'),
      JSON.stringify((won.data.items || []).map((i) => i.stage?.key)));
    check('响应带回每档条数', !!won.data.meta?.stageCounts
      && Object.keys(won.data.meta.stageCounts).length === 4
      && typeof won.data.meta.stageCounts.new === 'number',
      JSON.stringify(won.data.meta?.stageCounts));
    check('meta.stage 回显当前筛选', won.data.meta?.stage === 'won', String(won.data.meta?.stage));
    // 计数是"全量分布"，不能因为筛选了 won 就每档只剩自己
    const allCount = await req(FACTORY + '/data/crm?limit=200', { cookie });
    check('筛选不改写各档计数口径',
      won.data.meta?.stageCounts?.new === allCount.data.meta?.stageCounts?.new,
      `${won.data.meta?.stageCounts?.new} vs ${allCount.data.meta?.stageCounts?.new}`);
    const badStage = await req(FACTORY + '/data/crm?stage=hacked', { cookie });
    check('非法阶段被拒（400，不静默返回全部）',
      badStage.status === 400 && badStage.data.error?.code === 'INVALID_VALUE',
      `status=${badStage.status}`);

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    await killAndWait(child);
    fs.writeFileSync(cfgPath, origText);
    await rmFileAsync(testDb, { tries: 6, waitMs: 250 }); // 尽力删；删不掉下次启动会清
  }
})().catch((e) => {
  console.error('验收异常：', e);
  fs.writeFileSync(cfgPath, origText);
  rmFile(testDb);
  process.exitCode = 1;
});
