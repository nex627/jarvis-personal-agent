/**
 * 增长总览的数据层（docs/140）
 *
 * 三个来源页各有自己的接口，这里只做**看板级聚合**（计数与状态），不复制明细解析：
 *   - 邮件 → /api/business/mail/campaigns、/messages?direction=out、/config/track-base-url
 *   - 社媒 → /api/business/social/dashboard、/accounts
 *   - 官网 → /api/business/website/overview
 *
 * 三条铁律（docs/140 §3）：
 *   1. 没数据就返回 null，由渲染层显示「—」或「未接入」，**不用 0 冒充缺失**；
 *   2. 某一块接口失败只让那一块 unavailable，不牵连整页；
 *   3. 百分比只在同渠道内计算（曝光→点击、触达→打开→回复），绝不跨渠道拼转化率。
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/api/client';
import type { SiteProfile, WebsiteAlert, WebsiteKpis } from '@/components/website/types';

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
/** 可能缺失的数值：undefined/null/'' 一律视为缺失（不折算成 0） */
const numOrNull = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 待审批的邮件活动（「今天要推进」用） */
export interface PendingCampaign {
  id: string;
  name: string;
  recipients: number;
  scheduledAt: string;
  owner: string;
}

export interface GrowthMail {
  available: boolean;
  sent: number;
  opened: number;
  replied: number;
  failed: number;
  active: number;
  pendingApproval: number;
  pending: PendingCampaign[];
  trackingOn: boolean;
  trackingDetail: string;
}

export interface GrowthSocial {
  available: boolean;
  /** 已知粉丝合计；所有账号都没填时为 null */
  followers: number | null;
  /** 填了粉丝数的账号数（< accounts 说明有账号没填） */
  followersFilled: number;
  accounts: number;
  published: number;
  pending: number;
  failed: number;
  queued: number;
  draft: number;
}

export interface GrowthSite {
  available: boolean;
  kpis: WebsiteKpis | null;
  profile: SiteProfile | null;
  alerts: WebsiteAlert[];
}

export interface GrowthData {
  mail: GrowthMail;
  social: GrowthSocial;
  site: GrowthSite;
}

const EMPTY_MAIL: GrowthMail = {
  available: false,
  sent: 0,
  opened: 0,
  replied: 0,
  failed: 0,
  active: 0,
  pendingApproval: 0,
  pending: [],
  trackingOn: false,
  trackingDetail: '未接入',
};

const EMPTY_SOCIAL: GrowthSocial = {
  available: false,
  followers: null,
  followersFilled: 0,
  accounts: 0,
  published: 0,
  pending: 0,
  failed: 0,
  queued: 0,
  draft: 0,
};

const EMPTY_SITE: GrowthSite = { available: false, kpis: null, profile: null, alerts: [] };

/** 进行中的邮件活动（原型的「待审批 / 已排期 / 发送中」三态） */
const MAIL_ACTIVE = ['approved', 'queued', 'paused'];

async function loadMail(): Promise<GrowthMail> {
  const [cmp, msg, track] = await Promise.allSettled([
    api.get<{ campaigns?: Row[] }>('/api/business/mail/campaigns'),
    api.get<{ messages?: Row[] }>('/api/business/mail/messages?direction=out'),
    api.get<{ base_url?: string; verify?: { ok?: boolean; reason?: string } | null }>(
      '/api/business/mail/config/track-base-url',
    ),
  ]);

  if (cmp.status === 'rejected' && msg.status === 'rejected') {
    return { ...EMPTY_MAIL, trackingDetail: '接口不可用' };
  }

  const campaigns = cmp.status === 'fulfilled' ? (cmp.value.campaigns ?? []) : [];
  const messages = msg.status === 'fulfilled' ? (msg.value.messages ?? []) : [];

  const sent = campaigns.reduce((s, c) => s + num(c.sent_count), 0);
  const opened = campaigns.reduce((s, c) => s + num(c.opened_count), 0);
  const replied = messages.filter((m) => str(m.status) === 'replied').length;
  const failed = messages.filter((m) => ['failed', 'bounced'].includes(str(m.status))).length;
  const active = campaigns.filter((c) => MAIL_ACTIVE.includes(str(c.status))).length;
  const pendingRows = campaigns.filter((c) => str(c.status) === 'pending_approval');

  let trackingOn = false;
  let trackingDetail = '未配置';
  if (track.status === 'fulfilled') {
    const baseUrl = str(track.value.base_url);
    const verify = track.value.verify ?? null;
    trackingOn = Boolean(baseUrl) && Boolean(verify?.ok);
    if (!baseUrl) trackingDetail = '未配置追踪域名';
    else if (!verify) trackingDetail = '已填域名，未自检';
    else if (verify.ok) trackingDetail = '域名可达，打开可回源';
    else trackingDetail = `自检未通过：${str(verify.reason) || '原因未知'}`;
  } else {
    trackingDetail = '状态读取失败';
  }

  return {
    available: true,
    sent,
    opened,
    replied,
    failed,
    active,
    pendingApproval: pendingRows.length,
    pending: pendingRows.slice(0, 4).map((c) => ({
      id: str(c.id),
      name: str(c.name) || '（未命名活动）',
      recipients: num(c.total_recipients),
      scheduledAt: str(c.scheduled_at),
      owner: str(c.created_by),
    })),
    trackingOn,
    trackingDetail,
  };
}

async function loadSocial(): Promise<GrowthSocial> {
  const [dash, acc] = await Promise.allSettled([
    api.get<{ totals?: Partial<Record<'draft' | 'pending' | 'queued' | 'published' | 'failed', number>> }>(
      '/api/business/social/dashboard',
    ),
    api.get<{ accounts?: Row[] }>('/api/business/social/accounts'),
  ]);

  if (dash.status === 'rejected' && acc.status === 'rejected') return EMPTY_SOCIAL;

  const totals = dash.status === 'fulfilled' ? (dash.value.totals ?? {}) : {};
  const accounts = acc.status === 'fulfilled' ? (acc.value.accounts ?? []) : [];

  // 粉丝：接口里 follower_count 允许为 null（账号详情没填），
  // 有值的求和、无值的不算 0 —— 否则「1 个账号 0 粉丝」会被当成真实结论。
  const filled = accounts
    .map((a) => numOrNull(a.follower_count))
    .filter((n): n is number => n != null);

  return {
    available: true,
    followers: filled.length ? filled.reduce((s, n) => s + n, 0) : null,
    followersFilled: filled.length,
    accounts: accounts.length,
    published: num(totals.published),
    pending: num(totals.pending),
    failed: num(totals.failed),
    queued: num(totals.queued),
    draft: num(totals.draft),
  };
}

async function loadSite(): Promise<GrowthSite> {
  try {
    const data = await api.get<{
      profile?: SiteProfile | null;
      kpis?: WebsiteKpis;
      alerts?: WebsiteAlert[];
    }>('/api/business/website/overview');
    return {
      available: true,
      kpis: data.kpis ?? null,
      profile: data.profile ?? null,
      alerts: data.alerts ?? [],
    };
  } catch {
    return EMPTY_SITE;
  }
}

export async function fetchGrowthData(): Promise<GrowthData> {
  const [mail, social, site] = await Promise.all([loadMail(), loadSocial(), loadSite()]);
  return { mail, social, site };
}

export function useGrowthData() {
  const [data, setData] = useState<GrowthData>({
    mail: EMPTY_MAIL,
    social: EMPTY_SOCIAL,
    site: EMPTY_SITE,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetchGrowthData());
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '增长数据加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { ...data, loading, error, reload };
}

// ---------- 展示工具 ----------

/** 千分位；缺失显示 — */
export function fmtNum(n: number | null | undefined): string {
  if (n == null) return '—';
  return n.toLocaleString('zh-CN');
}

/** 百分比（一位小数）；分母为 0 或缺失时 — */
export function pct(part: number | null | undefined, base: number | null | undefined): string {
  if (part == null || base == null || base <= 0) return '—';
  const v = (part / base) * 100;
  return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}%`;
}
