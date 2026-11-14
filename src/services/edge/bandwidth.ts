/**
 * 带宽观测（T05 / Q6 定版口径）：
 *   - 组织月均带宽：上行字节数按组织月度聚合（chunked_uploads 装配量 + edge outbox
 *     受理量是上行主源；messages 落库量是 AI 响应侧近似下行）；
 *   - 活跃席位：当月有任一活动（消息/上传/客户端上报）的成员数；
 *   - 基线采集期：部署首月为基线月（报表标注「基线采集中」，次月起可对比）。
 *
 * 口径（Q6 定版）：观测不设限额、不额外计费——只做采集与报表，供运营对比
 * 「端云分工改造前后」的带宽变化。零明文内容，仅字节数与计数。
 */

import { getDb } from '../../db.js';
import { shanghaiMonthKey } from '../../credits/credit-config.js';

export interface OrgBandwidthMonthly {
  orgId: string;
  month: string;                 // 上海时区 YYYY-MM
  uploadBytes: number;           // 分块上传装配量（chunked_uploads.size_bytes 汇总）
  dedupedBytes: number;          // 秒传省去的字节数（命中 dedup 的会话 size 汇总）
  messageCount: number;          // 消息落库数（AI 响应侧近似）
  activeSeats: number;           // 当月活跃成员数
}

export interface BandwidthReportRow extends OrgBandwidthMonthly {
  orgName: string;
  isBaselineMonth: boolean;      // 基线采集期（部署首月）标注
}

/** 部署基线月：chunked_uploads 表最早记录所在月（无记录=当前月即基线） */
export function baselineMonth(): string {
  const row = getDb()
    .prepare('SELECT MIN(created_at) AS first FROM chunked_uploads')
    .get() as { first: string | null } | undefined;
  if (row?.first) return row.first.slice(0, 7);
  return shanghaiMonthKey().slice(0, 7);
}

/** 单组织月度带宽（缺数据补零；month 形如 2026-10） */
export function orgBandwidthMonthly(orgId: string, month?: string): OrgBandwidthMonthly {
  const m = (month ?? shanghaiMonthKey()).slice(0, 7);
  const monthStart = `${m}-01T00:00:00.000Z`;
  const monthEndExclusive = new Date(new Date(monthStart).getTime() + 31 * 86400_000).toISOString();

  // 上传字节（装配完成的会话按 size 计；秒传命中计 deduped）
  const uploadRow = getDb()
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN cu.assembled = 1 THEN cu.size_bytes ELSE 0 END), 0) AS uploaded,
         COALESCE(SUM(CASE WHEN cu.assembled = 1 AND cu.received_chunks = '[]' THEN cu.size_bytes ELSE 0 END), 0) AS deduped
       FROM chunked_uploads cu
       JOIN users u ON u.id = cu.owner_user_id
       WHERE u.org_id = ? AND cu.created_at >= ? AND cu.created_at < ?`,
    )
    .get(orgId, monthStart, monthEndExclusive) as { uploaded: number; deduped: number };

  // 消息量（组织成员当月落库消息数）
  const msgRow = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM messages m
       JOIN users u ON u.id = m.sender
       WHERE u.org_id = ? AND m.timestamp >= ? AND m.timestamp < ?`,
    )
    .get(orgId, monthStart, monthEndExclusive) as { n: number };

  // 活跃席位（当月有消息或上传的成员去重）
  const seatRow = getDb()
    .prepare(
      `SELECT COUNT(DISTINCT actor) AS n FROM (
         SELECT m.sender AS actor FROM messages m JOIN users u ON u.id = m.sender
         WHERE u.org_id = ? AND m.timestamp >= ? AND m.timestamp < ?
         UNION
         SELECT cu.owner_user_id FROM chunked_uploads cu JOIN users u ON u.id = cu.owner_user_id
         WHERE u.org_id = ? AND cu.created_at >= ? AND cu.created_at < ?
         UNION
         SELECT ecs.user_id FROM edge_client_status ecs
         WHERE ecs.org_id = ? AND ecs.updated_at >= ? AND ecs.updated_at < ?
       )`,
    )
    .get(orgId, monthStart, monthEndExclusive, orgId, monthStart, monthEndExclusive, orgId, monthStart, monthEndExclusive) as { n: number };

  return {
    orgId,
    month: m,
    uploadBytes: Number(uploadRow?.uploaded ?? 0),
    dedupedBytes: Number(uploadRow?.deduped ?? 0),
    messageCount: Number(msgRow?.n ?? 0),
    activeSeats: Number(seatRow?.n ?? 0),
  };
}

/** 管理后台对比报表（全组织 × 最近 N 月；按活跃席位降序） */
export function bandwidthReport(options?: { months?: number }): {
  baselineMonth: string;
  currentMonth: string;
  rows: BandwidthReportRow[];
} {
  const months = Math.max(1, Math.min(12, options?.months ?? 2));
  const base = baselineMonth();
  const now = shanghaiMonthKey().slice(0, 7);

  // 组织清单（全部 active）
  const orgs = getDb()
    .prepare("SELECT id, name FROM client_orgs WHERE status = 'active' ORDER BY name")
    .all() as Array<{ id: string; name: string }>;

  // 最近 N 月（从当前月往回）
  const monthList: string[] = [];
  const d = new Date(`${now}-01T00:00:00.000Z`);
  for (let i = 0; i < months; i += 1) {
    monthList.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() - 1);
  }

  const rows: BandwidthReportRow[] = [];
  for (const org of orgs) {
    for (const m of monthList) {
      const stats = orgBandwidthMonthly(org.id, m);
      if (stats.uploadBytes === 0 && stats.messageCount === 0 && stats.activeSeats === 0) continue;
      rows.push({
        ...stats,
        orgName: org.name,
        isBaselineMonth: m <= base,
      });
    }
  }
  rows.sort((a, b) => b.activeSeats - a.activeSeats || a.orgName.localeCompare(b.orgName));
  return { baselineMonth: base, currentMonth: now, rows };
}
