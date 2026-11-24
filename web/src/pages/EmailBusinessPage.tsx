// 邮件业务看板 — 真实后端（/api/business/mail/*）优先；接口失败时显示故障态，
// 只有显式示例模式才展示示例数据。
// 发送动作走活动审批流（本页不模拟批量发送）；打开数据来自真实追踪像素
//（需管理员在「打开追踪」里配置外网可达地址），未配置时如实显示未启用。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useUiStyle } from '../hooks/useUiStyle';
import { exitDemoMode, useDataSource } from '../hooks/useDataSource';
import { useAuthStore } from '../stores/auth';
import { PageShell } from '../components/layout/PageShell';
import { QuotaConfigSection } from '../components/credits/QuotaCard';
import {
  DataErrorNotice,
  DemoModeNotice,
} from '../components/common/DataStateNotice';
import { NeoToolbar } from '../components/common/NeoToolbar';
import {
  AlertTriangle,
  Info,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Eye,
  Mail,
  MessageSquareReply,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { invokeDigitalEmployee } from '../utils/agent-bridge';
import { api } from '../api/client';
import {
  MAIL_ACCOUNTS,
  MAIL_ALERTS,
  MAIL_CAMPAIGNS,
  MAIL_DELIVERIES,
  MAIL_KPIS,
  MAIL_TRACK,
  fetchMailAccountDetails,
  fetchTrackConfig,
  formatLocalTs,
  loadMailBoardFromApi,
  markMailReplyReceived,
  saveTrackBaseUrl,
  verifyTrackBaseUrl,
  type DeliveryRow,
  type DeliveryStatus,
  type MailAccountCard,
  type MailAlertItem,
  type MailAccountDetail,
  type MailCampaignCard,
  type TrackVerifyState,
} from '../services/email-business';

// 故障态用的空集合（引用稳定）
const EMPTY_DELIVERIES: DeliveryRow[] = [];
const EMPTY_ACCOUNTS: MailAccountCard[] = [];
const EMPTY_ALERTS: MailAlertItem[] = [];
const EMPTY_CAMPAIGNS: MailCampaignCard[] = [];

/**
 * 原型 emailCampaignsPage 的活动状态标签：全部/待审批/已排期/发送中/已发送/草稿/已暂停。
 * 键用后端 mail_campaigns.status；canceled 不进任何桶（与订单「已取消」口径一致）。
 */
const CAMPAIGN_STATUS_FILTERS: ReadonlyArray<readonly [string, string]> = [
  ['all', '全部'],
  ['pending_approval', '待审批'],
  ['approved', '已排期'],
  ['queued', '发送中'],
  ['completed', '已发送'],
  ['draft', '草稿'],
  ['paused', '已暂停'],
];

const STATUS_STYLE: Record<DeliveryStatus, string> = {
  已发送: 'bg-sky-50 text-sky-700 ring-sky-200',
  已打开: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  已点击: 'bg-violet-50 text-violet-700 ring-violet-200',
  已回复: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  发送失败: 'bg-red-50 text-red-700 ring-red-200',
  已跳过: 'bg-slate-100 text-slate-600 ring-slate-200',
  排队中: 'bg-amber-50 text-amber-700 ring-amber-200',
};

/** 活动状态徽标配色，键与后端 mail_campaigns.status 一一对应 */
const CAMPAIGN_STATUS_STYLE: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  pending_approval: 'bg-amber-50 text-amber-700',
  approved: 'bg-sky-50 text-sky-700',
  queued: 'bg-emerald-50 text-emerald-700',
  paused: 'bg-slate-100 text-slate-600',
  completed: 'bg-sky-50 text-sky-700',
  canceled: 'bg-slate-100 text-slate-500',
};

/** 群发退订入口：与后端 /campaigns/:id/submit 的合规校验保持一致 */
const UNSUBSCRIBE_RE = /unsubscribe|退订|取消订阅/i;
const UNSUBSCRIBE_BLOCK =
  '\n\nIf you no longer wish to receive these emails, please reply with "unsubscribe" and we will remove you from our mailing list.\n如不希望继续收到邮件，请直接回复“退订”。';

type CampaignAction = 'submit' | 'approve' | 'pause' | 'resume' | 'cancel';

const CAMPAIGN_ACTION_LABEL: Record<CampaignAction, string> = {
  submit: '提交审批',
  approve: '通过并排队',
  pause: '暂停发送',
  resume: '恢复发送',
  cancel: '取消活动',
};

/** 常用邮箱服务商 SMTP 预设（端口 465 = SSL 直连；587 = STARTTLS） */
const SMTP_PRESETS: Record<
  string,
  { host: string; port: number; secure: boolean; webmail?: string }
> = {
  'QQ 邮箱': {
    host: 'smtp.qq.com',
    port: 465,
    secure: true,
    webmail: 'https://mail.qq.com',
  },
  '163 邮箱': {
    host: 'smtp.163.com',
    port: 465,
    secure: true,
    webmail: 'https://mail.163.com',
  },
  '126 邮箱': {
    host: 'smtp.126.com',
    port: 465,
    secure: true,
    webmail: 'https://mail.126.com',
  },
  腾讯企业邮: {
    host: 'smtp.exmail.qq.com',
    port: 465,
    secure: true,
    webmail: 'https://work.weixin.qq.com/mail',
  },
  阿里企业邮: {
    host: 'smtp.qiye.aliyun.com',
    port: 465,
    secure: true,
    webmail: 'https://mail.aliyun.com',
  },
  Gmail: {
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    webmail: 'https://mail.google.com',
  },
  Outlook: {
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
    webmail: 'https://outlook.office.com',
  },
  自定义: { host: '', port: 465, secure: true },
};

function errMsg(err: unknown, fallback: string) {
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/** 后端业务错误码（如 no_recipients），用于区分可重试失败与需重建的失败 */
function errCode(err: unknown): string {
  if (err && typeof err === 'object' && 'body' in err) {
    const code = (err as { body?: { code?: unknown } }).body?.code;
    if (typeof code === 'string') return code;
  }
  return '';
}

/** ISO 时间戳按本地时区展示；解析不出来就原样截断，不显示 NaN */
function formatTs(iso?: string): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return iso.slice(0, 16).replace('T', ' ');
  return t.toLocaleString('zh-CN', { hour12: false });
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium text-[#6d6254]">{label}</p>
      {children}
    </div>
  );
}

export function EmailBusinessPage() {
  const { uiStyle } = useUiStyle();
  /**
   * 原型里 `/email/campaigns/new`、`/email/inbox` 是独立整页。我们统一落在
   * `/email-business` 上，用 query 区分意图（App 里 Navigate 过来）：
   *   `?new=campaign` → 自动打开「新建开发信活动」对话框
   *   `?inbox=1`      → 滚到「客户回复」区并说明口径
   * 用 query 而不是独立 pathname，是为了不丢板块导航与「邮件营销」标签的高亮。
   * `/email/inbox` 的口径不同：原型是 IMAP 拉收件箱，我们一期不接 IMAP，
   * 只汇总外发记录里人工标记「已回复」的邮件（见下方 id=mail-inbox 的注释），
   * 所以进这页要给一条说明，不然会被当成收件箱做好了。
   */
  const [searchParams] = useSearchParams();
  const isInboxPath = searchParams.get('inbox') === '1';
  const isNewCampaignPath = searchParams.get('new') === 'campaign';
  const [section, setSection] = useState(() =>
    isInboxPath ? 'mail-inbox' : isNewCampaignPath ? 'mail-campaigns' : 'mail-overview',
  );
  /** 原型 emailCampaignsPage 的活动状态标签（默认全部） */
  const [campaignFilter, setCampaignFilter] = useState('all');
  const navigate = useNavigate();
  const meId = useAuthStore((s) => s.user?.id ?? '');
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [account, setAccount] = useState('all');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'全部' | DeliveryStatus>('全部');
  const [detail, setDetail] = useState<DeliveryRow | null>(null);
  const [instructionOpen, setInstructionOpen] = useState(false);
  const [instruction, setInstruction] = useState(
    '每天上午 9 点从 CRM 公海选择 20 个新进入的 A/B 级俄罗斯客户，发送英文或俄文产品介绍邮件；客户回复后停止后续邮件，每天下午 6 点汇报发送结果。',
  );
  const [submitting, setSubmitting] = useState(false);

  // 数据诚信（A 包）：接口失败不再静默回退示例数据；只有显式示例模式才展示示例。
  const [dataVersion, setDataVersion] = useState(0);
  const fetchMailBoard = useCallback(async () => {
    const result = await loadMailBoardFromApi();
    return { source: result.source, reason: result.reason, data: null as null };
  }, []);
  const {
    state: dataState,
    error: dataError,
    hasData,
    demoRequested,
    refreshing,
    refresh,
  } = useDataSource(fetchMailBoard);
  const real = dataState === 'real';
  useEffect(() => {
    setDataVersion((v) => v + 1);
  }, [dataState]);

  /**
   * CRM 阶段清单（来自 Odoo `crm.stage`）。
   * 群发时用来「排除某些阶段」——存 id 不存名称，阶段改名后规则不失效。
   */
  const [crmStageOptions, setCrmStageOptions] = useState<
    Array<{ id: number; label: string; is_won: boolean }>
  >([]);
  useEffect(() => {
    api
      .get<{ stages?: Array<{ id: number; name: string; label: string; is_won: boolean }> }>(
        '/api/business/crm/customers',
      )
      .then((d) =>
        setCrmStageOptions(
          (d.stages || []).map((s) => ({
            id: s.id,
            label: s.label || s.name,
            is_won: s.is_won,
          })),
        ),
      )
      .catch(() => setCrmStageOptions([]));
  }, []);

  // ── 邮箱账户管理（SMTP 发件账号增删改查 + 连通性测试）──
  const [managerOpen, setManagerOpen] = useState(false);
  const [details, setDetails] = useState<MailAccountDetail[]>([]);
  const [testingId, setTestingId] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MailAccountDetail | null>(null);
  const [deleting, setDeleting] = useState<MailAccountDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [preset, setPreset] = useState('QQ 邮箱');
  const [trackOpen, setTrackOpen] = useState(false);
  const [trackUrl, setTrackUrl] = useState('');
  const [trackSaving, setTrackSaving] = useState(false);
  const [trackVerify, setTrackVerify] = useState<TrackVerifyState | null>(null);
  const [trackVerifying, setTrackVerifying] = useState(false);
  const [markingReply, setMarkingReply] = useState(false);
  const [campOpen, setCampOpen] = useState(false);
  /**
   * 原型 `/email/campaigns/new` 是独立的新建活动整页，我们的表单是同页对话框，
   * 所以从这条 URL 进来直接把对话框打开（只在挂载时一次：用户关掉不要再弹）。
   * `/email/inbox` 再把「客户回复」区滚到视口，否则进来看到的是总览。
   */
  useEffect(() => {
    if (isNewCampaignPath) setCampOpen(true);
    if (isInboxPath) {
      const el = document.getElementById('mail-inbox');
      el?.scrollIntoView({ block: 'start' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [campSaving, setCampSaving] = useState(false);
  const [campaignActionId, setCampaignActionId] = useState('');
  const [campaignToCancel, setCampaignToCancel] =
    useState<MailCampaignCard | null>(null);
  const [campForm, setCampForm] = useState({
    name: '',
    subject: '',
    body: '',
    account_id: '',
    industry: '',
    region: '',
    limit: '100',
    scheduled_at: '',
    auto_claim: true,
    /**
     * 收件源（2026-11-05 与 Odoo 对齐）：
     *   source = private → 我的私海（Odoo 有负责人且是我）
     *          = public  → 公海（Odoo 无负责人）
     * excludeStages 存阶段 **id**（不是中文名）—— 阶段改名后规则依然有效。
     */
    source: 'public' as 'private' | 'public',
    excludeStages: [] as number[],
  });
  const [form, setForm] = useState({
    display_name: '',
    email_address: '',
    username: '',
    password: '',
    smtp_host: 'smtp.qq.com',
    smtp_port: '465',
    smtp_secure: true,
    webmail_url: '',
  });

  const loadDetails = async () => {
    try {
      setDetails(await fetchMailAccountDetails());
    } catch (err) {
      toast.error(errMsg(err, '加载邮箱账户失败'));
    }
  };

  const refreshBoard = async () => {
    await refresh();
    setDataVersion((v) => v + 1);
  };

  const openManager = () => {
    setManagerOpen(true);
    void loadDetails();
  };

  const openCreate = () => {
    const p = SMTP_PRESETS[preset] ?? SMTP_PRESETS['QQ 邮箱'];
    setEditing(null);
    setForm({
      display_name: '',
      email_address: '',
      username: '',
      password: '',
      smtp_host: p.host,
      smtp_port: String(p.port),
      smtp_secure: p.secure,
      webmail_url: p.webmail ?? '',
    });
    setFormOpen(true);
  };

  const openEdit = (row: MailAccountDetail) => {
    setEditing(row);
    setForm({
      display_name: row.display_name,
      email_address: row.email_address,
      username: '',
      password: '',
      smtp_host: row.smtp_host,
      smtp_port: String(row.smtp_port),
      smtp_secure: row.smtp_secure,
      webmail_url: row.webmail_url,
    });
    setFormOpen(true);
  };

  const applyPreset = (name: string) => {
    setPreset(name);
    const p = SMTP_PRESETS[name];
    if (!p || editing) return;
    setForm((f) => ({
      ...f,
      smtp_host: p.host,
      smtp_port: String(p.port),
      smtp_secure: p.secure,
      webmail_url: p.webmail ?? '',
    }));
  };

  const saveAccount = async () => {
    if (!form.email_address.trim()) {
      toast.error('请填写邮箱地址');
      return;
    }
    if (!form.smtp_host.trim()) {
      toast.error('请填写 SMTP 服务器地址');
      return;
    }
    if (!editing && !form.password) {
      toast.error(
        '请填写授权码（在邮箱后台开启 SMTP 服务后生成，不是登录密码）',
      );
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await api.patch(`/api/business/mail/accounts/${editing.id}`, {
          display_name: form.display_name,
          smtp_host: form.smtp_host.trim(),
          smtp_port: Number(form.smtp_port) || 465,
          smtp_secure: form.smtp_secure,
          webmail_url: form.webmail_url.trim() || null,
          ...(form.password ? { password: form.password } : {}),
        });
        toast.success('邮箱账户已更新');
      } else {
        await api.post('/api/business/mail/accounts', {
          email_address: form.email_address.trim(),
          display_name:
            form.display_name.trim() || form.email_address.split('@')[0],
          provider: 'smtp',
          smtp_host: form.smtp_host.trim(),
          smtp_port: Number(form.smtp_port) || 465,
          smtp_secure: form.smtp_secure,
          username: form.username.trim() || form.email_address.trim(),
          password: form.password,
          webmail_url: form.webmail_url.trim() || undefined,
        });
        toast.success('邮箱账户已添加，建议先「测试连接」验证授权码');
      }
      setFormOpen(false);
      await Promise.all([loadDetails(), refreshBoard()]);
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const testAccount = async (row: MailAccountDetail) => {
    setTestingId(row.id);
    try {
      await api.post(`/api/business/mail/accounts/${row.id}/test`);
      toast.success(`「${row.email_address}」连接测试通过，授权码可用`);
    } catch (err) {
      toast.error(errMsg(err, '连接测试失败'));
    } finally {
      setTestingId('');
      await Promise.all([loadDetails(), refreshBoard()]);
    }
  };

  const removeAccount = async () => {
    if (!deleting) return;
    try {
      await api.delete(`/api/business/mail/accounts/${deleting.id}`);
      toast.success('邮箱账户已删除');
      setDeleting(null);
      await Promise.all([loadDetails(), refreshBoard()]);
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  // ── 打开追踪设置（批二触达闭环：配置外网可达地址后邮件带追踪像素）──
  const openTrackConfig = async () => {
    setTrackOpen(true);
    setTrackVerify(null);
    try {
      const cfg = await fetchTrackConfig();
      setTrackUrl(cfg.baseUrl);
      setTrackVerify(cfg.verify);
    } catch {
      setTrackUrl('');
    }
  };

  /** 自检：由服务端真实请求一次像素端点，区分不可达 / 证书不受信任 / 正常 */
  const runTrackCheck = async () => {
    setTrackVerifying(true);
    try {
      setTrackVerify(await verifyTrackBaseUrl(trackUrl));
    } catch (err) {
      toast.error(errMsg(err, '自检失败'));
    } finally {
      setTrackVerifying(false);
    }
  };

  const saveTrackConfig = async () => {
    setTrackSaving(true);
    try {
      await saveTrackBaseUrl(trackUrl);
      const state = await verifyTrackBaseUrl(trackUrl);
      setTrackVerify(state);
      toast.success(
        trackUrl.trim()
          ? '打开追踪已保存：新发出的邮件将带打开追踪像素'
          : '已清空：邮件不再带追踪像素',
      );
      await refreshBoard();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setTrackSaving(false);
    }
  };

  /** 人工标记收到回复（第一期不做 IMAP，回复状态只能人工维护） */
  const markReply = async (row: DeliveryRow) => {
    setMarkingReply(true);
    try {
      await markMailReplyReceived(row.id);
      toast.success('已标记为收到回复，并写入客户时间线');
      setDetail(null);
      await refreshBoard();
    } catch (err) {
      toast.error(errMsg(err, '标记失败'));
    } finally {
      setMarkingReply(false);
    }
  };

  // ── 新建开发信活动（公海收件源 + 可选定时发送）──
  const submitCampaign = async () => {
    if (!campForm.name.trim() || !campForm.subject.trim()) {
      toast.error('请填写活动名称与邮件主题');
      return;
    }
    if (!campForm.body.trim()) {
      toast.error('请填写邮件正文');
      return;
    }
    if (!UNSUBSCRIBE_RE.test(campForm.body)) {
      toast.error(
        '群发正文必须包含退订入口（合规要求），可点击正文下方的「插入退订段落」',
      );
      return;
    }
    if (!campForm.account_id) {
      toast.error('请选择发件邮箱账户');
      return;
    }
    let scheduledAt = '';
    if (campForm.scheduled_at) {
      const ts = new Date(campForm.scheduled_at).getTime();
      if (!Number.isFinite(ts)) {
        toast.error('定时发送时间无效');
        return;
      }
      scheduledAt = new Date(ts).toISOString();
    }
    setCampSaving(true);
    try {
      const created = await api.post<{
        campaign?: { id?: string; total_recipients?: number };
      }>('/api/business/mail/campaigns', {
        name: campForm.name.trim(),
        subject: campForm.subject.trim(),
        body: campForm.body,
        account_id: campForm.account_id,
        from_pool: {
          industry: campForm.industry.trim() || undefined,
          region: campForm.region.trim() || undefined,
          limit: Number(campForm.limit) || 100,
          // 归属范围：私海（我的）/ 公海
          pool: campForm.source,
          // 阶段排除：传 stage_id，改名不影响规则
          exclude_stages: campForm.excludeStages,
        },
        auto_claim: campForm.auto_claim,
        ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      });
      const id = created.campaign?.id;
      // pool_matched 是筛选到的候选客户数，不等于实际收件人数；这里必须用
      // 后端落库的 total_recipients，避免把「候选 10 位、实际 0 位」说成 10 位。
      const recipientCount = Number(created.campaign?.total_recipients ?? 0);
      let submitted = false;
      let submitError = '';
      let submitCode = '';
      let remaining = recipientCount;
      let suppressed = 0;
      if (id && recipientCount > 0) {
        try {
          const res = await api.post<{
            remaining?: number;
            suppressed?: number;
          }>(`/api/business/mail/campaigns/${id}/submit`);
          submitted = true;
          if (typeof res?.remaining === 'number') remaining = res.remaining;
          if (typeof res?.suppressed === 'number') suppressed = res.suppressed;
        } catch (err) {
          // 创建成功但提交失败时必须如实告知：活动只会停在草稿，不会发送。
          submitError = errMsg(err, '提交审批失败');
          submitCode = errCode(err);
        }
      }
      if (!id) {
        toast.error(
          '创建活动后未返回活动 ID，无法确认是否保存成功，请刷新活动列表核对',
          { duration: 10000 },
        );
      } else if (recipientCount === 0) {
        toast.error(
          '活动已保存为草稿，但没有可用收件人（主联系人邮箱缺失/无效），因此未提交审批。请取消该活动后调整客户名单重建。',
          { duration: 10000 },
        );
      } else if (submitted) {
        toast.success(
          `活动已创建：${remaining} 位待发送${suppressed ? `（${suppressed} 位在抑制名单，已跳过）` : ''}，已提交审批：需其他管理员账号审批后入队${scheduledAt ? '，并按定时时间发送' : ''}`,
          { duration: 8000 },
        );
      } else if (submitCode === 'no_recipients') {
        toast.error(
          `活动已保存为草稿，但${submitError}。请取消该活动后调整客户名单重建。`,
          { duration: 10000 },
        );
      } else {
        toast.error(
          `活动已保存为草稿，但提交审批失败：${submitError}。请在「营销活动」中重新提交。`,
          { duration: 10000 },
        );
      }
      setCampOpen(false);
      setCampForm({
        name: '',
        subject: '',
        body: '',
        account_id: '',
        industry: '',
        region: '',
        limit: '100',
        scheduled_at: '',
        auto_claim: true,
        source: 'public',
        excludeStages: [],
      });
      await refreshBoard();
    } catch (err) {
      toast.error(errMsg(err, '创建活动失败'));
    } finally {
      setCampSaving(false);
    }
  };

  const insertUnsubscribe = () => {
    if (UNSUBSCRIBE_RE.test(campForm.body)) {
      toast.info('正文已包含退订说明');
      return;
    }
    const body = campForm.body.trimEnd();
    setCampForm((form) => ({
      ...form,
      body: `${body ? `${body}\n\n` : ''}${UNSUBSCRIBE_BLOCK.trim()}`,
    }));
  };

  /** 活动生命周期动作：全部走真实接口，失败时直接显示后端原因 */
  const runCampaignAction = async (
    campaign: MailCampaignCard,
    action: CampaignAction,
  ) => {
    if (campaignActionId) return;
    setCampaignActionId(campaign.id);
    try {
      const res = await api.post<{
        suppressed?: number;
        remaining?: number;
        queued_recipients?: number;
      }>(`/api/business/mail/campaigns/${campaign.id}/${action}`);
      let detail = '';
      if (action === 'submit' && typeof res?.remaining === 'number') {
        detail = `（${res.remaining} 位待发送${
          res.suppressed ? `，${res.suppressed} 位已抑制` : ''
        }）`;
      }
      if (action === 'approve' && typeof res?.queued_recipients === 'number') {
        detail = `（${res.queued_recipients} 位收件人入队）`;
      }
      toast.success(
        `「${campaign.name}」${CAMPAIGN_ACTION_LABEL[action]}成功${detail}`,
      );
      await refreshBoard();
    } catch (err) {
      toast.error(
        errMsg(err, `「${campaign.name}」${CAMPAIGN_ACTION_LABEL[action]}失败`),
      );
    } finally {
      setCampaignActionId('');
    }
  };

  /** 故障态不渲染任何示例行/示例邮箱（数据诚信底线） */
  const accounts = hasData ? MAIL_ACCOUNTS : EMPTY_ACCOUNTS;
  const alerts = hasData ? MAIL_ALERTS : EMPTY_ALERTS;
  const deliveries = hasData ? MAIL_DELIVERIES : EMPTY_DELIVERIES;
  const campaigns = hasData ? MAIL_CAMPAIGNS : EMPTY_CAMPAIGNS;
  // 【T17-B1】待审批角标：营销活动 Tab 上显示（org_owner 视角）
  const pendingApprovalCount = campaigns.filter((c) => c.status === 'pending_approval').length;

  const rows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return deliveries.filter(
      (row) =>
        (account === 'all' || row.accountId === account) &&
        (status === '全部' || row.status === status) &&
        (!keyword ||
          [row.customer, row.address, row.country, row.subject, row.automation]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [account, query, status, dataVersion, deliveries]);

  /** 客户回复区：一期不做 IMAP，只汇总外发记录中已人工标记「已回复」的邮件 */
  const repliedRows = useMemo(
    () =>
      deliveries.filter(
        (row) =>
          row.status === '已回复' &&
          (account === 'all' || row.accountId === account),
      ),
    [account, dataVersion, deliveries],
  );

  const kpiCards = useMemo(() => {
    // 数据诚信（A 包）：五个 KPI 一律用 hasData（real | empty | demo）门控，
    // 故障态显示「—」而不是模块常量残留或写死的 18 / 4——
    // 0 与任何具体数字都会被误读成「真实统计」。
    const dash = '—';
    /** 追踪地址已配置但自检不通过：打开数必然为 0，标签里如实点明。故障态不判断（没拿到配置） */
    const trackBroken =
      hasData &&
      real &&
      MAIL_KPIS.trackingEnabled &&
      MAIL_TRACK.verify != null &&
      !MAIL_TRACK.verify.ok;
    // 故障态值是「—」，标题给中性词，避免出现「近 1 天外发 —」这种别扭组合
    const windowLabel = hasData
      ? `近 ${MAIL_KPIS.windowDays} 天外发`
      : '发送概览';
    return [
      {
        label: windowLabel,
        value: hasData ? MAIL_KPIS.planned : dash,
        icon: Clock3,
        tone: 'text-[#8a5b29]',
      },
      {
        label: '成功发送',
        value: hasData ? MAIL_KPIS.sent : dash,
        icon: Send,
        tone: 'text-sky-600',
      },
      {
        // 「链接点击」整格已删除：全系统没有点击追踪实现（后端硬编码
        // clicks='not_enabled'），那一格永远不可能有真数字，只是占位。
        label: trackBroken
          ? '客户打开（追踪地址异常）'
          : real && !MAIL_KPIS.trackingEnabled
            ? '客户打开（未配置追踪）'
            : '客户打开',
        value: !hasData
          ? dash
          : real
            ? MAIL_KPIS.trackingEnabled
              ? MAIL_KPIS.opened
              : '未启用'
            : MAIL_KPIS.opened,
        icon: Eye,
        tone: 'text-indigo-600',
      },
      {
        label: '客户回复',
        value: hasData ? MAIL_KPIS.replied : dash,
        icon: MessageSquareReply,
        tone: 'text-emerald-600',
      },
      {
        label: real ? '发送失败' : '失败／跳过',
        value: hasData ? MAIL_KPIS.failed : dash,
        icon: AlertTriangle,
        tone: 'text-red-600',
      },
    ];
  }, [real, hasData, dataVersion]);

  const startExpert = async () => {
    if (!instruction.trim()) {
      toast.error('请先描述希望创建的邮件业务');
      return;
    }
    setSubmitting(true);
    const ok = await invokeDigitalEmployee(
      'sales-script',
      `【创建邮件业务草稿】\n${instruction.trim()}\n\n请先整理目标客户、邮箱账号、发送周期、每日上限、语言、去重、退订和回复后停止规则，输出一张等待我确认的结构化方案。当前只生成方案，不要实际发送邮件。`,
      {
        title: '邮件业务草稿',
        subtitle: '国际商务沟通顾问 · 仅生成方案不发送',
      },
    );
    setSubmitting(false);
    if (!ok) {
      toast.error('未找到可用工作台');
      return;
    }
    setInstructionOpen(false);
    toast.success('已交给国际商务沟通顾问生成方案');
    navigate('/chat');
  };

  return (
    <div data-neo-page="EmailBusinessPage" data-neo-phase2={uiStyle === 'neo' ? 'mail' : undefined} className="min-h-full bg-[#f7f4ee] text-[#2d2923]">
      <PageShell
        title="邮件营销"
        subtitle="查看自动邮件业务、发送结果、客户回复与异常"
        badge={
          real ? (
            <Badge className="border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-50">
              已接入真实邮箱数据
            </Badge>
          ) : dataState === 'demo' ? (
            // 示例态顶部已有通栏提示条，这里只做次要标记（不能标成「数据不可用」）
            <Badge
              className="border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-50"
              title="显式示例模式（?demo=1 或 localStorage demo-mode=1）"
            >
              示例数据
            </Badge>
          ) : (
            <Badge
              className="border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-50"
              title={dataError || undefined}
            >
              数据不可用
            </Badge>
          )
        }
        actions={
          <>
            {/* 4 个操作按钮；768 下靠 actions 容器的 flex-wrap 换行（A 包已验证）。
                红点条件三变量原样保留：追踪已配置但自检不过时提示。 */}
            <Button
              size="sm"
              variant="outline"
              className="h-9 border-[#d9ccba] bg-white text-xs"
              onClick={() => openTrackConfig()}
            >
              <Eye className="mr-1.5 size-3.5" />
              打开追踪
              {real &&
              MAIL_KPIS.trackingEnabled &&
              MAIL_TRACK.verify &&
              !MAIL_TRACK.verify.ok ? (
                <span
                  className="ml-1.5 size-1.5 rounded-full bg-red-500"
                  title={MAIL_TRACK.verify.message}
                />
              ) : null}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 border-[#d9ccba] bg-white text-xs"
              onClick={() => setCampOpen(true)}
            >
              <Plus className="mr-1.5 size-3.5" />
              新建开发信活动
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 border-[#d9ccba] bg-white text-xs"
              onClick={() => openManager()}
            >
              <Settings2 className="mr-1.5 size-3.5" />
              管理邮箱
            </Button>
            <Button
              size="sm"
              className="h-9 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              onClick={() => setInstructionOpen(true)}
            >
              <Sparkles className="mr-1.5 size-3.5" />
              告诉专家创建邮件业务
            </Button>
          </>
        }
      />

      {uiStyle === 'neo' && <div className="nb-mail-navigation"><NeoToolbar label="邮件业务区域" value={section} onChange={setSection} items={[
        { key: 'mail-overview', label: '总览', icon: Mail },
        { key: 'mail-campaigns', label: '营销活动', icon: Play, count: pendingApprovalCount },
        { key: 'mail-inbox', label: '客户回复', icon: MessageSquareReply },
        { key: 'mail-settings', label: '发送设置', icon: Settings2 },
        { key: 'mail-guide', label: '使用指南', icon: AlertTriangle },
      ]} /><label className="nb-mail-account-filter">统计范围<select value={account} disabled={!hasData} onChange={(e)=>setAccount(e.target.value)} aria-label="邮件统计账户"><option value="all">{hasData ? '全部邮箱' : '数据不可用'}</option>{accounts.map((item)=><option key={item.id} value={item.id}>{item.address}</option>)}</select></label></div>}
      {dataState === 'demo' && (
        <DemoModeNotice
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}
      {dataState === 'real' && demoRequested && (
        <DemoModeNotice
          message="示例模式已开启，但后端实时数据可用，已优先展示真实数据"
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}

      {/* 正文：与 PageShell page-body 同构的 padding 壳。
          【2026-11-23】不再套 max-w-7xl，全站宽度统一为 ERP 板块口径。 */}
      <div className="px-4 pt-6 lg:px-6">
      <main className="space-y-4">
        {/* 原型 `/email/inbox` 是 IMAP 收件箱；我们一期不拉 IMAP，这里是
            「外发记录里人工标记已回复的邮件」，口径不同，必须说明。 */}
        {isInboxPath && (
          <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-[12px] leading-relaxed text-amber-900">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            <span>
              原型这里是<b>收件箱</b>（IMAP 拉取客户来信、按会话聚合）。
              当前系统一期<b>不接 IMAP</b>，所以这一区展示的是外发记录里
              <b>人工标记为「已回复」</b>的邮件 —— 能看「哪些客户回了」，
              但看不到回信正文。要补成真收件箱需接 IMAP/Graph 并做会话聚合，属单独一件事。
            </span>
          </div>
        )}
        {dataState === 'error' && (
          <DataErrorNotice
            reason={dataError}
            busy={refreshing}
            onRetry={() => void refresh()}
          />
        )}
        <section id="mail-settings" hidden={uiStyle === 'neo' && section !== 'mail-settings'} className="grid gap-3 md:grid-cols-[1.2fr_.8fr]">
          {/* 【T19①】GLM 配额凭据（admin；发送设置 Tab 内） */}
          <QuotaConfigSection />
          <div className="rounded-2xl border border-[#e4dacc] bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold">已绑定邮箱</h2>
                <p className="mt-1 text-[11px] text-[#8f8373]">
                  账号卡片仅负责查看连接状态和跳转官方 Webmail
                </p>
              </div>
              <select
                hidden={uiStyle === 'neo'}
                value={account}
                disabled={!hasData}
                onChange={(event) => setAccount(event.target.value)}
                className="h-9 rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-3 text-xs outline-none disabled:cursor-not-allowed disabled:opacity-60"
                aria-label="选择邮箱统计范围"
              >
                <option value="all">
                  {hasData ? '全部账户' : '数据不可用'}
                </option>
                {accounts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.address}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {accounts.map((item) => (
                <article
                  key={item.id}
                  className={`rounded-xl border p-3.5 ${
                    account === item.id
                      ? 'border-[#b98950] bg-[#fffaf2]'
                      : 'border-[#e8e0d5] bg-[#fcfbf8]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`grid size-10 place-items-center rounded-xl ${item.color}`}
                    >
                      <Mail className="size-4.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {/* 原先这里的「默认」徽标只是 index===0 的排位判断，
                            系统里并不存在「默认发件账号」这个概念，故整块去掉 */}
                        <strong className="truncate text-xs">
                          {item.provider}
                        </strong>
                      </div>
                      <p className="mt-1 truncate text-[11px] text-[#665d51]">
                        {item.address}
                      </p>
                    </div>
                    <span
                      className={`size-2 shrink-0 rounded-full ${
                        item.healthy ? 'bg-emerald-500' : 'bg-red-500'
                      }`}
                      title={item.summary}
                    />
                  </div>
                  <p
                    className={`mt-3 text-[10px] ${
                      item.healthy ? 'text-[#978a7a]' : 'font-semibold text-red-600'
                    }`}
                  >
                    {item.summary}
                  </p>
                  {/* 红点原先只是装饰：看到了也没有地方去修。给一条直达「测试连接」的路 */}
                  {!item.healthy ? (
                    <button
                      type="button"
                      onClick={() => openManager()}
                      className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-red-200 bg-red-50 py-1.5 text-[11px] font-semibold text-red-700 hover:border-red-300"
                    >
                      <ShieldCheck className="size-3" />
                      去「管理邮箱」重新测试连接
                    </button>
                  ) : null}
                  {item.webmail ? (
                    <a
                      href={item.webmail}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[#ded3c3] bg-white text-[11px] font-semibold text-[#6d5941] hover:border-[#b98950]"
                    >
                      打开原邮箱 <ExternalLink className="size-3" />
                    </a>
                  ) : (
                    <div className="mt-3 flex h-8 items-center justify-center rounded-lg border border-[#efe9de] bg-[#f7f4ee] text-[11px] text-[#a99b89]">
                      未配置 Webmail 地址
                    </div>
                  )}
                </article>
              ))}
              {accounts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#ded3c3] p-6 text-center text-[11px] text-[#a99b89] sm:col-span-2">
                  {dataState === 'error'
                    ? '邮箱数据不可用，请点击上方「重试」重新加载'
                    : dataState === 'loading'
                      ? '邮箱加载中…'
                      : '还没有绑定邮箱，点右上角「管理邮箱」添加发件账号（SMTP 授权码）'}
                </div>
              ) : null}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#303f49] to-[#4b565c] p-5 text-white shadow-[0_12px_30px_rgba(45,55,61,.15)]">
            <div className="flex items-start gap-4">
              <img
                src="/experts/expert_biz_communication.jpg"
                alt="国际商务沟通顾问"
                className="size-16 rounded-2xl object-cover object-top ring-2 ring-white/20"
              />
              <div>
                <Badge className="border-0 bg-[#cba36b] text-[#241d14] hover:bg-[#cba36b]">
                  执行专家
                </Badge>
                <h2 className="mt-2 text-lg font-bold">国际商务沟通顾问</h2>
                <p className="mt-1 text-xs text-white/65">
                  多语种邮件 · 个性化开发 · 回复识别 · 每日汇报
                </p>
              </div>
            </div>
            <p className="mt-4 text-xs leading-6 text-white/75">
              用一句话描述目标，专家会先生成客户范围、邮件内容、频率、上限和停止规则，等待你确认后再进入自动化流程。
            </p>
            <Button
              className="mt-4 w-full bg-[#cba36b] text-[#251d14] hover:bg-[#d9b57f]"
              onClick={() => setInstructionOpen(true)}
            >
              <Sparkles className="mr-2 size-4" />
              创建邮件业务方案
            </Button>
          </div>
        </section>

        <section data-mail-metrics hidden={uiStyle === 'neo' && section !== 'mail-overview'} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
          {kpiCards.map((metric) => (
            <div
              key={metric.label}
              className="rounded-xl border border-[#e4dacc] bg-white p-3.5"
            >
              <div className="flex items-center justify-between text-[10px] text-[#8f8373]">
                {metric.label}
                <metric.icon className={`size-3.5 ${metric.tone}`} />
              </div>
              <strong className="mt-2 block text-2xl leading-none">
                {hasData ? metric.value : '—'}
              </strong>
            </div>
          ))}
        </section>

        {/* 原型 emailCampaignsPage：活动 8 列表格是主位；下方原「外发记录 + 活动卡片」整块保留，能力不裁 */}
        <section data-mail-campaign-table hidden={uiStyle === 'neo' && section !== 'mail-campaigns'} className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white">
          <div className="flex flex-col gap-3 border-b border-[#ece4d8] p-4 sm:flex-row sm:items-center">
            <div className="mr-auto">
              <h2 className="text-sm font-bold">邮件活动</h2>
              <p className="mt-1 text-[10px] text-[#8f8373]">
                原型 emailCampaignsPage：按状态跟踪活动；打开率来自真实追踪像素，未配置追踪时如实显示 —
              </p>
            </div>
            <div className="inline-flex flex-wrap overflow-hidden rounded-lg border border-[#ded3c3]">
              {CAMPAIGN_STATUS_FILTERS.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={campaignFilter === key}
                  onClick={() => setCampaignFilter(key)}
                  className={`px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    campaignFilter === key
                      ? 'bg-[#93622d] text-white'
                      : 'bg-white text-[#8f8373] hover:text-[#3d352a]'
                  }`}
                >
                  {label}
                  <span className="ml-1 opacity-60">
                    {key === 'all' ? campaigns.length : campaigns.filter((c) => c.status === key).length}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[940px] text-left text-xs">
              <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                <tr>
                  <th className="px-4 py-3 font-medium">活动</th>
                  <th className="px-3 py-3 font-medium">分组 / 收件人</th>
                  <th className="px-3 py-3 font-medium">状态</th>
                  <th className="px-3 py-3 font-medium">发送时间</th>
                  <th className="px-3 py-3 font-medium">打开率</th>
                  <th className="px-3 py-3 font-medium">回复率</th>
                  <th className="px-3 py-3 font-medium">负责人</th>
                  <th className="px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0e9df]">
                {campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-[11px] leading-6 text-[#a99b89]">
                      还没有邮件活动。新建活动 → 审批 → 系统按限速发送，发送结果与回复可在本页跟踪。
                    </td>
                  </tr>
                ) : null}
                {campaigns
                  .filter((c) => campaignFilter === 'all' || c.status === campaignFilter)
                  .map((campaign) => {
                    const openRate =
                      hasData && MAIL_KPIS.trackingEnabled && campaign.sent > 0
                        ? `${((campaign.opened / campaign.sent) * 100).toFixed(1)}%`
                        : '—';
                    return (
                      <tr key={campaign.id} className="hover:bg-[#fcfaf6]">
                        <td className="px-4 py-3">
                          <Link
                            to={`/email/campaigns/${encodeURIComponent(campaign.id)}`}
                            className="block font-semibold hover:underline"
                            title="打开活动详情"
                          >
                            {campaign.name}
                          </Link>
                          <span className="mt-0.5 block font-mono text-[10px] text-[#958979]">{campaign.id}</span>
                        </td>
                        <td className="max-w-52 px-3 py-3">
                          <span className="block truncate">{campaign.rule}</span>
                          <span className="mt-0.5 block text-[10px] text-[#958979]">
                            {campaign.recipientTotal} 位收件人
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold ${CAMPAIGN_STATUS_STYLE[campaign.status] ?? 'bg-slate-100 text-slate-600'}`}>
                            {campaign.statusLabel}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <span className="block">{campaign.nextRun}</span>
                          <span className="mt-0.5 block text-[10px] text-[#958979]">{campaign.schedule}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 tabular-nums">{openRate}</td>
                        <td className="whitespace-nowrap px-3 py-3 tabular-nums">{campaign.replyRate || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-3">{campaign.createdBy || '—'}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {campaign.status === 'draft' && (
                              <Button size="sm" className="h-7 bg-[#93622d] px-2 text-[10px] hover:bg-[#7b4f24]"
                                disabled={campaignActionId === campaign.id}
                                onClick={() => void runCampaignAction(campaign, 'submit')}>
                                提交审批
                              </Button>
                            )}
                            {campaign.status === 'pending_approval' && isAdmin && campaign.createdBy !== meId && (
                              <Button size="sm" className="h-7 bg-[#93622d] px-2 text-[10px] hover:bg-[#7b4f24]"
                                disabled={campaignActionId === campaign.id}
                                onClick={() => void runCampaignAction(campaign, 'approve')}>
                                审批
                              </Button>
                            )}
                            {campaign.status === 'queued' && (
                              <Button size="sm" variant="outline" className="h-7 border-[#d9ccba] bg-white px-2 text-[10px]"
                                disabled={campaignActionId === campaign.id}
                                onClick={() => void runCampaignAction(campaign, 'pause')}>
                                暂停
                              </Button>
                            )}
                            {campaign.status === 'paused' && (
                              <Button size="sm" variant="outline" className="h-7 border-[#d9ccba] bg-white px-2 text-[10px]"
                                disabled={campaignActionId === campaign.id}
                                onClick={() => void runCampaignAction(campaign, 'resume')}>
                                恢复
                              </Button>
                            )}
                            {campaign.status === 'completed' && (
                              <span className="text-[10px] text-[#958979]">已完成</span>
                            )}
                            {campaign.status === 'canceled' && (
                              <span className="text-[10px] text-[#958979]">已取消</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="mail-campaigns" hidden={uiStyle === 'neo' && section !== 'mail-campaigns'} className="grid gap-4 xl:grid-cols-[1.45fr_.75fr]">
          <div className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white">
            <div className="flex flex-col gap-3 border-b border-[#ece4d8] p-4 sm:flex-row sm:items-center">
              <div className="mr-auto">
                <h2 className="text-sm font-bold">
                  {real
                    ? '外发记录（近 7 天）'
                    : '今日发送明细'}
                </h2>
                <p className="mt-1 text-[10px] text-[#8f8373]">
                  {real
                    ? MAIL_KPIS.trackingEnabled
                      ? '点击记录查看内容摘要与发送状态（打开状态来自真实像素；点击追踪未实现）'
                      : '点击记录查看内容摘要与发送状态（未配置打开追踪；点击追踪未实现）'
                    : '点击记录查看结果、跳过或失败原因'}
                </p>
              </div>
              <div className="relative sm:w-64">
                <Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[#a99b89]" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索客户、主题或业务"
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                />
              </div>
              <select
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as '全部' | DeliveryStatus)
                }
                className="h-9 rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-3 text-xs outline-none"
                aria-label="筛选发送状态"
              >
                {['全部', ...Object.keys(STATUS_STYLE)].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">时间</th>
                    <th className="px-3 py-3 font-medium">客户／收件人</th>
                    <th className="px-3 py-3 font-medium">国家</th>
                    <th className="px-3 py-3 font-medium">邮件主题</th>
                    <th className="px-3 py-3 font-medium">邮件业务</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-10 text-center text-[11px] leading-6 text-[#a99b89]"
                      >
                        {deliveries.length === 0
                          ? '还没有外发记录。创建邮件活动 → 其他管理员审批 → 系统按限速与定时时间发送，发出去的每一封都会出现在这里。'
                          : '没有符合当前筛选条件的记录。'}
                      </td>
                    </tr>
                  ) : null}
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      onClick={() => setDetail(row)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 text-[#8f8373]">{row.time}</td>
                      <td className="px-3 py-3">
                        <strong className="block font-semibold">
                          {row.customer}
                        </strong>
                        <span className="mt-0.5 block text-[10px] text-[#958979]">
                          {row.address}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {row.country}
                      </td>
                      <td className="max-w-56 px-3 py-3">
                        <span className="block truncate">{row.subject}</span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {row.automation}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-[10px] font-semibold ring-1 ring-inset ${STATUS_STYLE[row.status]}`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-4">
            <section id="mail-running" className="rounded-2xl border border-[#e4dacc] bg-white p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold">邮件活动</h2>
                  <p className="mt-1 text-[10px] text-[#8f8373]">
                    草稿、待审批与运行中的活动都在这里
                  </p>
                </div>
                <Users className="size-4 text-[#a1743a]" />
              </div>
              <div className="mt-3 space-y-2.5">
                {campaigns.map((campaign) => (
                  <article
                    key={campaign.id}
                    className="rounded-xl border border-[#ebe3d8] bg-[#fcfbf8] p-3"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <strong className="block truncate text-xs">
                          {campaign.name}
                        </strong>
                        <p className="mt-1 text-[10px] text-[#8f8373]">
                          {campaign.rule}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[9px] font-semibold ${CAMPAIGN_STATUS_STYLE[campaign.status] ?? 'bg-slate-100 text-slate-600'}`}
                      >
                        {campaign.active ? (
                          <Play className="size-2.5" />
                        ) : campaign.status === 'paused' ? (
                          <Pause className="size-2.5" />
                        ) : null}
                        {campaign.statusLabel}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                      <div>
                        <b className="block text-xs">{campaign.sent}</b>
                        <span className="text-[9px] text-[#978a7a]">
                          累计发送
                        </span>
                      </div>
                      <div>
                        <b className="block text-xs">{campaign.opened}</b>
                        <span className="text-[9px] text-[#978a7a]">打开</span>
                      </div>
                      <div>
                        <b className="block text-xs">{campaign.replyRate}</b>
                        <span className="text-[9px] text-[#978a7a]">
                          回复率
                        </span>
                      </div>
                      <div>
                        <b className="block truncate text-xs">
                          {campaign.nextRun}
                        </b>
                        <span className="text-[9px] text-[#978a7a]">
                          下次运行
                        </span>
                      </div>
                    </div>
                    {/* 【T24②】收件人数（total_recipients）+ 待发送/已抑制区分；
                        0 时明确提示不会发送，避免排查「为什么没发出去」还要进详情 */}
                    <div className="mt-2 rounded-lg bg-[#f7f4ee] px-2.5 py-1.5 text-[10px] text-[#675f54]">
                      {campaign.recipientTotal > 0 ? (
                        <span>
                          收件人 <b>{campaign.recipientTotal}</b>
                          <span className="mx-1 text-[#b9ad9c]">·</span>
                          待发送 {campaign.pendingCount}
                          <span className="mx-1 text-[#b9ad9c]">·</span>
                          已抑制{' '}
                          <b
                            className={
                              (campaign.suppressedCount ?? 0) > 0
                                ? 'text-amber-700'
                                : undefined
                            }
                          >
                            {campaign.suppressedCount ?? '—'}
                          </b>
                        </span>
                      ) : (
                        <span className="text-amber-700">
                          收件人 0 —— 无有效收件人，不会发送
                        </span>
                      )}
                    </div>
                    {real &&
                    ['draft', 'pending_approval', 'queued', 'paused'].includes(
                      campaign.status,
                    ) ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#f0e9df] pt-2">
                        {campaign.status === 'draft' ? (
                          <Button
                            size="sm"
                            className="h-7 bg-[#93622d] px-2 text-[10px] hover:bg-[#7b4f24]"
                            disabled={campaignActionId === campaign.id}
                            onClick={() =>
                              void runCampaignAction(campaign, 'submit')
                            }
                          >
                            {campaignActionId === campaign.id
                              ? '处理中…'
                              : '提交审批'}
                          </Button>
                        ) : null}
                        {campaign.status === 'pending_approval' ? (
                          isAdmin && campaign.createdBy !== meId ? (
                            <Button
                              size="sm"
                              className="h-7 bg-[#93622d] px-2 text-[10px] hover:bg-[#7b4f24]"
                              disabled={campaignActionId === campaign.id}
                              onClick={() =>
                                void runCampaignAction(campaign, 'approve')
                              }
                            >
                              {campaignActionId === campaign.id
                                ? '处理中…'
                                : '通过并排队'}
                            </Button>
                          ) : (
                            <span className="text-[9px] text-[#978a7a]">
                              等待其他管理员审批（不能自批）
                            </span>
                          )
                        ) : null}
                        {campaign.status === 'queued' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 border-[#d9ccba] bg-white px-2 text-[10px]"
                            disabled={campaignActionId === campaign.id}
                            onClick={() =>
                              void runCampaignAction(campaign, 'pause')
                            }
                          >
                            {campaignActionId === campaign.id
                              ? '处理中…'
                              : '暂停发送'}
                          </Button>
                        ) : null}
                        {campaign.status === 'paused' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 border-[#d9ccba] bg-white px-2 text-[10px]"
                            disabled={campaignActionId === campaign.id}
                            onClick={() =>
                              void runCampaignAction(campaign, 'resume')
                            }
                          >
                            {campaignActionId === campaign.id
                              ? '处理中…'
                              : '恢复发送'}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[10px] text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                          disabled={campaignActionId === campaign.id}
                          onClick={() => setCampaignToCancel(campaign)}
                        >
                          取消
                        </Button>
                      </div>
                    ) : null}
                  </article>
                ))}
                {campaigns.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#ded3c3] p-6 text-center text-[11px] text-[#a99b89]">
                    还没有邮件活动。点右上角「新建开发信活动」创建后，
                    草稿、待审批、运行中的活动都会出现在这里。
                  </div>
                ) : null}
              </div>
            </section>

            <section id="mail-attention" className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
              <div className="flex items-center gap-2 text-amber-800">
                <AlertTriangle className="size-4" />
                <h2 className="text-sm font-bold">需要处理</h2>
              </div>
              <div className="mt-3 space-y-2 text-[11px] text-amber-900/75">
                {alerts.map((alert) => {
                  // 可点击才给箭头：点不动的条目不再做成按钮样式，避免「看着能点、点了没反应」
                  const actionable = Boolean(alert.filter) || Boolean(alert.openManager);
                  const onClick = alert.filter
                    ? () => setStatus(alert.filter as DeliveryStatus)
                    : alert.openManager
                      ? () => openManager()
                      : undefined;
                  return (
                    <button
                      key={alert.label}
                      type="button"
                      disabled={!actionable}
                      onClick={onClick}
                      className={`flex w-full items-center justify-between rounded-lg bg-white/70 px-3 py-2.5 text-left ${
                        actionable ? 'hover:bg-white' : 'cursor-default'
                      }`}
                    >
                      <span>{alert.label}</span>
                      {actionable ? (
                        <ArrowUpRight className="size-3.5 shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
                {alerts.length === 0 ? (
                  <div className="rounded-lg bg-white/70 px-3 py-2.5">
                    {dataState === 'error'
                      ? '数据不可用，请点击上方「重试」重新加载'
                      : '暂无待处理事项'}
                  </div>
                ) : null}
              </div>
              {dataState === 'demo' ? (
                <p className="mt-2 text-[10px] text-amber-800/70">
                  （当前为前端预览数据，未接入真实邮箱）
                </p>
              ) : null}
            </section>
          </div>
        </section>

        <section
          id="mail-inbox"
          hidden={uiStyle === 'neo' && section !== 'mail-inbox'}
          className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[#ece4d8] p-4">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold">
                <MessageSquareReply className="size-4 text-emerald-600" />
                客户回复
              </h2>
              <p className="mt-1 text-[10px] leading-5 text-[#8f8373]">
                本期未接入 IMAP 收件同步，不会自动拉取客户来信；这里只汇总外发记录中已人工标记「已回复」的邮件，原始邮件内容请到原邮箱查看。
              </p>
            </div>
            <Badge className="shrink-0 border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-50">
              {repliedRows.length} 封
            </Badge>
          </div>
          {repliedRows.length === 0 ? (
            <div className="p-8 text-center text-[11px] leading-6 text-[#a99b89]">
              {dataState === 'error'
                ? '数据不可用，请点击上方「重试」重新加载'
                : '还没有标记过客户回复。打开「营销活动」中的外发记录，确认客户已回复后可点「标记收到回复」。'}
            </div>
          ) : (
            <div className="divide-y divide-[#f0e9df]">
              {repliedRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setDetail(row)}
                  className="flex w-full items-start justify-between gap-4 px-4 py-3 text-left hover:bg-[#fcfaf6]"
                >
                  <div className="min-w-0">
                    <strong className="block truncate text-xs">
                      {row.customer}
                    </strong>
                    <span className="mt-0.5 block truncate text-[11px] text-[#675f54]">
                      {row.subject}
                    </span>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className="block text-[10px] text-[#8f8373]">
                      {row.time}
                    </span>
                    <span className="mt-0.5 block max-w-48 truncate text-[10px] text-[#a99b89]">
                      {row.address}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <section
          id="mail-guide"
          hidden={uiStyle === 'neo' && section !== 'mail-guide'}
          className="grid gap-4 lg:grid-cols-2"
        >
          <div className="rounded-2xl border border-[#e4dacc] bg-white p-5">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <ShieldCheck className="size-4 text-[#93622d]" />
              发送前检查
            </h2>
            <ol className="mt-3 space-y-2.5 text-[11px] leading-5 text-[#675f54]">
              <li>1. 在「发送设置 → 管理邮箱」绑定 SMTP 发件账号，并先通过连接测试。</li>
              <li>2. 确认发件域名的 SPF、DKIM、DMARC 记录已配置，否则容易进入垃圾箱。</li>
              <li>3. 群发正文必须包含退订入口；新建活动时可一键插入标准退订段落。</li>
              <li>4. 收件人来自 CRM 公海且必须有主联系人邮箱；退订、投诉、禁联客户会被自动抑制。</li>
              <li>5. 建议先小批量试发，确认排版、变量和客户称呼无误后再扩大范围。</li>
            </ol>
          </div>
          <div className="rounded-2xl border border-[#e4dacc] bg-white p-5">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <Play className="size-4 text-[#93622d]" />
              审批与发送
            </h2>
            <ol className="mt-3 space-y-2.5 text-[11px] leading-5 text-[#675f54]">
              <li>1. 草稿提交后进入待审批；必须由其他管理员账号审批，提交人不能自批。</li>
              <li>2. 审批通过后进入发送队列，系统按账号限速与设定时间逐封发送。</li>
              <li>3. 队列中的活动可暂停；已暂停的活动可恢复，草稿、待审批、队列中或暂停中的活动可取消。</li>
              <li>4. 发送记录、失败原因与打开状态都在「营销活动」中查看；打开数据需先配置外网可达的追踪地址。</li>
              <li>5. 客户回复目前需在发送记录中人工标记，标记后会写入客户时间线并计入回复率。</li>
            </ol>
            <p className="mt-3 rounded-lg bg-[#f7f3ec] p-3 text-[10px] leading-5 text-[#8f8373]">
              合规提示：请遵守收件人所在地的反垃圾邮件法规，保留退订通道，并对投诉或退订客户立即停止发送。
            </p>
          </div>
        </section>
      </main>
      </div>

      <Dialog open={instructionOpen} onOpenChange={setInstructionOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>告诉专家创建邮件业务</DialogTitle>
          </DialogHeader>
          <div className="rounded-xl bg-[#f7f3ec] p-3 text-xs leading-6 text-[#6d6254]">
            专家只会生成结构化方案，明确账号、目标客户、语言、频率、数量上限、去重和停止规则；当前不会实际发送邮件。
          </div>
          <Textarea
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            className="min-h-36"
            placeholder="例如：每天上午9点给俄罗斯公海客户发送首轮开发信……"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setInstructionOpen(false)}>
              取消
            </Button>
            <Button onClick={() => void startExpert()} disabled={submitting}>
              {submitting ? '正在创建方案…' : '交给专家整理方案'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={detail != null}
        onOpenChange={(open) => !open && setDetail(null)}
      >
        <DialogContent className="max-w-lg">
          {detail ? (
            <>
              <DialogHeader>
                <DialogTitle>{detail.subject}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#f7f4ee] p-3 text-xs">
                  <div>
                    <span className="text-muted-foreground">客户</span>
                    <b className="mt-1 block">{detail.customer}</b>
                  </div>
                  <div>
                    <span className="text-muted-foreground">收件邮箱</span>
                    <b className="mt-1 block break-all">{detail.address}</b>
                  </div>
                  <div>
                    <span className="text-muted-foreground">所属业务</span>
                    <b className="mt-1 block">{detail.automation}</b>
                  </div>
                  <div>
                    <span className="text-muted-foreground">发送状态</span>
                    <b className="mt-1 block">{detail.status}</b>
                  </div>
                </div>
                <div>
                  <div className="text-xs font-semibold">
                    {real ? '内容摘要' : '执行说明'}
                  </div>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    {detail.note}
                  </p>
                </div>
                {real ? (
                  <p className="text-[10px] leading-5 text-muted-foreground">
                    收件箱同步未启用（第一期不做 IMAP 拉取），客户回复需人工标记；
                    标记后会写入客户时间线，并计入「客户回复」。
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  {real &&
                  (detail.status === '已发送' || detail.status === '已打开') ? (
                    <Button
                      variant="outline"
                      className="border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                      disabled={markingReply}
                      onClick={() => void markReply(detail)}
                    >
                      <MessageSquareReply className="mr-1.5 size-3.5" />
                      {markingReply ? '标记中…' : '标记收到回复'}
                    </Button>
                  ) : null}
                  <Button variant="outline" onClick={() => navigate('/crm')}>
                    查看关联客户
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* 邮箱账户管理：列表 + 测试连接 / 编辑 / 删除 */}
      <Dialog open={managerOpen} onOpenChange={setManagerOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>管理邮箱账户（SMTP 发件账号）</DialogTitle>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-2.5 overflow-y-auto">
            {details.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#ded3c3] p-8 text-center text-xs text-[#a99b89]">
                还没有绑定邮箱。添加一个发件账号即可运行邮件活动。
              </div>
            ) : (
              details.map((row) => (
                <div
                  key={row.id}
                  className="rounded-xl border border-[#e8e0d5] bg-[#fcfbf8] p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-xs">
                      {row.display_name || row.email_address}
                    </strong>
                    <span className="text-[11px] text-[#665d51]">
                      {row.email_address}
                    </span>
                    <span
                      className={`ml-auto inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        row.status === 'active'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {row.status === 'active' ? '启用中' : '已停用'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[10px] text-[#8f8373]">
                    SMTP：{row.smtp_host}:{row.smtp_port}（
                    {row.smtp_secure ? 'SSL' : 'STARTTLS'}）
                    {row.last_test_at
                      ? ` · 最近测试 ${formatLocalTs(row.last_test_at)} ${
                          row.last_test_ok ? '✓ 通过' : '✗ 未通过'
                        }`
                      : ' · 尚未测试'}
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 border-[#d9ccba] bg-white text-[11px]"
                      disabled={testingId === row.id}
                      onClick={() => void testAccount(row)}
                    >
                      <ShieldCheck className="mr-1 size-3" />
                      {testingId === row.id ? '测试中…' : '测试连接'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 border-[#d9ccba] bg-white text-[11px]"
                      onClick={() => openEdit(row)}
                    >
                      <Pencil className="mr-1 size-3" />
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-auto h-7 border-red-200 bg-white text-[11px] text-red-600 hover:bg-red-50"
                      onClick={() => setDeleting(row)}
                    >
                      <Trash2 className="mr-1 size-3" />
                      删除
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="flex justify-end">
            <Button
              size="sm"
              className="h-8 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              onClick={openCreate}
            >
              <Plus className="mr-1.5 size-3.5" />
              添加邮箱账户
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 添加 / 编辑表单：服务商预设自动填入 SMTP 参数，授权码不回传 */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editing ? '编辑邮箱账户' : '添加邮箱账户'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {!editing ? (
              <Field label="邮箱服务商（自动填入服务器参数）">
                <select
                  value={preset}
                  onChange={(e) => applyPreset(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-2 text-xs outline-none"
                >
                  {Object.keys(SMTP_PRESETS).map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </Field>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <Field label="邮箱地址">
                <Input
                  value={form.email_address}
                  disabled={!!editing}
                  onChange={(e) =>
                    setForm({ ...form, email_address: e.target.value })
                  }
                  placeholder="you@example.com"
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
              <Field label="显示名（发件人名称）">
                <Input
                  value={form.display_name}
                  onChange={(e) =>
                    setForm({ ...form, display_name: e.target.value })
                  }
                  placeholder="如：三施外贸部"
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
            </div>
            <div className="grid grid-cols-[1fr_88px] gap-3">
              <Field label="SMTP 服务器">
                <Input
                  value={form.smtp_host}
                  onChange={(e) =>
                    setForm({ ...form, smtp_host: e.target.value })
                  }
                  placeholder="smtp.qq.com"
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
              <Field label="端口">
                <Input
                  value={form.smtp_port}
                  onChange={(e) =>
                    setForm({ ...form, smtp_port: e.target.value })
                  }
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-[#665d51]">
              <input
                type="checkbox"
                checked={form.smtp_secure}
                onChange={(e) =>
                  setForm({ ...form, smtp_secure: e.target.checked })
                }
              />
              SSL 直连（端口 465 勾选；587 STARTTLS 取消勾选）
            </label>
            {!editing ? (
              <Field label="授权码（邮箱后台开启 SMTP 服务后生成，不是登录密码）">
                <Input
                  type="password"
                  value={form.password}
                  onChange={(e) =>
                    setForm({ ...form, password: e.target.value })
                  }
                  placeholder="QQ/163 邮箱为 16 位授权码"
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
            ) : (
              <Field label="新授权码（留空表示不修改）">
                <Input
                  type="password"
                  value={form.password}
                  onChange={(e) =>
                    setForm({ ...form, password: e.target.value })
                  }
                  className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                />
              </Field>
            )}
            <Field label="SMTP 登录名（默认同邮箱地址，QQ/163 留空即可）">
              <Input
                value={form.username}
                disabled={!!editing}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
              />
            </Field>
            <Field label="Webmail 地址（可选，https 开头）">
              <Input
                value={form.webmail_url}
                onChange={(e) =>
                  setForm({ ...form, webmail_url: e.target.value })
                }
                placeholder="https://mail.qq.com"
                className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
              />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setFormOpen(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              className="h-8 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              disabled={saving}
              onClick={() => void saveAccount()}
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除邮箱账户</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除「{deleting?.email_address}
              」？已发送的历史记录会保留，但该账户不能再发送邮件。
              若仍有排队中的邮件活动使用此账户，删除会被拒绝。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void removeAccount()}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 打开追踪设置（管理员） */}
      <Dialog open={trackOpen} onOpenChange={setTrackOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>打开追踪设置</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs text-[#675f54]">
            <p>
              填写外网可达的本平台地址（如{' '}
              <code className="rounded bg-[#f3eee6] px-1">https://crm.您的域名.com</code>
              ）。配置后，新发出的邮件正文末尾会带一个 1×1 隐形图片，客户打开邮件时回源记录「已打开」，并写入客户时间线。每封邮件只记首次打开。
            </p>
            <p className="rounded-lg bg-amber-50 p-2 text-[11px] text-amber-800">
              未配置（留空）时邮件不带追踪像素，「客户打开」如实显示未启用，不会伪造数据。部分邮件客户端会拦截外链图片，打开数可能低于实际。
            </p>
            <p className="rounded-lg bg-red-50 p-2 text-[11px] text-red-700">
              <strong className="font-semibold">特别注意：</strong>
              若地址使用<strong>自签证书</strong>或<strong>裸 IP</strong>，主流邮箱客户端会拒绝加载追踪图片，
              「客户打开」将一直是 0（看起来像"客户都没看"，实际是图片没加载）。保存前请先自检。
            </p>
            <Input
              value={trackUrl}
              onChange={(e) => setTrackUrl(e.target.value)}
              placeholder="https://crm.example.com（留空关闭追踪）"
            />
            {trackVerify ? (
              <div
                className={`rounded-lg border p-2.5 text-[11px] ${
                  trackVerify.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {trackVerify.ok ? (
                    <CheckCircle2 className="size-3.5 shrink-0" />
                  ) : (
                    <XCircle className="size-3.5 shrink-0" />
                  )}
                  {trackVerify.ok ? '自检通过' : '自检未通过'}
                </div>
                <p className="mt-1 leading-5">{trackVerify.message}</p>
                {trackVerify.checked_at ? (
                  <p className="mt-1 text-[10px] opacity-70">
                    检查时间 {formatTs(trackVerify.checked_at)}
                    {trackVerify.cert?.subject
                      ? ` · 证书主体 ${trackVerify.cert.subject}`
                      : ''}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="rounded-lg bg-[#f7f3ec] p-2 text-[11px] text-[#8a7f6f]">
                本地址还没有自检记录。点「仅检查」可先验证是否可用（不保存配置）。
              </p>
            )}
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#d9ccba] bg-white text-xs"
              disabled={trackVerifying || trackSaving}
              onClick={() => void runTrackCheck()}
            >
              {trackVerifying ? '检查中…' : '仅检查'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#d9ccba] bg-white text-xs"
              onClick={() => setTrackOpen(false)}
            >
              关闭
            </Button>
            <Button
              size="sm"
              className="h-8 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              disabled={trackSaving || trackVerifying}
              onClick={() => void saveTrackConfig()}
            >
              {trackSaving ? '保存中…' : '保存并检查'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 新建开发信活动（公海收件源 + 可选定时发送） */}
      <Dialog open={campOpen} onOpenChange={setCampOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>新建开发信活动</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6d5941]">
                  活动名称 *
                </span>
                <Input
                  value={campForm.name}
                  onChange={(e) =>
                    setCampForm({ ...campForm, name: e.target.value })
                  }
                  placeholder="如：欧洲阀门客户首轮开发"
                  className="h-9"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6d5941]">
                  发件邮箱 *
                </span>
                <select
                  value={campForm.account_id}
                  onChange={(e) =>
                    setCampForm({ ...campForm, account_id: e.target.value })
                  }
                  disabled={!hasData}
                  className="h-9 w-full rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-2 outline-none disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <option value="">{hasData ? '请选择' : '数据不可用'}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.address}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[#6d5941]">
                邮件主题 *
              </span>
              <Input
                value={campForm.subject}
                onChange={(e) =>
                  setCampForm({ ...campForm, subject: e.target.value })
                }
                placeholder="如：Industrial Valve Solutions for Your Projects"
                className="h-9"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-[#6d5941]">
                邮件正文 *（支持 {'{{name}}'} 收件客户名、{'{{email}}'} 占位符）
              </span>
              <Textarea
                value={campForm.body}
                onChange={(e) =>
                  setCampForm({ ...campForm, body: e.target.value })
                }
                rows={5}
                placeholder="Dear {{name}}, ..."
              />
            </label>
            <div className="-mt-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] text-[#978a7a]">
                群发正文必须包含退订入口（unsubscribe / 退订 / 取消订阅）
              </span>
              <button
                type="button"
                onClick={insertUnsubscribe}
                className="text-[10px] font-semibold text-[#93622d] underline-offset-2 hover:underline"
              >
                插入标准退订段落
              </button>
            </div>
            <div className="rounded-lg border border-[#ebe3d8] bg-[#fcfbf8] p-3">
              <p className="text-[11px] font-semibold text-[#6d5941]">
                收件源（与 Odoo 一致：公海 = 无负责人）
              </p>
              {/* 归属范围 */}
              <div className="mt-2 flex items-center gap-1 rounded-lg border border-[#e8dfcf] bg-white p-0.5 w-fit">
                {(
                  [
                    { key: 'private', label: '我的私海' },
                    { key: 'public', label: '公海' },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setCampForm({ ...campForm, source: o.key })}
                    className={`rounded-md px-2.5 py-1 text-[11px] transition-colors ${
                      campForm.source === o.key
                        ? 'border border-[#c9974f]/50 bg-[#faf5ea] font-medium text-[#a1743a]'
                        : 'border border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              {/* 阶段排除：业务人员用这个「某阶段不群发」 */}
              <div className="mt-2.5">
                <span className="text-[11px] text-[#8a7f6d]">
                  排除以下阶段的客户（点击切换，不选则全部发送）
                </span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {crmStageOptions.map((st) => {
                    const on = campForm.excludeStages.includes(st.id);
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() =>
                          setCampForm({
                            ...campForm,
                            excludeStages: on
                              ? campForm.excludeStages.filter((x) => x !== st.id)
                              : [...campForm.excludeStages, st.id],
                          })
                        }
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                          on
                            ? 'border-rose-300 bg-rose-50 font-medium text-rose-700'
                            : 'border-[#e8dfcf] bg-white text-[#6d5941] hover:border-[#c9974f]'
                        }`}
                        title={on ? `已排除：不会给「${st.label}」的客户发信` : `点击排除「${st.label}」`}
                      >
                        {on ? '排除 · ' : ''}
                        {st.label}
                      </button>
                    );
                  })}
                  {!crmStageOptions.length && (
                    <span className="text-[11px] text-muted-foreground">
                      阶段列表加载中…
                    </span>
                  )}
                </div>
              </div>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
                <Input
                  value={campForm.industry}
                  onChange={(e) =>
                    setCampForm({ ...campForm, industry: e.target.value })
                  }
                  placeholder="行业（可空）"
                  className="h-8"
                />
                <Input
                  value={campForm.region}
                  onChange={(e) =>
                    setCampForm({ ...campForm, region: e.target.value })
                  }
                  placeholder="区域（可空）"
                  className="h-8"
                />
                <Input
                  value={campForm.limit}
                  onChange={(e) =>
                    setCampForm({ ...campForm, limit: e.target.value })
                  }
                  placeholder="人数上限"
                  className="h-8"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] font-semibold text-[#6d5941]">
                  定时发送（可空 = 审批通过后立即发送）
                </span>
                <Input
                  type="datetime-local"
                  value={campForm.scheduled_at}
                  onChange={(e) =>
                    setCampForm({ ...campForm, scheduled_at: e.target.value })
                  }
                  className="h-9"
                />
              </label>
              <label className="flex items-end gap-2 pb-2">
                <input
                  type="checkbox"
                  checked={campForm.auto_claim}
                  onChange={(e) =>
                    setCampForm({ ...campForm, auto_claim: e.target.checked })
                  }
                  className="size-4 accent-[#93622d]"
                />
                <span className="text-[11px] text-[#6d5941]">
                  发送成功后自动转私海（生命周期 → 已开发）
                </span>
              </label>
            </div>
            <p className="rounded-lg bg-amber-50 p-2 text-[11px] text-amber-800">
              流程：创建草稿 → 提交审批 → 其他管理员账号审批入队 → 系统按限速与定时时间发送（审批回避：不能自批）。
            </p>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#d9ccba] bg-white text-xs"
              onClick={() => setCampOpen(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              className="h-8 bg-[#93622d] text-xs hover:bg-[#7b4f24]"
              disabled={campSaving}
              onClick={() => void submitCampaign()}
            >
              {campSaving ? '创建中…' : '创建并提交审批'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={campaignToCancel != null}
        onOpenChange={(open) => {
          if (!open) setCampaignToCancel(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消邮件活动？</AlertDialogTitle>
            <AlertDialogDescription>
              「{campaignToCancel?.name}」将停止后续发送，已发送记录会保留；
              取消后不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>返回</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700"
              onClick={() => {
                if (campaignToCancel)
                  void runCampaignAction(campaignToCancel, 'cancel');
              }}
            >
              确认取消
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
