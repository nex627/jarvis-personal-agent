// 设备授权关系数据服务 — §3.5 / §4.7：数字员工/自动化对设备的授权视图、
// 审批与高风险能力规则。真实后端（/api/business/device-grants*）优先，
// 失败回退本文件内的前端预览数据并由页面如实标注。
// 设备底层（配对、shell 开关、确认三档、任务下发与历史）为现有真实功能，未改动。

import { api } from '../api/client';

export type GrantPrincipalType = '数字员工' | '自动化';

export interface DeviceGrant {
  id: string;
  /** 授权主体（数字员工 / 自动化任务） */
  principal: string;
  principalType: GrantPrincipalType;
  /** 被授权的设备名（与设备列表对应；示例环境为员工电脑 Runner） */
  device: string;
  /** 允许的任务类型 */
  scope: string[];
  risk: '高' | '中' | '低';
  state: '生效中' | '待审批' | '已停用';
  note?: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const DEVICE_GRANTS: DeviceGrant[] = [
  {
    id: 'grant-01',
    principal: '订单履约顾问',
    principalType: '数字员工',
    device: '业务部-张工-ThinkPad',
    scope: ['截图'],
    risk: '低',
    state: '生效中',
    note: '核对本机 ERP 屏显节点后生成履约预警',
  },
  {
    id: 'grant-02',
    principal: '财务经营顾问',
    principalType: '数字员工',
    device: '财务-李姐-台式机',
    scope: ['截图', '写文件'],
    risk: '中',
    state: '生效中',
    note: '读取报表并回写对账摘要文件（目标目录白名单内）',
  },
  {
    id: 'grant-03',
    principal: 'AM-006 经营日报',
    principalType: '自动化',
    device: '业务部-张工-ThinkPad',
    scope: ['截图'],
    risk: '低',
    state: '生效中',
    note: '每日 08:00 抓取看板图作为日报附件',
  },
  {
    id: 'grant-04',
    principal: '供应链运营顾问',
    principalType: '数字员工',
    device: '供应链-王经理-MacBook',
    scope: ['截图', '点击/操作'],
    risk: '高',
    state: '待审批',
    note: '含 GUI 操作，需管理员批准并逐次确认',
  },
  {
    id: 'grant-05',
    principal: '数字化解决方案顾问',
    principalType: '数字员工',
    device: 'IT-运维机-HP',
    scope: ['截图', '写文件', 'Shell 命令'],
    risk: '高',
    state: '已停用',
    note: 'Shell 授权仅在维护窗口内临时开启，事后即关',
  },
];

/** 高风险能力与确认规则（§3.5 口径，与设备页现有 confirm_mode 三档对应） */
export const DEVICE_RISK_RULES = [
  'Shell 命令为高风险能力：仅管理员可在设备上开启，且授权默认停用、维护窗口内临时启用。',
  '写文件与 GUI 点击为中高风险：执行须遵守设备确认三档（严格确认 / 按需确认 / 完全放开），严格确认逐次弹窗。',
  '截图为低风险：可按需自动执行，结果保留在任务记录中可查。',
  '数字员工/自动化的设备授权须先经管理员审批；高风险授权逐次操作确认并记录审计。',
];

/** 审计口径说明（授权变更入 biz_audit_log；任务执行入设备「任务记录」） */
export const DEVICE_AUDIT_NOTE =
  '授权申请、批准与停用已写入系统审计日志；每次设备任务的请求人、时间、参数与结果可在「任务记录」中查看。高风险授权（含 Shell/GUI）逐次操作确认。';

export function getDeviceGrantStats() {
  return {
    total: DEVICE_GRANTS.length,
    active: DEVICE_GRANTS.filter((grant) => grant.state === '生效中').length,
    pending: DEVICE_GRANTS.filter((grant) => grant.state === '待审批').length,
    highRisk: DEVICE_GRANTS.filter((grant) => grant.risk === '高').length,
  };
}

// ---------- 真实后端接入（/api/business/device-grants*） ----------

export type DeviceGrantSource = 'real' | 'demo';

export interface DeviceGrantLoadResult {
  source: DeviceGrantSource;
  reason?: string;
}

export type GrantMutationResult = { ok: true } | { ok: false; error: string };

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? '' : String(v));

function splice<T>(target: T[], next: T[]): void {
  target.length = 0;
  for (const item of next) target.push(item);
}

const SCOPE_ZH: Record<string, string> = {
  screenshot: '截图',
  file_write: '写文件',
  gui_click: '点击/操作',
  shell: 'Shell 命令',
};

function mapGrant(r: Row, currentUserId: string | null): DeviceGrant | null {
  const id = str(r.id);
  if (!id) return null;
  let scope: string[] = [];
  try {
    const parsed = JSON.parse(str(r.scope) || '[]') as unknown;
    if (Array.isArray(parsed))
      scope = parsed.map((s) => SCOPE_ZH[String(s)] ?? String(s));
  } catch {
    scope = [];
  }
  const principalType: GrantPrincipalType =
    str(r.principal_type) === 'automation' ? '自动化' : '数字员工';
  const pid = str(r.principal_id);
  // 后端仅返回 principal_id：员工主体按「我 / 同事」口径展示，
  // 自动化主体展示短 id；绝不编造主体名称。
  const principal =
    principalType === '数字员工'
      ? pid && pid === currentUserId
        ? '我'
        : '同事'
      : `自动化 ${pid.slice(0, 8)}`;
  return {
    id,
    principal,
    principalType,
    device: str(r.device_name) || str(r.device_id),
    scope,
    risk: (['高', '中', '低'].includes(str(r.risk_level))
      ? str(r.risk_level)
      : '中') as DeviceGrant['risk'],
    state:
      str(r.status) === 'active'
        ? '生效中'
        : str(r.status) === 'pending'
          ? '待审批'
          : '已停用',
    note: str(r.note) || undefined,
  };
}

export async function loadDeviceGrantsFromApi(
  currentUserId: string | null,
): Promise<DeviceGrantLoadResult> {
  try {
    const res = await api.get<{ grants?: Row[] }>(
      '/api/business/device-grants',
    );
    const grants = (res.grants ?? [])
      .map((r) => mapGrant(r, currentUserId))
      .filter((g): g is DeviceGrant => g != null);
    splice(DEVICE_GRANTS, grants);
    return { source: 'real' };
  } catch (err) {
    const reason =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message: unknown }).message)
        : '真实接口不可用';
    return { source: 'demo', reason };
  }
}

const grantErrMsg = (err: unknown): string =>
  err && typeof err === 'object' && 'message' in err
    ? String((err as { message: unknown }).message)
    : '请求失败';

/** 审批授权申请（仅管理员；审批回避由后端强制：不能批自己发起的申请） */
export async function decideDeviceGrant(
  grantId: string,
  decision: 'approved' | 'rejected',
): Promise<GrantMutationResult> {
  try {
    await api.post(`/api/business/device-grants/${grantId}/approve`, {
      decision,
    });
    const item = DEVICE_GRANTS.find((g) => g.id === grantId);
    if (item) {
      item.state = decision === 'approved' ? '生效中' : '已停用';
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: grantErrMsg(err) };
  }
}

/** 停用生效中的授权（仅管理员） */
export async function disableDeviceGrant(
  grantId: string,
): Promise<GrantMutationResult> {
  try {
    await api.post(`/api/business/device-grants/${grantId}/disable`);
    const item = DEVICE_GRANTS.find((g) => g.id === grantId);
    if (item) item.state = '已停用';
    return { ok: true };
  } catch (err) {
    return { ok: false, error: grantErrMsg(err) };
  }
}
