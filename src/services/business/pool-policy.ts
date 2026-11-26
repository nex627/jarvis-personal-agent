// 公海策略（配置）读写 —— 单一落点。
//
// 为什么这段要抽出来：
//   管道/公海统计已切 Odoo（docs/166），但**策略参数本身**（回收天数、保护期、
//   持有上限）Odoo 没有对应表，是引擎侧配置，存在本地 `crm_pool_policies`。
//   两个路由文件（business-crm 旧域、business-crm-odoo Odoo 域）都要读它，
//   各自复制一份会重演「同一份配置两处实现」的老问题。
//
// 口径：`crm_pool_policies` 是**配置表**，不是业务数据表；README 里「本地表清零」
//   不包含它（同理还有 trade_document_types 等字典表）。

import { getDb } from '../../db.js';
import { nowIso, randomUUID } from './shared.js';

export interface PoolPolicy {
  id: string;
  owner_user_id: string;
  recycle_days: number;
  protection_days: number;
  max_holdings: number;
  claim_cooldown_days: number;
  auto_recycle_enabled: number;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

/** 读策略；没有则按默认值建一条（默认：30 天回收 / 7 天保护 / 上限 50 / 冷却 1 天）。 */
export function ensurePoolPolicy(ownerUserId: string): PoolPolicy {
  const db = getDb();
  const read = () =>
    db
      .prepare('SELECT * FROM crm_pool_policies WHERE owner_user_id = ?')
      .get(ownerUserId) as PoolPolicy | undefined;
  let row = read();
  if (!row) {
    db.prepare(
      `INSERT INTO crm_pool_policies (
        id, owner_user_id, recycle_days, protection_days, max_holdings,
        claim_cooldown_days, auto_recycle_enabled, updated_by, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(randomUUID(), ownerUserId, 30, 7, 50, 1, 1, ownerUserId, nowIso());
    row = read();
  }
  // read() 一定会命中（刚插入）；这里兜底避免类型上出现 undefined
  return (
    row ?? {
      id: '',
      owner_user_id: ownerUserId,
      recycle_days: 30,
      protection_days: 7,
      max_holdings: 50,
      claim_cooldown_days: 1,
      auto_recycle_enabled: 1,
      updated_by: ownerUserId,
      created_at: '',
      updated_at: '',
    }
  );
}
