// 邮件业务看板数据服务：真实后端（/api/business/mail/*）优先，
// 失败回退本文件内的前端预览数据并由页面如实标注。
// 红线：
// - 打开数据只来自真实追踪像素事件（需管理员配置 mail.public_base_url），
//   未配置时「已打开」恒为空 —— 属实情；点击追踪未实现，绝不伪造。
// - IMAP 收件同步未启用，本页只展示外发记录（direction=out），不伪造收件箱。
// - 邮件 API 永不返回凭据；本服务不承载批量发送动作（发送走活动审批流），
//   仅提供客户 360 里的一对一单封发送入口。

import { api } from '../api/client';

export type DeliveryStatus =
  | '已发送'
  | '已打开'
  | '已点击'
  | '已回复'
  | '发送失败'
  | '已跳过'
  | '排队中';

export interface MailAccountCard {
  id: string;
  provider: string;
  address: string;
  webmail: string;
  summary: string;
  color: string;
  /** 该账号当前能不能发信（已启用 且 连通性测试通过） */
  healthy: boolean;
}

/** 账户管理用的明细行（后端已脱敏：不含用户名与凭据三元组） */
export interface MailAccountDetail {
  id: string;
  email_address: string;
  display_name: string;
  provider: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  webmail_url: string;
  status: string;
  last_test_at: string;
  last_test_ok: boolean;
}

/** 拉取邮箱账户明细（脱敏后），供「管理邮箱」弹窗展示与编辑预填 */
export async function fetchMailAccountDetails(): Promise<MailAccountDetail[]> {
  const res = await api.get<{ accounts?: Row[] }>(
    '/api/business/mail/accounts',
  );
  return (res.accounts ?? []).map((r) => ({
    id: str(r.id),
    email_address: str(r.email_address),
    display_name: str(r.display_name),
    provider: str(r.provider),
    smtp_host: str(r.smtp_host),
    smtp_port: num(r.smtp_port) || 465,
    smtp_secure: r.smtp_secure === 1 || r.smtp_secure === true,
    webmail_url: str(r.webmail_url),
    status: str(r.status),
    last_test_at: str(r.last_test_at),
    last_test_ok: r.last_test_ok === 1 || r.last_test_ok === true,
  }));
}

export interface DeliveryRow {
  id: string;
  time: string;
  accountId: string;
  customer: string;
  address: string;
  country: string;
  subject: string;
  automation: string;
  status: DeliveryStatus;
  note: string;
}

export interface MailCampaignCard {
  id: string;
  name: string;
  rule: string;
  schedule: string;
  sent: number;
  /** 首次打开像素回源计数（未配置追踪域名时为 0） */
  opened: number;
  replyRate: string;
  nextRun: string;
  active: boolean;
  /** 后端原始状态：draft|pending_approval|approved|queued|paused|completed|canceled */
  status: string;
  /** 状态中文标签（草稿/待审批/运行中/已暂停/已完成/已取消） */
  statusLabel: string;
  /** 创建人；审批人不能与创建人相同（后端强制的审批回避） */
  createdBy: string;
  /** 【T24②】收件人总数（后端 total_recipients；0 = 无有效收件人，不会发送） */
  recipientTotal: number;
  /** 【T24②】待发送（recipients.status='pending'） */
  pendingCount: number;
  /** 【T24②】已抑制（进抑制名单/退订，发送时被跳过）；null = 后端未提供（显示 —） */
  suppressedCount: number | null;
}

export interface MailAlertItem {
  label: string;
  /** 可跳转的明细筛选；null 表示该告警不落在外发记录里 */
  filter: DeliveryStatus | null;
  /** 直接打开「管理邮箱账户」弹窗（账号类问题在这里才能修） */
  openManager?: boolean;
}

/** 真实模式 KPI：opened 来自真实打开事件；trackingEnabled=已配置追踪域名 */
export interface MailKpis {
  windowDays: number;
  planned: number;
  sent: number;
  opened: number;
  replied: number;
  failed: number;
  queued: number;
  trackingEnabled: boolean;
}

// ---------- 前端预览数据（真实接口不可用时的回退展示） ----------

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const MAIL_ACCOUNTS: MailAccountCard[] = [
  {
    id: 'primary',
    provider: '网易企业邮',
    address: 'sales@company.com',
    webmail: 'https://mail.163.com/',
    summary: '发件账号 · 最近同步 5 分钟前',
    color: 'bg-red-50 text-red-600',
    healthy: true,
  },
  {
    id: 'outlook',
    provider: 'Microsoft 365',
    address: 'export@company.com',
    webmail: 'https://outlook.office.com/mail/',
    summary: '备用业务账号 · 连接正常',
    color: 'bg-sky-50 text-sky-600',
    healthy: true,
  },
];

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const MAIL_DELIVERIES: DeliveryRow[] = [
  {
    id: '1',
    time: '09:12',
    accountId: 'primary',
    customer: 'NordPipe GmbH',
    address: 'purchasing@nordpipe.de',
    country: '德国',
    subject: 'Industrial Valve Solutions for Your 2026 Projects',
    automation: '欧洲A级客户首轮开发',
    status: '已回复',
    note: '客户询问 DN150 产品认证和汉堡港交期，已生成询盘待办。',
  },
  {
    id: '2',
    time: '09:26',
    accountId: 'primary',
    customer: 'Volga Industrial LLC',
    address: 'procurement@volga-industrial.ru',
    country: '俄罗斯',
    subject: 'Промышленные клапаны — предложение о сотрудничестве',
    automation: '俄罗斯公海客户开发',
    status: '已打开',
    note: '邮件已打开 2 次，暂未回复；后续序列将在 3 天后继续。',
  },
  {
    id: '3',
    time: '10:03',
    accountId: 'outlook',
    customer: 'Atlas Flow Inc.',
    address: 'sourcing@atlasflow.com',
    country: '美国',
    subject: 'Follow-up on Quotation QT-260914',
    automation: '报价跟进业务',
    status: '已点击',
    note: '客户点击了产品目录链接，报价仍在有效期内。',
  },
  {
    id: '4',
    time: '10:18',
    accountId: 'outlook',
    customer: 'Mekong Industrial',
    address: 'buyer@mekong-industrial.vn',
    country: '越南',
    subject: 'Technical Datasheet and Delivery Plan',
    automation: '东南亚重点客户培育',
    status: '已发送',
    note: '发送成功，等待客户阅读。',
  },
  {
    id: '5',
    time: '10:41',
    accountId: 'primary',
    customer: 'Baltic Process OÜ',
    address: 'info@baltic-process.ee',
    country: '爱沙尼亚',
    subject: 'Process Equipment Cooperation',
    automation: '欧洲A级客户首轮开发',
    status: '已跳过',
    note: '同一域名 24 小时内已经触达，按去重规则跳过。',
  },
  {
    id: '6',
    time: '11:05',
    accountId: 'outlook',
    customer: 'Caspian Engineering',
    address: 'purchase@caspian-eng.com',
    country: '哈萨克斯坦',
    subject: 'Product Introduction and Regional Support',
    automation: '中亚客户开发',
    status: '发送失败',
    note: '收件服务器暂时拒绝连接，将在 30 分钟后按规则重试。',
  },
];

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const MAIL_CAMPAIGNS: MailCampaignCard[] = [
  {
    id: 'camp-1',
    name: '俄罗斯公海客户开发',
    rule: '俄罗斯 · A/B级 · 新进入公海',
    schedule: '工作日 09:00',
    sent: 126,
    opened: 54,
    replyRate: '8.7%',
    nextRun: '明天 09:00',
    active: true,
    status: 'queued',
    statusLabel: '运行中',
    createdBy: 'demo-admin',
    recipientTotal: 126,
    pendingCount: 0,
    suppressedCount: 4,
  },
  {
    id: 'camp-2',
    name: '报价后第 3/7 天跟进',
    rule: '已报价 · 未回复 · 报价有效',
    schedule: '每天 10:30',
    sent: 48,
    opened: 21,
    replyRate: '16.4%',
    nextRun: '今天 15:30',
    active: true,
    status: 'queued',
    statusLabel: '运行中',
    createdBy: 'demo-admin',
    recipientTotal: 48,
    pendingCount: 0,
    suppressedCount: 2,
  },
  {
    id: 'camp-3',
    name: '沉默客户重新激活',
    rule: '90天未互动 · 排除退订和流失',
    schedule: '每周二 14:00',
    sent: 82,
    opened: 30,
    replyRate: '5.1%',
    nextRun: '—',
    active: false,
    status: 'paused',
    statusLabel: '已暂停',
    createdBy: 'demo-admin',
    recipientTotal: 82,
    pendingCount: 0,
    suppressedCount: 6,
  },
];

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const MAIL_ALERTS: MailAlertItem[] = [
  { label: '1 封邮件等待失败重试确认', filter: '发送失败' },
  { label: '4 位客户因去重或风险规则跳过', filter: '已跳过' },
];

/**
 * 最近一次打开的追踪地址自检结论（随看板加载一起刷新）。
 * 供页面就地提示「追踪配了但回不来」——这正是「客户打开」长期为 0 的隐藏原因。
 */
export const MAIL_TRACK: { verify: TrackVerifyState | null } = { verify: null };

/** 示例 KPI（与上方示例明细一致；真实模式会被覆盖为统计值） */
// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const MAIL_KPIS: MailKpis = {
  windowDays: 1,
  planned: 40,
  sent: 32,
  opened: 18,
  replied: 4,
  failed: 4,
  queued: 0,
  trackingEnabled: false,
};

// ---------- 真实后端接入 ----------

export type MailBoardSource = 'real' | 'demo';

export interface MailBoardLoadResult {
  source: MailBoardSource;
  reason?: string;
}

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * ISO(UTC) → 本地时区 `YYYY-MM-DD HH:mm`。
 * 后端存的是 UTC（如 2026-09-27T13:12:43.648Z），直接 slice(0,16) 会被当成本地时间显示，
 * 东八区少 8 小时。解析不出来时退回原来的截断写法，不显示 NaN。
 */
export function formatLocalTs(iso?: unknown): string {
  const raw = str(iso);
  if (!raw) return '';
  const t = new Date(raw);
  if (!Number.isFinite(t.getTime())) return raw.slice(0, 16).replace('T', ' ');
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

function splice<T>(target: T[], next: T[]): void {
  target.length = 0;
  for (const item of next) target.push(item);
}

function spliceKpis(next: MailKpis): void {
  Object.assign(MAIL_KPIS, next);
}

const ACCOUNT_COLORS = [
  'bg-red-50 text-red-600',
  'bg-sky-50 text-sky-600',
  'bg-emerald-50 text-emerald-600',
  'bg-violet-50 text-violet-600',
];

const STATUS_ZH: Record<string, string> = {
  draft: '草稿',
  pending_approval: '待审批',
  approved: '已批准',
  queued: '运行中',
  paused: '已暂停',
  completed: '已完成',
  canceled: '已取消',
};

/** 活动状态中文标签：未知状态如实回显原值，不猜 */
export function campaignStatusLabel(status: string): string {
  return STATUS_ZH[status] ?? status;
}

function statusOfMessage(r: Row): DeliveryStatus {
  switch (str(r.status)) {
    case 'sent':
      // 真实打开事件（首次打开像素回源）→ 已打开
      return str(r.first_opened_at) ? '已打开' : '已发送';
    case 'replied':
      return '已回复';
    case 'failed':
    case 'bounced':
      return '发送失败';
    case 'queued':
      return '排队中';
    default:
      return '已发送';
  }
}

export async function loadMailBoardFromApi(): Promise<MailBoardLoadResult> {
  try {
    const [accRes, msgRes, cmpRes, custRes, trackRes] = await Promise.all([
      api.get<{ accounts?: Row[] }>('/api/business/mail/accounts'),
      api.get<{ messages?: Row[] }>(
        '/api/business/mail/messages?direction=out',
      ),
      api.get<{ campaigns?: Row[] }>('/api/business/mail/campaigns'),
      api.get<{ customers?: Row[] }>('/api/business/crm/customers'),
      api
        .get<{ base_url?: string; verify?: TrackVerifyState | null }>(
          '/api/business/mail/config/track-base-url',
        )
        .catch(() => ({ base_url: '', verify: null })),
    ]);

    const cust = new Map<string, { name: string; country: string }>();
    for (const c of custRes.customers ?? []) {
      cust.set(str(c.id), {
        name: str(c.name),
        country: str(c.country) || str(c.region),
      });
    }
    const campaignsById = new Map<string, Row>();
    for (const camp of cmpRes.campaigns ?? []) {
      campaignsById.set(str(camp.id), camp);
    }

    // 账号卡片：只展示连接状态，不展示任何凭据
    const accounts: MailAccountCard[] = (accRes.accounts ?? []).map((r, i) => {
      const status = str(r.status);
      const lastTest = str(r.last_test_at);
      const testOk = r.last_test_ok === 1 || r.last_test_ok === true;
      const summary =
        status === 'disabled'
          ? '账号已停用'
          : lastTest
            ? `连通性测试 ${formatLocalTs(lastTest)} · ${testOk ? '通过' : '未通过'}`
            : '尚未测试 SMTP 连通性';
      return {
        id: str(r.id),
        provider: str(r.display_name) || str(r.provider) || '邮箱账号',
        address: str(r.email_address),
        webmail: str(r.webmail_url),
        summary,
        color: ACCOUNT_COLORS[i % ACCOUNT_COLORS.length],
        healthy: status !== 'disabled' && testOk,
      };
    });

    // 外发明细（收件箱未启用，不展示 direction=in）
    const messages = msgRes.messages ?? [];
    const deliveries: DeliveryRow[] = messages
      .map((r) => {
        const custInfo = cust.get(str(r.customer_id));
        const campaign = str(r.campaign_id)
          ? campaignsById.get(str(r.campaign_id))
          : undefined;
        return {
          id: str(r.id),
          time: formatLocalTs(r.sent_at || r.created_at),
          accountId: str(r.account_id),
          customer: custInfo?.name || str(r.to_addr) || '—',
          address: str(r.to_addr),
          country: custInfo?.country || '',
          subject: str(r.subject) || '（无主题）',
          automation: str(campaign?.name) || '手动/未关联活动',
          status: statusOfMessage(r),
          note: str(r.snippet) || '（无内容摘要）',
        };
      })
      .sort((a, b) => (a.time < b.time ? 1 : -1));

    // 邮件活动卡片
    const repliedByCampaign = new Map<string, number>();
    for (const r of messages) {
      if (str(r.status) === 'replied' && str(r.campaign_id)) {
        repliedByCampaign.set(
          str(r.campaign_id),
          (repliedByCampaign.get(str(r.campaign_id)) ?? 0) + 1,
        );
      }
    }
    // 活动卡片：草稿也照实列出（此前被前端过滤掉，用户建完草稿会以为没建成）
    const campaigns: MailCampaignCard[] = (cmpRes.campaigns ?? []).map((r) => {
      const status = str(r.status);
      const total = num(r.total_recipients);
      const replied = repliedByCampaign.get(str(r.id)) ?? 0;
      const limits: string[] = [];
      if (num(r.per_minute_limit) > 0)
        limits.push(`${num(r.per_minute_limit)} 封/分钟`);
      if (num(r.daily_limit) > 0) limits.push(`日限 ${num(r.daily_limit)}`);
      const scheduled = formatLocalTs(r.scheduled_at);
      // 「下次运行」只在真的有计划时才给时间，其余如实说明原因，不用状态名充当时间
      const nextRun =
        scheduled ||
        (status === 'queued'
          ? '队列待发送'
          : status === 'pending_approval'
            ? '待审批'
            : '—');
      return {
        id: str(r.id),
        name: str(r.name),
        rule: str(r.subject) || '—',
        schedule: limits.length ? limits.join(' · ') : '未设置限速',
        sent: num(r.sent_count),
        opened: num(r.opened_count),
        replyRate:
          total > 0 ? `${Math.round((replied / total) * 1000) / 10}%` : '—',
        nextRun,
        active: status === 'queued',
        status,
        statusLabel: campaignStatusLabel(status),
        createdBy: str(r.created_by),
        // 【T24②】收件人三数（total_recipients 已由后端返回；pending/suppressed
        // 为列表端点的只读聚合列——口径与 worker 发送跳过逻辑一致）
        recipientTotal: total,
        // pending_count 由列表端点聚合列提供；老后端（未含该列）用
        // total - sent 兜底推导，避免「收件人 6 · 待发送 0」的假象
        pendingCount:
          r.pending_count !== undefined
            ? num(r.pending_count)
            : Math.max(0, total - num(r.sent_count)),
        // suppressed_count 缺失时置 null（卡片显示「—」而不是暗示确实 0 条）
        suppressedCount:
          r.suppressed_count !== undefined ? num(r.suppressed_count) : null,
      };
    });

    // 待处理事项：全部由真实数据推导，不伪造。
    // 顺序即优先级：账号发不出邮件排在第一位——它会让后面所有指标都停在 0，
    // 此前恰恰漏了这一项，于是「两个账号都连不上」时页面仍显示「暂无待处理事项」。
    const accountRows = accRes.accounts ?? [];
    const failedCount = deliveries.filter(
      (d) => d.status === '发送失败',
    ).length;
    const queuedCount = deliveries.filter((d) => d.status === '排队中').length;
    const pendingCampaigns = (cmpRes.campaigns ?? []).filter(
      (r) => str(r.status) === 'pending_approval',
    ).length;
    const disabledAccounts = accountRows.filter(
      (r) => str(r.status) === 'disabled',
    ).length;
    const enabledAccounts = accountRows.filter(
      (r) => str(r.status) !== 'disabled',
    );
    const brokenAccounts = enabledAccounts.filter(
      (r) =>
        Boolean(str(r.last_test_at)) &&
        !(r.last_test_ok === 1 || r.last_test_ok === true),
    ).length;
    const untestedAccounts = enabledAccounts.filter(
      (r) => !str(r.last_test_at),
    ).length;
    const alerts: MailAlertItem[] = [];
    if (accountRows.length === 0)
      alerts.push({
        label: '尚未绑定发件邮箱，无法创建邮件活动',
        filter: null,
        openManager: true,
      });
    else {
      if (brokenAccounts > 0)
        alerts.push({
          label: `${brokenAccounts} 个发件邮箱连通性测试未通过，邮件发不出去，请重新测试或更新授权码`,
          filter: null,
          openManager: true,
        });
      if (untestedAccounts > 0)
        alerts.push({
          label: `${untestedAccounts} 个发件邮箱尚未测试连通性，建议先测试确认能发信`,
          filter: null,
          openManager: true,
        });
      if (disabledAccounts > 0)
        alerts.push({
          label: `${disabledAccounts} 个邮箱账号已停用`,
          filter: null,
          openManager: true,
        });
    }
    if (pendingCampaigns > 0)
      alerts.push({
        label: `${pendingCampaigns} 个邮件活动待管理员审批`,
        filter: null,
      });
    if (failedCount > 0)
      alerts.push({
        label: `${failedCount} 封邮件发送失败，请检查账号连通性`,
        filter: '发送失败',
      });
    if (queuedCount > 0)
      alerts.push({
        label: `${queuedCount} 封邮件排队发送中`,
        filter: '排队中',
      });
    // 追踪地址已配置但自检不通过（自签证书／不可达）：打开数会一直是 0，
    // 这种情况页面此前完全看不出来，只会被误读成「客户都没看」。
    const trackVerify = trackRes.verify ?? null;
    MAIL_TRACK.verify = trackVerify;
    const trackingEnabled = Boolean(str(trackRes.base_url).trim());
    if (trackingEnabled && trackVerify && !trackVerify.ok)
      alerts.push({
        label: `打开追踪地址自检未通过：${trackVerify.message}`,
        filter: null,
      });

    // KPI：近 7 天窗口统计；打开数来自真实像素事件，点击未实现不伪造
    const since = Date.now() - 7 * 86_400_000;
    const inWindow = messages.filter(
      (r) => new Date(str(r.created_at)).getTime() >= since,
    );
    spliceKpis({
      windowDays: 7,
      planned: inWindow.length,
      sent: inWindow.filter(
        (r) => str(r.status) === 'sent' || str(r.status) === 'replied',
      ).length,
      opened: inWindow.filter((r) => str(r.first_opened_at)).length,
      replied: inWindow.filter((r) => str(r.status) === 'replied').length,
      failed: inWindow.filter((r) =>
        ['failed', 'bounced'].includes(str(r.status)),
      ).length,
      queued: inWindow.filter((r) => str(r.status) === 'queued').length,
      trackingEnabled,
    });

    splice(MAIL_ACCOUNTS, accounts);
    splice(MAIL_DELIVERIES, deliveries);
    splice(MAIL_CAMPAIGNS, campaigns);
    splice(MAIL_ALERTS, alerts);
    return { source: 'real' };
  } catch (err) {
    MAIL_TRACK.verify = null;
    const reason =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : '真实接口不可用';
    return { source: 'demo', reason };
  }
}

// ---------- 打开追踪配置与一对一发送（批二「触达闭环」） ----------

/** 打开追踪地址自检结论（服务端真实请求像素端点得到，缓存在后端） */
export interface TrackVerifyState {
  ok: boolean;
  /** ok | not_configured | invalid_url | cert_untrusted | unreachable | timeout | http_error … */
  reason: string;
  message: string;
  url?: string;
  checked_at?: string;
  http_status?: number;
  cert?: {
    subject: string;
    issuer: string;
    self_signed: boolean;
    valid_to: string;
  };
}

export interface TrackConfig {
  baseUrl: string;
  /** 上次自检结论；null = 从未检查过（或地址刚改过） */
  verify: TrackVerifyState | null;
}

/** 读取打开追踪配置与上次自检结论（管理员设置用） */
export async function fetchTrackConfig(): Promise<TrackConfig> {
  const res = await api.get<{
    base_url?: string;
    verify?: TrackVerifyState | null;
  }>('/api/business/mail/config/track-base-url');
  return { baseUrl: str(res.base_url), verify: res.verify ?? null };
}

/** 保存打开追踪基础地址（仅管理员；传空字符串关闭追踪） */
export async function saveTrackBaseUrl(baseUrl: string): Promise<void> {
  await api.put('/api/business/mail/config/track-base-url', {
    base_url: baseUrl.trim(),
  });
}

/**
 * 服务端实测追踪地址：可达性 + HTTPS 证书是否受信任，并把结论缓存到后端。
 * 不传 baseUrl 时检查已保存的地址。结论只读不写配置。
 * 服务端最多尝试两次（证书校验/跳过校验各 6s），故放宽前端超时。
 */
export async function verifyTrackBaseUrl(
  baseUrl?: string,
): Promise<TrackVerifyState> {
  return await api.post<TrackVerifyState>(
    '/api/business/mail/config/track-base-url/verify',
    { base_url: (baseUrl ?? '').trim() },
    30_000,
  );
}

/**
 * 标记收到客户回复。
 * 后端第一期不做 IMAP 收件，回复状态只能人工维护；调用后会写客户时间线。
 */
export async function markMailReplyReceived(messageId: string): Promise<void> {
  await api.post(`/api/business/mail/messages/${messageId}/reply-received`);
}

export interface OneToOneSendInput {
  customerId: string;
  contactId?: string;
  subject: string;
  body: string;
  accountId?: string;
}

/** 一对一沟通邮件：单封真实发送并自动归档到客户时间线 */
export async function sendOneToOneEmail(
  input: OneToOneSendInput,
): Promise<{ messageId: string; trackingEnabled: boolean }> {
  const res = await api.post<{
    ok?: boolean;
    message_id?: string;
    tracking_enabled?: boolean;
  }>('/api/business/mail/one-to-one', {
    customer_id: input.customerId,
    contact_id: input.contactId || undefined,
    subject: input.subject,
    body: input.body,
    account_id: input.accountId || undefined,
  });
  return {
    messageId: str(res.message_id),
    trackingEnabled: res.tracking_enabled === true,
  };
}
