/**
 * E 组报销模块验收（docs/178 + docs/179 B 方案 + docs/180）。
 * 只读核对：hr_expense 已安装、报销表已建、菜单存在、孤儿已清、前端入口已注册。
 * 不做任何写操作。用法：node scripts/shot-expense-module.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const psql = (sql, db = 'odoo') =>
  execFileSync(
    'docker',
    [
      'exec', 'odoo19-db', 'sh', '-c',
      `PGPASSWORD=odoo psql -U odoo -d ${db} -tAc "${sql}"`,
    ],
    { encoding: 'utf8' },
  ).trim();

// ── 1. 模块与表 ────────────────────────────────────────────────────────
const state = psql("select state from ir_module_module where name='hr_expense'");
check('hr_expense 已安装', state === 'installed', `state=${state}`);

const tables = Number(
  psql("select count(*) from information_schema.tables where table_name like 'hr_expense%'"),
);
check('报销表已建', tables >= 6, `${tables} 张`);

const expenses = Number(psql("select count(*) from hr_expense"));
check('报销单表可读', !Number.isNaN(expenses), `${expenses} 条记录`);

// ── 2. 菜单（报销单 524 / 我的费用 526 / 待处理 528）──────────────────
for (const [id, label] of [[524, '报销单'], [526, '我的费用'], [528, '费用等待处理']]) {
  const n = Number(psql(`select count(*) from ir_ui_menu where id=${id}`));
  check(`菜单「${label}」存在 (id=${id})`, n === 1, `${n}`);
}

// ── 3. 四类孤儿已清零 ──────────────────────────────────────────────────
const orphans = {
  '员工联系人': psql(`select count(*) from hr_employee e left join res_partner p on e.work_contact_id=p.id where e.work_contact_id is not null and p.id is null`),
  '会计税关联': psql(`select count(*) from account_move_line_account_tax_rel r left join account_move_line l on r.account_move_line_id=l.id where l.id is null`),
  '库存路由产品': psql(`select count(*) from stock_route_product r left join product_product p on r.product_id=p.id where p.id is null`),
  '分析账户伙伴': psql(`select count(*) from account_analytic_account a left join res_partner p on a.partner_id=p.id where a.partner_id is not null and p.id is null`),
  '项目伙伴': psql(`select count(*) from project_project p left join res_partner r on p.partner_id=r.id where p.partner_id is not null and r.id is null`),
};
for (const [name, n] of Object.entries(orphans)) {
  check(`${name}孤儿已清零`, Number(n) === 0, `${n} 条`);
}

// ── 4. 备份留档 ────────────────────────────────────────────────────────
for (const f of [
  'orphan-work-contacts-before.txt',
  'orphan-account-tax-rel-before.txt',
  'orphan-stock-route-before.txt',
  'orphan-analytic-partner-before.txt',
  'orphan-project-partner-before.txt',
]) {
  check(`备份 ${f} 留档`, fs.existsSync(`.deploy-tmp/${f}`));
}

// ── 5. 前端入口已注册 ──────────────────────────────────────────────────
const nav = fs.readFileSync('web/src/components/layout/BusinessSubNav.tsx', 'utf8');
check('财务页注册 open-expenses 动作', nav.includes("key: 'open-expenses'"));
const dash = fs.readFileSync('web/src/components/finance/FinanceDashboard.tsx', 'utf8');
check('财务看板实现报销直链', dash.includes("'open-expenses': () =>") && dash.includes('menu_id=524'));

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
