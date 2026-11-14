// 设备管理页（双节点架构：员工电脑 Runner 的云端控制面）
// - 生成配对码（admin 可指定员工，member 仅自己）
// - 设备列表：在线状态 / 能力 / 绑定员工 / shell 开关（仅 admin）/ 解绑
// - 任务下发（file_write / screenshot / gui_click / shell）+ 任务历史
// 说明：API 一律不带尾斜杠（Hono 主 app strict → /api/devices/ 404）

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  RefreshCw,
  Copy,
  Cpu,
  Wifi,
  WifiOff,
  Trash2,
  Terminal,
  History,
  KeyRound,
  CloudDownload,
  ShieldCheck,
} from 'lucide-react';

import { api } from '../api/client';
import { useAuthStore } from '../stores/auth';
import { exitDemoMode, useDataSource } from '../hooks/useDataSource';
import {
  DataErrorNotice,
  DemoModeNotice,
} from '../components/common/DataStateNotice';
import {
  DEVICE_AUDIT_NOTE,
  DEVICE_GRANTS,
  DEVICE_RISK_RULES,
  decideDeviceGrant,
  disableDeviceGrant,
  getDeviceGrantStats,
  loadDeviceGrantsFromApi,
  type DeviceGrant,
} from '../services/device-grant-demo';

// 故障态用的空集合（引用稳定）
const EMPTY_GRANTS: DeviceGrant[] = [];
import { PageHeader } from '@/components/common/PageHeader';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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

/** 本机执行确认三档（confirm_mode） */
const CONFIRM_MODE_LABEL: Record<number, { name: string; hint: string }> = {
  0: { name: '严格确认', hint: '截图自动执行；写文件/点击/命令每次弹窗确认' },
  1: {
    name: '按需确认',
    hint: '截图自动；每类任务首次弹窗，5 分钟内同类自动放行',
  },
  2: { name: '完全放开', hint: '全部任务自动执行，不再弹窗' },
};

interface DeviceRow {
  id: string;
  name: string;
  owner_user_id: string;
  owner_username?: string;
  capability: string[];
  shell_enabled: number;
  confirm_enabled: number;
  confirm_mode: number; // 0=严格确认(每次弹窗) 1=按需确认(5分钟同类型免弹) 2=完全放开(不弹窗)
  status: 'online' | 'offline';
  last_seen_at: string | null;
  paired_at: string | null;
  created_at: string;
}

interface TaskRow {
  id: string;
  device_id: string;
  request_type: string;
  payload: string;
  status: string;
  result: string | null;
  created_by: string;
  created_at: string;
  finished_at: string | null;
}

interface UserOption {
  id: string;
  username: string;
  display_name: string;
}

const TASK_LABEL: Record<string, string> = {
  file_write: '写文件',
  screenshot: '截图',
  gui_click: '点击/操作',
  shell: 'Shell 命令',
};

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  assigned: '已下发',
  running: '执行中',
  success: '成功',
  failed: '失败',
  timeout: '超时',
  canceled: '已取消',
  // 排队超过 24h 未执行被调度器自动作废（风险#3 对策）
  expired: '自动作废',
};

const ACTION_LABEL: Record<string, { icon: typeof Cpu; color?: string }> = {
  file_write: { icon: CloudDownload },
  screenshot: { icon: Cpu },
  gui_click: { icon: Cpu },
  shell: { icon: Terminal },
};

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtRelative(iso: string | null): string {
  if (!iso) return '从未在线';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return '刚刚';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时前`;
  return `${Math.floor(ms / 86_400_000)} 天前`;
}

function statusBadge(status: string) {
  const ok = status === 'success';
  const doing = ['queued', 'assigned', 'running'].includes(status);
  return (
    <Badge
      variant="outline"
      className={
        ok
          ? 'border-emerald-300 text-emerald-700'
          : doing
            ? 'border-amber-300 text-amber-700'
            : status === 'failed' || status === 'timeout'
              ? 'border-red-300 text-red-600'
              : status === 'expired'
                ? 'border-slate-300 text-slate-500'
                : 'border-gray-300 text-gray-500'
      }
    >
      {STATUS_LABEL[status] ?? status}
    </Badge>
  );
}

export function DevicesPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === 'admin';

  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 配对码弹窗
  const [pairOpen, setPairOpen] = useState(false);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [pairOwner, setPairOwner] = useState('self');
  const [pairing, setPairing] = useState(false);
  const [pairResult, setPairResult] = useState<{
    code: string;
    ttl_seconds: number;
    expires_at: number;
    owner_username: string;
  } | null>(null);
  const [countdown, setCountdown] = useState(0);

  // 下发任务弹窗
  const [taskDevice, setTaskDevice] = useState<DeviceRow | null>(null);
  const [taskType, setTaskType] = useState('screenshot');
  const [taskPayload, setTaskPayload] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // 任务历史弹窗
  const [historyDevice, setHistoryDevice] = useState<DeviceRow | null>(null);
  const [historyTasks, setHistoryTasks] = useState<TaskRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // 解绑确认
  const [removeDevice, setRemoveDevice] = useState<DeviceRow | null>(null);

  // 数字员工/自动化设备授权（§4.7）：数据诚信改造——
  // 接口失败不再静默展示示例授权，只有显式示例模式才给示例数据。
  const [grantVersion, setGrantVersion] = useState(0);
  const [grantBusy, setGrantBusy] = useState(false);

  const fetchGrants = useCallback(async () => {
    const result = await loadDeviceGrantsFromApi(user?.id ?? null);
    return {
      source: result.source,
      reason: result.reason,
      data: null as null,
    };
  }, [user?.id]);

  const {
    state: grantState,
    error: grantError,
    hasData: grantsAvailable,
    demoRequested,
    refreshing: grantRefreshing,
    refresh: refreshGrants,
  } = useDataSource(fetchGrants, { deps: [user?.id] });

  useEffect(() => {
    setGrantVersion((v) => v + 1);
  }, [grantState]);

  const grantStats = useMemo(
    () =>
      grantsAvailable
        ? getDeviceGrantStats()
        : { active: '—', pending: '—', highRisk: '—' },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 依赖模块数组的可变快照
    [grantVersion, grantsAvailable],
  );
  /** 故障态：不渲染任何示例授权行 */
  const grantRows = grantsAvailable ? DEVICE_GRANTS : EMPTY_GRANTS;

  const loadGrants = refreshGrants;

  const decideGrant = async (
    grant: DeviceGrant,
    decision: 'approved' | 'rejected',
  ) => {
    if (grantBusy) return;
    setGrantBusy(true);
    try {
      const res = await decideDeviceGrant(grant.id, decision);
      if (res.ok) {
        toast.success(
          decision === 'approved'
            ? `已批准「${grant.principal} → ${grant.device}」授权`
            : '已驳回该授权申请',
        );
        setGrantVersion((v) => v + 1);
      } else {
        toast.error(res.error);
      }
    } finally {
      setGrantBusy(false);
    }
  };

  const revokeGrant = async (grant: DeviceGrant) => {
    if (grantBusy) return;
    setGrantBusy(true);
    try {
      const res = await disableDeviceGrant(grant.id);
      if (res.ok) {
        toast.success(`已停用「${grant.principal} → ${grant.device}」授权`);
        setGrantVersion((v) => v + 1);
      } else {
        toast.error(res.error);
      }
    } finally {
      setGrantBusy(false);
    }
  };

  const loadDevices = useCallback(async () => {
    try {
      const data = await api.get<{ ok: boolean; devices: DeviceRow[] }>(
        '/api/devices',
      );
      setDevices(data.devices ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载设备失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDevices();
    const interval = setInterval(loadDevices, 10_000);
    return () => clearInterval(interval);
  }, [loadDevices]);

  // 配对码倒计时
  useEffect(() => {
    if (!pairResult) return;
    setCountdown(
      Math.max(0, Math.floor((pairResult.expires_at - Date.now()) / 1000)),
    );
    const t = setInterval(() => {
      const left = Math.max(
        0,
        Math.floor((pairResult.expires_at - Date.now()) / 1000),
      );
      setCountdown(left);
      if (left <= 0) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [pairResult]);

  const openPairDialog = async () => {
    setPairResult(null);
    setPairOwner('self');
    setPairOpen(true);
    if (isAdmin) {
      try {
        const data = await api.get<{
          ok: boolean;
          users: Array<{ id: string; username: string; display_name?: string }>;
          total: number;
        }>('/api/admin/users');
        setUsers(
          (data.users ?? []).map((u) => ({
            id: u.id,
            username: u.username,
            display_name: u.display_name || u.username,
          })),
        );
      } catch {
        setUsers([]);
      }
    }
  };

  const generatePairCode = async () => {
    setPairing(true);
    try {
      const body =
        isAdmin && pairOwner !== 'self' ? { owner_user_id: pairOwner } : {};
      const data = await api.post<{
        ok: boolean;
        code: string;
        ttl_seconds: number;
        expires_at: number;
        owner_username: string;
      }>('/api/devices/pairing-code', body);
      setPairResult({
        code: data.code,
        ttl_seconds: data.ttl_seconds,
        expires_at: data.expires_at,
        owner_username: data.owner_username,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成配对码失败');
    } finally {
      setPairing(false);
    }
  };

  const copyCode = async () => {
    if (!pairResult) return;
    try {
      await navigator.clipboard.writeText(pairResult.code);
      toast.success('配对码已复制');
    } catch {
      toast.error('复制失败，请手动记录');
    }
  };

  const toggleShell = async (device: DeviceRow, enabled: boolean) => {
    try {
      await api.patch(`/api/devices/${device.id}`, { shell_enabled: enabled });
      toast.success(
        enabled
          ? '已开启 shell 能力（请通知员工重启 Runner 生效）'
          : '已关闭 shell 能力',
      );
      loadDevices();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const setConfirmMode = async (device: DeviceRow, mode: number) => {
    try {
      await api.patch(`/api/devices/${device.id}`, { confirm_mode: mode });
      toast.success(
        CONFIRM_MODE_LABEL[mode].name + '：' + CONFIRM_MODE_LABEL[mode].hint,
      );
      loadDevices();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const doRemoveDevice = async () => {
    if (!removeDevice) return;
    try {
      await api.delete(`/api/devices/${removeDevice.id}`);
      toast.success(`设备「${removeDevice.name}」已解绑`);
      setRemoveDevice(null);
      loadDevices();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解绑失败');
    }
  };

  const openTaskDialog = (device: DeviceRow) => {
    setTaskDevice(device);
    setTaskType(device.shell_enabled === 1 && isAdmin ? 'shell' : 'screenshot');
    setTaskPayload({});
  };

  const submitTask = async () => {
    if (!taskDevice) return;
    if (taskType === 'shell' && !taskPayload.cmd) {
      toast.error('请输入 shell 命令');
      return;
    }
    if (taskType === 'file_write' && (!taskPayload.path || !taskPayload.text)) {
      toast.error('文件路径和内容必填');
      return;
    }
    let payload: Record<string, unknown> = {};
    if (taskType === 'file_write')
      payload = { path: taskPayload.path, text: taskPayload.text };
    if (taskType === 'gui_click') {
      payload = {
        x: Number(taskPayload.x) || 0,
        y: Number(taskPayload.y) || 0,
      };
      if (taskPayload.window) payload.window = taskPayload.window;
      if (taskPayload.description)
        payload.description = taskPayload.description;
    }
    if (taskType === 'shell') payload = { cmd: taskPayload.cmd };
    setSubmitting(true);
    try {
      const data = await api.post<{
        ok: boolean;
        delivered: boolean;
        status: string;
        task_id: string;
      }>(
        '/api/devices/tasks',
        { device_id: taskDevice.id, request_type: taskType, payload },
        15_000,
      );
      toast.success(
        data.delivered
          ? `任务已下发执行（${data.task_id.slice(0, 8)}…）`
          : `设备离线，任务已排队（${data.task_id.slice(0, 8)}…）`,
      );
      setTaskDevice(null);
      loadDevices();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '任务下发失败');
    } finally {
      setSubmitting(false);
    }
  };

  const openHistory = async (device: DeviceRow) => {
    setHistoryDevice(device);
    setHistoryTasks([]);
    setHistoryLoading(true);
    try {
      const data = await api.get<{ ok: boolean; tasks: TaskRow[] }>(
        `/api/devices/${device.id}/tasks?limit=50`,
      );
      setHistoryTasks(data.tasks ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载任务记录失败');
    } finally {
      setHistoryLoading(false);
    }
  };

  const cancelTask = async (taskId: string) => {
    try {
      await api.post(`/api/devices/tasks/${taskId}/cancel`);
      toast.success('任务已取消');
      if (historyDevice) openHistory(historyDevice);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取消失败');
    }
  };

  const taskPayloadPreview = (payload: string) => {
    try {
      const p = JSON.parse(payload) as Record<string, unknown>;
      const keys = Object.keys(p);
      if (!keys.length) return '无参数';
      return keys
        .map(
          (k) =>
            `${k}=${typeof p[k] === 'string' && p[k]!.length > 40 ? `${String(p[k]).slice(0, 40)}…` : String(p[k])}`,
        )
        .join('，');
    } catch {
      return payload.slice(0, 60);
    }
  };

  const showTaskResult = (task: TaskRow) => {
    if (!task.result) return null;
    try {
      const r = JSON.parse(task.result) as Record<string, unknown>;
      if (r.error)
        return (
          <span className="text-red-600">{String(r.error).slice(0, 120)}</span>
        );
      const out = r.output;
      if (out && typeof out === 'object') {
        const o = out as Record<string, unknown>;
        const s = String(o.summary ?? JSON.stringify(o)).slice(0, 120);
        // 截图任务：结果内含 base64，直接渲染缩略图
        const b64 = typeof o.image_base64 === 'string' ? o.image_base64 : '';
        const mime = typeof o.mime === 'string' ? o.mime : 'image/png';
        return (
          <div className="space-y-1.5">
            {b64 && (
              <img
                src={`data:${mime};base64,${b64}`}
                alt={String(o.summary ?? '截图结果').slice(0, 40)}
                className="max-h-56 max-w-full rounded-md border border-gray-200"
              />
            )}
            <span className="block text-gray-600">{s}</span>
          </div>
        );
      }
      return (
        <span className="text-gray-600">{String(out ?? '').slice(0, 120)}</span>
      );
    } catch {
      return <span className="text-gray-600">{task.result.slice(0, 120)}</span>;
    }
  };

  return (
    <div className="p-4 space-y-4">
      <PageHeader
        title="设备与执行节点"
        subtitle="员工电脑 Runner 的云端控制面：绑定 / 在线状态 / 任务下发；设备能力作为数字员工可调用的执行资源"
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={loadDevices}>
              <RefreshCw className="w-4 h-4 mr-1.5" /> 刷新
            </Button>
            <Button size="sm" onClick={openPairDialog}>
              <KeyRound className="w-4 h-4 mr-1.5" /> 生成配对码
            </Button>
          </div>
        }
      />

      {loading && devices.length === 0 ? (
        <div className="text-muted-foreground text-sm py-10 text-center">
          加载中…
        </div>
      ) : error && devices.length === 0 ? (
        <EmptyState title="加载失败" description={error} icon={Cpu} />
      ) : devices.length === 0 ? (
        <EmptyState
          title="暂无设备"
          description="点击右上角「生成配对码」，让员工在电脑上运行 Runner 输入配对码完成绑定"
          icon={Cpu}
        />
      ) : (
        <div className="space-y-3">
          {devices.map((d) => (
            <div key={d.id} className="border rounded-lg bg-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{d.name}</span>
                    {d.status === 'online' ? (
                      <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200">
                        <Wifi className="w-3 h-3 mr-1" /> 在线
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-gray-500">
                        <WifiOff className="w-3 h-3 mr-1" /> 离线
                      </Badge>
                    )}
                    {isAdmin && (
                      <Badge variant="outline">
                        {d.owner_username ?? d.owner_user_id.slice(0, 8)}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    ID: <span className="font-mono">{d.id}</span> · 最后在线{' '}
                    {fmtRelative(d.last_seen_at)} · 配对于{' '}
                    {fmtTime(d.paired_at)}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openTaskDialog(d)}
                  >
                    <CloudDownload className="w-4 h-4 mr-1.5" /> 下发任务
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openHistory(d)}
                  >
                    <History className="w-4 h-4 mr-1.5" /> 任务记录
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-500 hover:text-red-600"
                    onClick={() => setRemoveDevice(d)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              <div className="flex items-center gap-3 flex-wrap text-sm">
                <span className="text-muted-foreground text-xs">能力：</span>
                {(d.capability ?? []).map((cap) => {
                  const meta = ACTION_LABEL[cap] ?? { icon: Cpu };
                  const Icon = meta.icon;
                  return (
                    <Badge key={cap} variant="outline">
                      <Icon className="w-3 h-3 mr-1" />
                      {TASK_LABEL[cap] ?? cap}
                      {cap === 'shell'
                        ? d.shell_enabled === 1
                          ? '·已启用'
                          : '·未启用'
                        : ''}
                    </Badge>
                  );
                })}
              </div>

              <div className="flex items-center gap-5 text-sm border-t pt-3">
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  shell 能力
                  <Switch
                    checked={d.shell_enabled === 1}
                    disabled={!isAdmin}
                    onCheckedChange={(v) => toggleShell(d, v)}
                  />
                  <span className={isAdmin ? '' : 'text-gray-400'}>
                    {isAdmin ? '仅管理员可开' : '仅管理员可开'}
                  </span>
                </label>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  本机执行确认
                  <Select
                    value={String(d.confirm_mode ?? 0)}
                    onValueChange={(v) => setConfirmMode(d, Number(v))}
                  >
                    <SelectTrigger className="h-8 w-[132px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 1, 2].map((m) => (
                        <SelectItem key={m} value={String(m)}>
                          {CONFIRM_MODE_LABEL[m].name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span
                    className="text-gray-400 max-w-[260px] truncate"
                    title={CONFIRM_MODE_LABEL[d.confirm_mode ?? 0].hint}
                  >
                    {CONFIRM_MODE_LABEL[d.confirm_mode ?? 0].hint}
                  </span>
                </label>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 数字员工/自动化的设备授权（§3.5 / §4.7 真实后端优先） */}
      <div className="space-y-3">
        {grantState === 'demo' && (
          <DemoModeNotice
            onExit={() => {
              exitDemoMode();
              void refreshGrants();
            }}
          />
        )}
        {grantState === 'real' && demoRequested && (
          <DemoModeNotice
            message="示例模式已开启，但后端实时数据可用，已优先展示真实数据"
            onExit={() => {
              exitDemoMode();
              void refreshGrants();
            }}
          />
        )}
        {grantState === 'error' && (
          <DataErrorNotice
            reason={grantError}
            busy={grantRefreshing}
            onRetry={() => void refreshGrants()}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">
            数字员工 / 自动化的设备授权
          </h2>
          {grantState === 'real' ? (
            <Badge
              variant="outline"
              className="border-emerald-200 bg-emerald-50 text-[10px] font-semibold text-emerald-700"
            >
              已接入真实后端数据
            </Badge>
          ) : grantState === 'demo' ? (
            <Badge
              variant="outline"
              className="border-amber-200 bg-amber-50 text-[10px] font-semibold text-amber-700"
              title="显式示例模式（?demo=1 或 localStorage demo-mode=1）"
            >
              示例数据
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="border-rose-200 bg-rose-50 text-[10px] font-semibold text-rose-700"
              title={grantError || undefined}
            >
              数据不可用
            </Badge>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-muted-foreground"
            onClick={() => void loadGrants()}
          >
            <RefreshCw className="mr-1 size-3" /> 刷新授权
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            生效 {grantStats.active} · 待审批 {grantStats.pending} · 高风险{' '}
            {grantStats.highRisk}
          </span>
        </div>
        <div className="overflow-hidden rounded-lg border bg-card">
          <ul className="divide-y divide-border/60">
            {grantRows.map((grant) => (
              <li
                key={grant.id}
                className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{grant.principal}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {grant.principalType}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      → {grant.device}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {grant.scope.map((scope) => (
                      <span
                        key={scope}
                        className="rounded bg-secondary px-1.5 py-0.5"
                      >
                        {scope}
                      </span>
                    ))}
                    <span
                      className={
                        grant.risk === '高'
                          ? 'text-red-600'
                          : grant.risk === '中'
                            ? 'text-amber-600'
                            : 'text-emerald-600'
                      }
                    >
                      风险：{grant.risk}
                    </span>
                    {grant.note && (
                      <span className="truncate">{grant.note}</span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge
                    variant="outline"
                    className={
                      grant.state === '生效中'
                        ? 'border-emerald-300 text-emerald-700'
                        : grant.state === '待审批'
                          ? 'border-amber-300 text-amber-700'
                          : 'border-gray-300 text-gray-500'
                    }
                  >
                    {grant.state}
                  </Badge>
                  {grantState === 'real' && grant.state === '待审批' ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-emerald-300 text-emerald-700"
                        disabled={!isAdmin || grantBusy}
                        title={
                          isAdmin
                            ? '批准后授权生效（不能批准自己发起的申请）'
                            : '仅管理员可审批授权'
                        }
                        onClick={() => void decideGrant(grant, 'approved')}
                      >
                        批准
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-rose-200 text-rose-600"
                        disabled={!isAdmin || grantBusy}
                        title={
                          isAdmin ? '驳回后授权保持停用' : '仅管理员可审批授权'
                        }
                        onClick={() => void decideGrant(grant, 'rejected')}
                      >
                        驳回
                      </Button>
                    </>
                  ) : grantState === 'real' && grant.state === '生效中' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-rose-200 text-rose-600"
                      disabled={!isAdmin || grantBusy}
                      title={
                        isAdmin
                          ? '停用后主体将失去该设备能力'
                          : '仅管理员可停用授权'
                      }
                      onClick={() => void revokeGrant(grant)}
                    >
                      停用
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled
                      title={
                        grantState !== 'real'
                          ? '前端预览数据不可操作；真实后端数据可用后开放'
                          : undefined
                      }
                    >
                      审批 / 停用
                    </Button>
                  )}
                </div>
              </li>
            ))}
            {/* 空态必须判门控后的 grantRows：判 DEVICE_GRANTS 会在错误态下
                留下一个没有任何文案的空白框（列表已空、原始数组仍有旧行）。
                列表为空时一律给一行文案，保证容器里永远不是空白的。 */}
            {grantRows.length === 0 ? (
              <li className="px-4 py-8 text-center text-xs text-muted-foreground">
                {grantState === 'real'
                  ? '暂无授权记录；可通过 API 为主体申请设备授权（POST /api/business/device-grants）'
                  : '授权数据暂不可用，请点击上方「重试」重新加载'}
              </li>
            ) : null}
          </ul>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck className="size-4 text-emerald-600" />
            高风险能力与确认规则
          </h3>
          <ul className="mt-2.5 space-y-1.5 text-xs leading-5 text-muted-foreground">
            {DEVICE_RISK_RULES.map((rule) => (
              <li key={rule} className="flex gap-1.5">
                <span className="text-primary">·</span>
                {rule}
              </li>
            ))}
          </ul>
          <p className="mt-2.5 rounded-md bg-muted/50 p-2.5 text-[11px] leading-5 text-muted-foreground">
            {DEVICE_AUDIT_NOTE}
          </p>
        </div>
      </div>

      {/* 配对码弹窗 */}
      <Dialog open={pairOpen} onOpenChange={setPairOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>生成设备配对码</DialogTitle>
            <DialogDescription>
              员工在电脑上运行 Runner，输入配对码完成绑定。配对码 5
              分钟有效、单次使用。
            </DialogDescription>
          </DialogHeader>
          {isAdmin && (
            <div className="space-y-1.5">
              <Label>绑定到员工账号</Label>
              <Select value={pairOwner} onValueChange={setPairOwner}>
                <SelectTrigger>
                  <SelectValue placeholder="选择员工" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="self">
                    我自己（{user?.username}）
                  </SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.display_name}（{u.username}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {pairResult ? (
            <div className="space-y-3">
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-center">
                <div className="text-xs text-amber-700 mb-1">
                  绑定给：{pairResult.owner_username} ·{' '}
                  {countdown > 0
                    ? `${countdown} 秒后过期`
                    : '已过期，请重新生成'}
                </div>
                <div className="text-3xl font-mono tracking-[0.3em] font-semibold">
                  {pairResult.code}
                </div>
              </div>
              <Button variant="outline" className="w-full" onClick={copyCode}>
                <Copy className="w-4 h-4 mr-1.5" /> 复制配对码
              </Button>
            </div>
          ) : (
            <DialogFooter>
              <Button onClick={generatePairCode} disabled={pairing}>
                {pairing ? '生成中…' : '生成配对码'}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {/* 下发任务弹窗 */}
      <Dialog
        open={!!taskDevice}
        onOpenChange={(open) => !open && setTaskDevice(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>向下发任务</DialogTitle>
            <DialogDescription>
              {taskDevice?.name}（
              {taskDevice?.status === 'online'
                ? '在线，立即执行'
                : '离线，任务排队'}
              ）
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>任务类型</Label>
              <Select value={taskType} onValueChange={setTaskType}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="screenshot">截图</SelectItem>
                  <SelectItem value="file_write">写文件</SelectItem>
                  <SelectItem value="gui_click">点击/操作窗口</SelectItem>
                  {taskDevice?.shell_enabled === 1 && isAdmin && (
                    <SelectItem value="shell">Shell 命令（管理员）</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>

            {taskType === 'file_write' && (
              <>
                <div className="space-y-1.5">
                  <Label>文件路径</Label>
                  <Input
                    placeholder="如 C:\Users\用户名\Desktop\Sanshi-输出\xxx.txt（建议在 Sanshi-输出 目录内）"
                    value={taskPayload.path ?? ''}
                    onChange={(e) =>
                      setTaskPayload({ ...taskPayload, path: e.target.value })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>文件内容</Label>
                  <Textarea
                    rows={4}
                    value={taskPayload.text ?? ''}
                    onChange={(e) =>
                      setTaskPayload({ ...taskPayload, text: e.target.value })
                    }
                  />
                </div>
              </>
            )}

            {taskType === 'gui_click' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>X 坐标</Label>
                    <Input
                      type="number"
                      value={taskPayload.x ?? ''}
                      onChange={(e) =>
                        setTaskPayload({ ...taskPayload, x: e.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Y 坐标</Label>
                    <Input
                      type="number"
                      value={taskPayload.y ?? ''}
                      onChange={(e) =>
                        setTaskPayload({ ...taskPayload, y: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>窗口名称（可选）</Label>
                  <Input
                    placeholder="如 Notepad、Excel"
                    value={taskPayload.window ?? ''}
                    onChange={(e) =>
                      setTaskPayload({ ...taskPayload, window: e.target.value })
                    }
                  />
                </div>
              </>
            )}

            {taskType === 'shell' && (
              <div className="space-y-1.5">
                <Label>Shell 命令</Label>
                <Textarea
                  rows={3}
                  placeholder="如 powershell -Command Get-Process | Select-Object -First 5"
                  value={taskPayload.cmd ?? ''}
                  onChange={(e) =>
                    setTaskPayload({ ...taskPayload, cmd: e.target.value })
                  }
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button onClick={submitTask} disabled={submitting}>
              {submitting
                ? '下发中…'
                : taskDevice?.status === 'online'
                  ? '下发执行'
                  : '入队（设备上线后执行）'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 任务历史弹窗 */}
      <Dialog
        open={!!historyDevice}
        onOpenChange={(open) => !open && setHistoryDevice(null)}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>任务记录</DialogTitle>
            <DialogDescription>
              {historyDevice?.name} · 最近 50 条
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-96 overflow-y-auto space-y-2">
            {historyLoading ? (
              <div className="text-sm text-muted-foreground py-6 text-center">
                加载中…
              </div>
            ) : historyTasks.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6 text-center">
                暂无任务记录
              </div>
            ) : (
              historyTasks.map((t) => (
                <div key={t.id} className="border rounded-md p-3 text-sm">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      {statusBadge(t.status)}
                      <span className="font-medium">
                        {TASK_LABEL[t.request_type] ?? t.request_type}
                      </span>
                      <span className="text-xs text-muted-foreground font-mono">
                        {t.id.slice(0, 8)}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {fmtTime(t.created_at)} · {t.created_by}
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {taskPayloadPreview(t.payload)}
                  </div>
                  <div className="text-xs mt-1">{showTaskResult(t)}</div>
                  {['queued', 'assigned'].includes(t.status) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="mt-1 text-red-500 h-7"
                      onClick={() => cancelTask(t.id)}
                    >
                      取消任务
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 解绑确认 */}
      <AlertDialog
        open={!!removeDevice}
        onOpenChange={(open) => !open && setRemoveDevice(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              解绑设备「{removeDevice?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              解绑后该设备需重新配对才能使用，未完成任务将标记为取消。确定继续吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={doRemoveDevice}
            >
              确定解绑
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
