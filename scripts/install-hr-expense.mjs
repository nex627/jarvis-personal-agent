/**
 * 本地 Odoo 安装 hr_expense 模块（docs/178 E 组）。
 * 只读前置 + 一次写操作 + 回读确认；不做任何数据伪造。
 * 用法：node scripts/install-hr-expense.mjs
 */
import { execFileSync } from 'node:child_process';

const PW = execFileSync('docker', ['exec', 'sanshi-engine', 'printenv', 'ODOO_PASSWORD'], {
  encoding: 'utf8',
}).trim();
const BASE = 'http://127.0.0.1:8069';

async function rpc(path, params, cookie) {
  const resp = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params, id: Date.now() }),
  });
  const setCookie = resp.headers.get('set-cookie');
  const json = await resp.json();
  if (json.error) throw new Error(`${path}: ${JSON.stringify(json.error).slice(0, 500)}`);
  return { result: json.result, cookie: setCookie?.split(';')[0] };
}

function state() {
  return execFileSync('docker', [
    'exec', 'odoo19-db', 'sh', '-c',
    `PGPASSWORD=odoo psql -U odoo -d odoo -tAc "select name,state from ir_module_module where name='hr_expense'"`,
  ], { encoding: 'utf8' }).trim();
}

console.log('安装前:', state());
const { result: session, cookie } = await rpc('/web/session/authenticate', {
  db: 'odoo', login: 'admin', password: PW,
});
if (!session?.uid) throw new Error('Odoo 登录失败');
console.log('登录 uid:', session.uid);

const { result: ids } = await rpc('/web/dataset/call_kw', {
  model: 'ir.module.module', method: 'search',
  args: [[['name', '=', 'hr_expense']]], kwargs: {},
}, cookie);
if (!ids?.length) throw new Error('未找到 hr_expense 模块记录');
console.log('模块 id:', ids);

await rpc('/web/dataset/call_kw', {
  model: 'ir.module.module', method: 'button_immediate_install',
  args: [ids], kwargs: {},
}, cookie);
console.log('button_immediate_install 已调用');

const after = state();
console.log('安装后:', after);
if (!/installed/.test(after)) throw new Error(`安装未生效: ${after}`);

const { result: tables } = await rpc('/web/dataset/call_kw', {
  model: 'ir.ui.menu', method: 'search',
  args: [[['name', 'ilike', '费用']]], kwargs: {},
}, cookie);
console.log('费用相关菜单 ids:', JSON.stringify(tables));
