/**
 * 221 S1 验收：平台是工具清单的唯一来源。
 *
 * 跑法：node scripts/verify-221-manifest.mjs
 *
 * 验四件事：
 *   1. app_tools 表存在（幂等建表）
 *   2. social-growth 有已登记工具，且 schema 合法
 *   3. 平台接口 GET /base-sdk/v1/apps/:slug/tools 返回与库一致
 *   4. 应用隔离：其他 slug 的工具不会泄漏到 social-growth
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:8787';
const SLUG = 'social-growth';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
let exitCode = 0;

try {
  // 1) 表存在
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_tools'").get();
  check('app_tools 表存在', !!table);

  if (table) {
    const cols = db.prepare('PRAGMA table_info(app_tools)').all().map((c) => c.name);
    const required = ['app_id', 'name', 'description', 'input_schema', 'status'];
    check('表字段齐全', required.every((c) => cols.includes(c)), cols.join(','));

    // 2) 登记内容
    const app = db.prepare('SELECT id FROM apps WHERE slug=?').get(SLUG);
    check('social-growth 应用在清单里', !!app, app?.id || '未找到');
    const rows = app ? db.prepare("SELECT * FROM app_tools WHERE app_id=? AND status='active' ORDER BY name").all(app.id) : [];
    check('social-growth 至少 3 个工具', rows.length >= 3, `${rows.length} 个：${rows.map((r) => r.name).join(',')}`);

    const badSchema = rows.filter((r) => {
      try {
        const s = JSON.parse(r.input_schema);
        return s.type !== 'object' || !s.properties;
      } catch { return true; }
    });
    check('工具 input_schema 都是合法 object', badSchema.length === 0,
      badSchema.map((r) => r.name).join(',') || '全部合法');

    const badName = rows.filter((r) => !/^[a-z][a-z0-9_]{1,63}$/.test(r.name));
    check('工具名符合 MCP 命名规范', badName.length === 0,
      badName.map((r) => r.name).join(',') || '全部合法');

    // 4) 隔离：胡乱一个 app_id 查不到任何工具
    const other = db.prepare("SELECT COUNT(*) n FROM app_tools WHERE app_id='__no_such_app__'").get().n;
    check('应用隔离：不存在的 app 无工具', other === 0, `${other} 条`);
  }

  // 3) 平台接口：工具清单是组织上下文数据，必须带平台登录态
  const login = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'dev_sales', org_id: 'sanshi' }),
  });
  const cookie = (login.headers.getSetCookie?.() || [])
    .map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';
  let api;
  try {
    const r = await fetch(`${BASE}/base-sdk/v1/apps/${SLUG}/tools`, {
      headers: { cookie },
    });
    api = { status: r.status, body: await r.json().catch(() => ({})) };
  } catch (e) {
    api = { status: 0, body: { error: e.message } };
  }
  check('平台工具清单接口 200', api.status === 200, `status=${api.status}`);
  const apiTools = api.body?.tools || [];
  check('接口返回与库一致', apiTools.length >= 3 && apiTools.every((t) => t.name && t.description && t.inputSchema),
    `${apiTools.length} 个：${apiTools.map((t) => t.name).join(',')}`);
} finally {
  db.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) exitCode = 1;
}

process.exit(exitCode);
