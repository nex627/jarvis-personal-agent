/**
 * 41 §2.2/§2.3 待办口径纯函数验收 —— 不连库、不落库、不依赖 m9 apply。
 *
 *   node scripts/verify-todo-scope.mjs
 *
 * 依据：docs/weave/41 §2.1（四处口径与 17:06 订正）、§2.3（不给 tasks 加 unit_id）、
 *       §2.4（root 视图不认 membership）、§四（错误码复用）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { scopeOf, TODO_SCOPES } from '../base-server/todo.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const placeholders = (sql) => (sql.match(/\?/g) || []).length;
const expectThrow = (fn, code) => {
  try { fn(); return false; } catch (e) { return e.code === code; }
};

const ORG = 'sanshi';
const UNIT = 'unit_sales';
const UNIT_PATH = '/sanshi/sales';

console.log('【1】契约形状');
check('TODO_SCOPES 恰好 mine / unit / all', TODO_SCOPES.join(',') === 'mine,unit,all');
const src = fs.readFileSync(path.join(process.cwd(), 'base-server/todo.mjs'), 'utf8');
check('是纯函数：不 import node:sqlite / DatabaseSync',
  !/DatabaseSync|node:sqlite/.test(src));
check('是纯函数：源码里没有任何 SELECT ... FROM tasks 的取数',
  !/FROM tasks\b/i.test(src));

console.log('\n【2】mine：与 todosFor() 基准形状一致，含守卫');
const mine = scopeOf(ORG, 'mine', { userId: 'u_dev_sales', avatarId: 'avatar_sales' });
check('where 含 avatar_id IS NOT NULL 守卫', /avatar_id IS NOT NULL/.test(mine.where));
check('where 同时含 assignee = ?', /assignee = \?/.test(mine.where));
check('params = [orgId, userId, avatarId]',
  JSON.stringify(mine.params) === JSON.stringify([ORG, 'u_dev_sales', 'avatar_sales']));
check('占位符数 = 参数数', placeholders(mine.where) === mine.params.length,
  `${placeholders(mine.where)} vs ${mine.params.length}`);
const mineNoAvatar = scopeOf(ORG, 'mine', { userId: 'u_dev_sales', avatarId: null });
check('没分身时仍带守卫，且 avatarId 落 NULL',
  /avatar_id IS NOT NULL/.test(mineNoAvatar.where) && mineNoAvatar.params[2] === null);
check('纯函数不查 accounts（分身由调用方给）',
  !/FROM accounts\b/i.test(mine.where));

console.log('\n【3】unit：成员现算，不碰 tasks 结构');
const unit = scopeOf(ORG, 'unit', { unitId: UNIT, unitPath: UNIT_PATH });
check('where 不含 tasks.unit_id（41 §2.3 明确禁止）', !/tasks\.unit_id/.test(unit.where));
check('成员集来自 unit_members，不是幽灵字段 accounts.team_id',
  /FROM unit_members/.test(unit.where) && !/team_id/.test(unit.where));
check('分身来自 accounts.avatar_resource_id', /a\.avatar_resource_id/.test(unit.where));
check('分身 JOIN 带 um2.org_id = a.tenant（防跨平台串味，41 §2.1 订正）',
  /um2\.org_id = a\.tenant/.test(unit.where));
check('分身子查询带 a.tenant = ? 平台过滤', /a\.tenant = \?/.test(unit.where));
check('分身子查询排除空分身', /a\.avatar_resource_id IS NOT NULL/.test(unit.where));
check('unit 视图同样保留 avatar_id IS NOT NULL 守卫',
  /avatar_id IS NOT NULL/.test(unit.where));
check('占位符数 = 参数数', placeholders(unit.where) === unit.params.length,
  `${placeholders(unit.where)} vs ${unit.params.length}`);
check('非 descendants 时 unit_id = ? 精确匹配，不查 org_units',
  /um\.unit_id = \?/.test(unit.where) && !/FROM org_units/.test(unit.where));

console.log('\n【4】include_descendants：物化路径，不是递归');
const deep = scopeOf(ORG, 'unit', {
  unitId: UNIT, unitPath: UNIT_PATH, includeDescendants: true,
});
check('用 org_units.path LIKE ? 取子树', /FROM org_units/.test(deep.where) && /u\.path LIKE \?/.test(deep.where));
check('不用 WITH RECURSIVE', !/WITH RECURSIVE/i.test(deep.where));
check('path 前缀参数以 % 结尾', deep.params.includes(`${UNIT_PATH}%`));
check('占位符数 = 参数数', placeholders(deep.where) === deep.params.length,
  `${placeholders(deep.where)} vs ${deep.params.length}`);
check('descendants 的参数比精确匹配多', deep.params.length > unit.params.length);

console.log('\n【5】all 与错误码');
const all = scopeOf(ORG, 'all');
check('all 只有 org_id 一个条件', all.where === 'org_id = ?' && all.params.length === 1);
check('未知 scope → bad_request', expectThrow(() => scopeOf(ORG, 'nope'), 'bad_request'));
check('缺 org_id → bad_request', expectThrow(() => scopeOf(null, 'mine', { userId: 'u_x' }), 'bad_request'));
check('mine 缺 user_id → bad_request', expectThrow(() => scopeOf(ORG, 'mine'), 'bad_request'));
check('unit 缺 unit_id → bad_request', expectThrow(() => scopeOf(ORG, 'unit'), 'bad_request'));
check('descendants 缺 unit_path → bad_request',
  expectThrow(() => scopeOf(ORG, 'unit', { unitId: UNIT, includeDescendants: true }), 'bad_request'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
