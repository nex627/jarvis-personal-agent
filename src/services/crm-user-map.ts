// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件。需求: CRM-ODOO-01（2026-10-28 重构为「客户以 Odoo 为主键」）
//
// 作用：**人员翻译**。Odoo 的负责人是整数 uid（res_users.id），引擎的
//       owner_user_id 是字符串（users.id，uuid）。两个 id 体系之间必须有张对照表。
//
// 🔴 与已废弃的 `crm_odoo_map` 的本质区别（别再把两者混为一谈）：
//
//   |            | crm_odoo_map（已删）        | crm_user_map（本文件）      |
//   |------------|------------------------------|------------------------------|
//   | 一行代表   | 一条客户记录                  | 一个人                       |
//   | 规模       | 随客户数无限增长              | 7 行，一次配好               |
//   | 谁来登记   | 谁创建谁登记 ⇒ 智能体直写 Odoo | 人工配置 ⇒ 不会漏             |
//   | 漏了的后果 | 那条客户「未分配」            | 不可能漏（没人就没负责人）    |
//
//   前者是「给客户记录编个引擎 uuid」，理由是"保持 URL 稳定"——但 Odoo 的
//   crm_lead.id 本来就是稳定主键，uuid 反而是额外引入的一层，且智能体/外部集成
//   直接写 Odoo 时必然漏登记。本地实测该表 0 行，等于从没生效，故删除。
//
//   后者翻译的是**人**：不翻译的话 Odoo 返回 `user_id: [8, "三施智造销售专员"]`
//   这个数组，引擎不知道该对应哪个用户，"我的客户"永远算不出来。
// ──────────────────────────────────────────────────────────────────────────
import { getDb } from '../db.js';
import { odooCallKw } from './odoo-client.js';
import { logger } from '../logger.js';

let ensured = false;
let ensuring: Promise<void> | null = null;

export function ensureCrmUserMapSchema(): void {
  if (ensured) return;
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS crm_user_map (
      hc_user_id TEXT PRIMARY KEY,                     -- 引擎 users.id（uuid）
      odoo_uid   INTEGER NOT NULL UNIQUE,              -- Odoo res_users.id
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  ensured = true;
}

/**
 * 引导默认映射：把引擎的 admin 绑到**Odoo 里实际承担业务的那个账号**。
 *
 * 🔴 2026-10-28 实测教训：第一版默认绑 `ODOO_USER`（happyclaw / uid 7）——
 *    那是 MCP 集成账号，在 Odoo 里**一条 CRM 记录都不负责**。
 *    结果映射表建好了、列表也通了，但「我的客户」仍是 0，全部挤进公海。
 *    Odoo 实际负责人分布（本地库）：uid 2 三施管理员 21 条 / uid 5 Marc Demo 10 条
 *    / uid 8 三施智造销售专员 6 条 / 无负责人 13 条。
 *
 * 选择顺序：hc.sales（销售岗，业务主体）→ ODOO_USER → 最小 uid。
 * 演示时「我的客户」就正好是销售名下那几条，符合"以销售身份看自己客户"的心智。
 *
 * **幂等**：已有任何映射就不动，避免覆盖人工配置。
 */
export async function seedDefaultUserMapping(hcAdminUserId: string): Promise<void> {
  ensureCrmUserMapSchema();
  const db = getDb();
  const n = (db.prepare('SELECT COUNT(*) AS n FROM crm_user_map').get() as { n: number }).n;
  if (n > 0) return;
  try {
    const pick = async (login: string): Promise<number | undefined> => {
      const rows = (await odooCallKw('res.users', 'search_read', [[['login', '=', login]]], {
        fields: ['id', 'login'],
        limit: 1,
      })) as Array<{ id: number; login: string }>;
      return rows[0]?.id;
    };

    let uid = await pick('hc.sales');
    let via = 'hc.sales';
    if (!uid) {
      const preferred = process.env.ODOO_USER || 'happyclaw';
      uid = await pick(preferred);
      via = preferred;
    }
    if (!uid) {
      const anyUser = (await odooCallKw('res.users', 'search_read', [[]], {
        fields: ['id', 'login'],
        limit: 1,
        order: 'id asc',
      })) as Array<{ id: number; login: string }>;
      uid = anyUser[0]?.id;
      via = 'first-user';
    }
    if (!uid) {
      logger.warn('[crm-user-map] Odoo 无任何用户，跳过默认映射');
      return;
    }
    setUserMapping(hcAdminUserId, uid);
    logger.info({ hcAdminUserId, odooUid: uid, via }, '[crm-user-map] 已建立默认映射');
  } catch (err) {
    logger.warn({ err }, '[crm-user-map] 默认映射建立失败（不阻断 CRM 读取）');
  }
}

/** 写一条映射（幂等，同 hc_user 覆盖；同时腾出冲突的 odoo_uid）。 */
export function setUserMapping(hcUserId: string, odooUid: number): void {
  ensureCrmUserMapSchema();
  const db = getDb();
  db.prepare('DELETE FROM crm_user_map WHERE odoo_uid = ? AND hc_user_id <> ?').run(odooUid, hcUserId);
  db.prepare(
    `INSERT INTO crm_user_map (hc_user_id, odoo_uid, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(hc_user_id) DO UPDATE SET odoo_uid = excluded.odoo_uid, updated_at = excluded.updated_at`,
  ).run(hcUserId, odooUid);
}

/** 引擎用户 → Odoo uid。未映射返回 null。 */
export function odooUidOf(hcUserId: string | undefined): number | null {
  if (!hcUserId) return null;
  ensureCrmUserMapSchema();
  const row = getDb()
    .prepare('SELECT odoo_uid FROM crm_user_map WHERE hc_user_id = ?')
    .get(hcUserId) as { odoo_uid: number } | undefined;
  return row?.odoo_uid ?? null;
}

/** Odoo uid → 引擎用户。未映射返回空串（前端按「未分配」处理）。 */
export function hcUserIdOf(odooUid: number | null | undefined): string {
  if (!odooUid) return '';
  ensureCrmUserMapSchema();
  const row = getDb()
    .prepare('SELECT hc_user_id FROM crm_user_map WHERE odoo_uid = ?')
    .get(odooUid) as { hc_user_id: string } | undefined;
  return row?.hc_user_id ?? '';
}

/** 全量对照，供列表一次性翻译（避免 N 次查询）。 */
export function odooToHcMap(): Map<number, string> {
  ensureCrmUserMapSchema();
  const rows = getDb()
    .prepare('SELECT hc_user_id, odoo_uid FROM crm_user_map')
    .all() as Array<{ hc_user_id: string; odoo_uid: number }>;
  return new Map(rows.map((r) => [r.odoo_uid, r.hc_user_id]));
}

/** 供路由/脚本在启动后确保 schema 就绪。 */
export async function ensureCrmUserMapOnce(): Promise<void> {
  if (ensured) return;
  if (!ensuring) ensuring = Promise.resolve().then(() => ensureCrmUserMapSchema());
  await ensuring;
}
