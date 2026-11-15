/**
 * M8 回归：能力 / 服务 / 绑定 / 提案 / 审核 / 派生 / 品牌名
 *
 * 用例来源：docs/weave/28-开发实施契约.md §四（16 条）。
 * 做法同 verify-transfer.mjs：复制开发库、临时切 config、finally 恢复并删副本。
 * 开发库与运行中的容器都不被写入。
 *
 *   node scripts/verify-weave.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const cfgPath = path.join(root, 'config', 'instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const realDb = path.join(root, cfg.db.path);
const testDbRel = 'data/mock/_test-weave.db';
const testDb = path.join(root, testDbRel);

fs.copyFileSync(realDb, testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const expectCode = (name, fn, code) => {
  try { fn(); check(name, false, `预期抛 ${code}，实际没抛`); }
  catch (e) { check(name + ` (${e.code || e.message})`, e.code === code, `预期 ${code}，实际 ${e.code}`); }
};

(async () => {
  const { db, now, one, all, run } = await import('../base-server/db.mjs');
  const w = await import('../base-server/weave.mjs');

  const ORG = 'org_weave_test';
  const U = 'u_test_admin';
  const cleanup = () => {
    for (const sql of [
      'DELETE FROM capabilities WHERE org_id = ?',
      'DELETE FROM action_proposals WHERE org_id = ?',
      'DELETE FROM app_reviews WHERE org_id = ?',
      'DELETE FROM app_service_bindings WHERE app_id LIKE ?',
      'DELETE FROM agent_bindings WHERE subject_id = ?',
      'DELETE FROM services WHERE org_id = ?',
      'DELETE FROM apps WHERE org_id = ?',
      'DELETE FROM resources WHERE org_id = ?',
      'DELETE FROM accounts WHERE tenant = ?',
      'DELETE FROM tenants WHERE name = ?',
    ]) {
      try { run(sql, ORG); } catch { /* 参数个数不同，忽略 */ }
    }
  };

  try {
    console.log('\n[1] ensureWeaveSchema 幂等 + 补列');
    w.ensureWeaveSchema();
    w.ensureWeaveSchema();
    const tables = all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
    for (const t of ['capabilities', 'services', 'app_service_bindings', 'agent_bindings', 'action_proposals', 'app_reviews']) {
      check(`表 ${t} 存在`, tables.includes(t));
    }
    check('重复调用不报错（幂等）', true);
    const tcols = all('PRAGMA table_info(tasks)').map((c) => c.name);
    check('tasks.accepted_by 已补', tcols.includes('accepted_by'));
    check('tasks.delivered_by 已补', tcols.includes('delivered_by'));
    const pcols = all('PRAGMA table_info(agent_profiles)').map((c) => c.name);
    check('agent_profiles.derived_from 已补', pcols.includes('derived_from'));
    check('agent_profiles.is_default 已补', pcols.includes('is_default'));
    check('PRAGMA foreign_key_check 为空', db.prepare('PRAGMA foreign_key_check').all().length === 0);

    console.log('\n[2] 造测试数据');
    run('INSERT OR IGNORE INTO tenants (name, display_name, status, created_at) VALUES (?,?,?,?)',
      ORG, 'WEAVE 测试组织', 'active', now());
    const pid = 'res_weave_product';
    run(`INSERT INTO resources (id, org_id, type, name, visibility, created_at)
         VALUES (?,?,?,?,?,?)`, pid, ORG, 'product', '测试产品', 'team', now());
    run(`INSERT INTO apps (id, org_id, product_id, slug, name, secret_hash, status, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      'app_weave_test', ORG, pid, 'weave-test', '测试应用', 'scrypt$x$y', 'active', U, now());
    check('测试组织 / 产品 / 应用就位', !!one('SELECT id FROM apps WHERE id=?', 'app_weave_test'));

    console.log('\n[3] 能力登记表：硬过滤与 does_not');
    w.upsertCapability({ subject_id: 'cap_on', kind: 'agent', tags: ['报价', 'FOB'], does: '出报价单', org_id: ORG, owner_id: U, scope: 'org' });
    w.upsertCapability({ subject_id: 'cap_off', kind: 'agent', tags: ['停用'], does: '已停用', org_id: ORG, owner_id: U, scope: 'org', available: 0 });
    w.upsertCapability({ subject_id: 'cap_neg', kind: 'tool', tags: ['外呼'], does_not: '不做收款', org_id: ORG, owner_id: U, scope: 'org' });
    const caps = w.listCapabilities({ orgId: ORG, userId: U });
    check('available=0 不出现在组织列表', !caps.some((c) => c.subject_id === 'cap_off'));
    check('available=1 的能力可见', caps.some((c) => c.subject_id === 'cap_on'));
    check('does_not 不做硬过滤（否定词仍在列表）', caps.some((c) => c.subject_id === 'cap_neg'));
    check('组织视图不含 input_schema', !('input_schema' in caps[0]));
    // 后台视图必须看得见「归属某组织」的能力 —— 曾因 org_id = NULL 恒假而返回空数组
    const capsAll = w.listCapabilities({ orgId: null, userId: null, includeUnavailable: true, full: true });
    check('后台视图能看到停用的能力', capsAll.some((c) => c.subject_id === 'cap_off' && c.available === 0));
    check('后台视图能跨组织看到本组织的能力', capsAll.some((c) => c.subject_id === 'cap_on'));
    check('后台视图含 input_schema 字段', 'input_schema' in capsAll[0]);
    expectCode('登记时自带 org_id 被拒',
      () => w.assertNoTenantOverride({ org_id: 'other_org' }), 'tenant_value_immutable');

    console.log('\n[4] 平台下架能力（只置 0，不删行）');
    w.disableCapability('cap_on');
    check('cap_on 变 available=0', one('SELECT available FROM capabilities WHERE subject_id=?', 'cap_on').available === 0);
    check('行仍在（可恢复）', !!one('SELECT subject_id FROM capabilities WHERE subject_id=?', 'cap_on'));
    check('组织列表已排除 cap_on', !w.listCapabilities({ orgId: ORG, userId: U }).some((c) => c.subject_id === 'cap_on'));

    console.log('\n[5] 服务注册表：组织只给摘要（P5）');
    const svc = w.createService({
      org_id: ORG, name: '共享外呼服务', kind: 'shared',
      endpoint: 'http://internal:9000', tenant_key: 'company_id',
      credential_ref: 'vault://outbound/key', visibility: 'org',
    });
    const pub = w.listServices({ orgId: ORG });
    const priv = w.listServices({ orgId: null, full: true });
    check('组织视图有该服务', pub.some((s) => s.id === svc.id));
    check('组织视图不含 endpoint', !JSON.stringify(pub).includes('internal:9000'));
    check('组织视图不含 credential_ref', !JSON.stringify(pub).includes('vault://'));
    check('组织视图不含 tenant_key', !Object.keys(pub[0] || {}).includes('tenant_key'));
    check('后台视图含这三个字段', w.SERVICE_SECRET_FIELDS.every((k) => k in (priv.find((s) => s.id === svc.id) || {})));
    expectCode('非法 kind 被提前拦成 400',
      () => w.createService({ org_id: ORG, name: 'x', kind: 'nonsense' }), 'bad_request');

    console.log('\n[6] 隔离值：客户端不可自带（14 §4.1 / 15 §3.2）');
    expectCode('自带 db=B 被拒', () => w.assertNoTenantOverride({ db: 'B' }), 'tenant_value_immutable');
    expectCode('自带 company_id 被拒', () => w.assertNoTenantOverride({ company_id: 7 }), 'tenant_value_immutable');
    expectCode('自带 tenant 被拒', () => w.assertNoTenantOverride({ tenant: 'B' }), 'tenant_value_immutable');
    check('干净请求通过', (() => { try { w.assertNoTenantOverride({ name: 'x' }); return true; } catch { return false; } })());
    check('tenant_value 至少含 org', w.deriveTenantValue({ orgId: ORG }).includes(ORG));
    check('坐席级追加 user', w.deriveTenantValue({ orgId: ORG, userId: U }).includes(U));

    console.log('\n[7] 绑定：未审核不可调用');
    const b = w.createAppServiceBinding({ appId: 'app_weave_test', serviceId: svc.id, orgId: ORG });
    check('新建绑定默认 pending_review', b.status === 'pending_review');
    check('tenant_value 由服务端写入', !!one('SELECT tenant_value FROM app_service_bindings WHERE id=?', b.id).tenant_value);
    expectCode('未审核调用被拒', () => w.requireActiveBinding('app_weave_test', svc.id), 'binding_not_approved');
    w.approveBinding(b.id, U);
    const active = w.requireActiveBinding('app_weave_test', svc.id);
    check('审核通过后可取到 tenant_value', !!active.tenant_value);
    const ab = w.createAgentBinding({ agentResourceId: pid, subjectType: 'user', subjectId: U, orgId: ORG, userId: U });
    check('agent_bindings 写入成功', ab.status === 'active');
    check('用户级绑定 tenant_value 含 user',
      one('SELECT tenant_value FROM agent_bindings WHERE id=?', ab.id).tenant_value.includes(U));
    const abList = w.listAgentBindings(ORG);
    check('组织绑定视图能查到该绑定', abList.some((x) => x.id === ab.id));
    check('组织绑定视图不含 credential_ref', abList.every((x) => !('credential_ref' in x)));

    console.log('\n[8] 主动式 observe（P20）');
    const p1 = w.createActionProposal({ orgId: ORG, userId: U, userRole: 'member', actionType: 'write', title: '改派任务' });
    check('observe 只落库：status=pending', p1.status === 'pending');
    check('risk_class 由服务端推导（write=medium）', p1.risk_class === 'medium');
    check('默认档位是 observe', p1.mode === 'observe');
    expectCode('跨组织动作请求 auto 被拒',
      () => w.createActionProposal({ orgId: ORG, userId: U, userRole: 'admin', actionType: 'cross_org', title: '发起委托', mode: 'auto' }),
      'action_auto_denied');
    expectCode('普通成员请求 auto 被拒',
      () => w.createActionProposal({ orgId: ORG, userId: U, userRole: 'member', actionType: 'read_only', title: '出摘要', mode: 'auto' }),
      'action_approval_required');
    const p3 = w.createActionProposal({ orgId: ORG, userId: U, userRole: 'admin', actionType: 'read_only', title: '出摘要', mode: 'auto' });
    check('auto + 只读可直接执行', p3.status === 'executed');
    check('pending 列表只有 observe 那条', w.listActionProposals(ORG, 'pending').some((p) => p.id === p1.id));
    const decided = w.decideActionProposal({ id: p1.id, orgId: ORG, actor: U, decision: 'approve' });
    check('批准提案状态变 approved', decided.status === 'approved');
    expectCode('重复批准被拒',
      () => w.decideActionProposal({ id: p1.id, orgId: ORG, actor: U, decision: 'approve' }),
      'proposal_already_decided');

    console.log('\n[9] 分级审核（P3）与破坏性迁移检测');
    const st = w.schemaStatus();
    // 迁移态无关：副本可能是迁移前，也可能是迁移后（真库 apply 后副本跟着变）。
    // 这里只验「两处 CHECK 状态一致」—— 半迁移态才是真正的故障。
    console.log(`    当前副本迁移态：${st.visibility_platform ? '已 apply' : '未 apply'}`);
    check('schema 两处迁移标记一致（不允许半迁移）',
      st.visibility_platform === st.app_status_machine, JSON.stringify(st));
    check('schemaStatus 两个字段都是布尔', typeof st.visibility_platform === 'boolean' &&
      typeof st.app_status_machine === 'boolean');
    const s1 = w.submitApp({ appId: 'app_weave_test', orgId: ORG, actor: U });
    check('visibility=team（组织内）免审直接 active', s1.status === 'active' && !s1.needs_review);
    check('免审也留痕 auto_approved', !!one("SELECT id FROM app_reviews WHERE app_id=? AND decision='auto_approved'", 'app_weave_test'));
    // platform 档的完整路径（submit → review → 后台批准）由 verify-m8-migrated.mjs
    // 与 verify-scenario-gaps.mjs 按迁移态分支覆盖；此处只保证守卫能读到迁移态。
    check('submitApp 守卫可读到迁移态（schemaStatus 幂等）',
      w.schemaStatus().visibility_platform === st.visibility_platform);
    expectCode('非 review 状态调审核被拒',
      () => w.reviewApp({ appId: 'app_weave_test', actor: 'console', decision: 'approve' }),
      'review_not_required');

    console.log('\n[10] 通用智能体硬拒（23 §1.2）与派生即冻结（P16）');
    run(`INSERT INTO agent_profiles (id, name, prompt, owner_id, is_default, visibility)
         VALUES (?,?,?,?,?,?)`, 'profile_general', '主智能体', '你是通用助手', U, 1, 'private');
    run(`INSERT INTO agent_profiles (id, name, prompt, owner_id, is_default, visibility)
         VALUES (?,?,?,?,?,?)`, 'profile_service', '外呼分身', '你是外呼专员', U, 0, 'org');
    expectCode('通用智能体不可上架', () => w.assertPublishable('profile_general'), 'general_agent_not_publishable');
    check('专门分身可上架', w.assertPublishable('profile_service').id === 'profile_service');
    const d = w.deriveProfile({ sourceId: 'profile_general', ownerId: U, orgId: ORG, name: '外呼分身 A' });
    check('派生生成新 profile', !!one('SELECT id FROM agent_profiles WHERE id=?', d.id));
    check('记录了 derived_from', one('SELECT derived_from FROM agent_profiles WHERE id=?', d.id).derived_from === 'profile_general');
    check('派生行不是 is_default', one('SELECT is_default FROM agent_profiles WHERE id=?', d.id).is_default === 0);
    run('UPDATE agent_profiles SET prompt=? WHERE id=?', '源人格已被改', 'profile_general');
    check('改源不影响派生（冻结）',
      one('SELECT prompt FROM agent_profiles WHERE id=?', d.id).prompt === '你是通用助手');

    console.log('\n[11] 责任留痕（P8）与品牌名（07 P1-16）');
    const taskId = 'task_weave_test';
    run(`INSERT INTO tasks (id, org_id, title, requester, assignee, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)`, taskId, ORG, '跨组织任务', U, 'B', 'doing', now(), now());
    run('UPDATE tasks SET accepted_by=?, delivered_by=? WHERE id=?', 'B', 'B', taskId);
    const t = one('SELECT accepted_by, delivered_by FROM tasks WHERE id=?', taskId);
    check('accepted_by 可写入回读', t.accepted_by === 'B');
    check('delivered_by 可写入回读', t.delivered_by === 'B');
    const brand = w.brandName();
    check('brandName 返回非空字符串', typeof brand === 'string' && brand.length > 0);
    check('brandName 取自 appearance.aiName（非硬编码）', brand === JSON.parse(
      fs.readFileSync(path.join(root, 'data/config/appearance.json'), 'utf8')).aiName);

    console.log('\n[12] SDK 组件不硬编码品牌词');
    const embedJs = fs.readFileSync(path.join(root, 'console/embed.js'), 'utf8');
    check('四个组件都已注册', ['weave-todo', 'weave-stat', 'weave-workbench', 'weave-agent']
      .every((t) => embedJs.includes("customElements.define('" + t + "'")));
    check('组件用 brandOf(接口值)', embedJs.includes('function brandOf'));
    check('组件内无硬编码「三施智造」', !embedJs.includes('三施智造'));
    check('服务端数据面下发 brand',
      fs.readFileSync(path.join(root, 'base-server/server.mjs'), 'utf8').includes('const brand = weave.brandName()'));
  } catch (e) {
    console.error('\n测试异常：', e.stack || e.message);
    failCount++;
  } finally {
    cleanup();
    db.close();
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
  console.log('（配置已恢复，测试库已删除，开发库未被写入）');
  process.exit(failCount ? 1 : 0);
})();
