/**
 * GLM 席位配额卡（T19⑤）：双进度条（5h/周）+ 百分比 + 刷新 + 非高峰标注 + 预警色。
 * 数据源 GET /api/credits/quota-status（org_owner/admin；403 时整卡不渲染）。
 */
import { useEffect, useState } from 'react';
import { BatteryMedium, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface QuotaWindow {
  limit: number;
  used: number;
  remaining: number;
  percent: number;
  refreshAt: string | null;
}
interface QuotaStatus {
  configured: boolean;
  offPeak: boolean;
  quota: { fiveHour: QuotaWindow; weekly: QuotaWindow; fetchedAt: string } | null;
}

function WindowBar({ label, w }: { label: string; w: QuotaWindow }) {
  const color = w.percent >= 90 ? 'bg-red-500' : w.percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={`font-medium ${w.percent >= 90 ? 'text-red-600' : w.percent >= 80 ? 'text-amber-600' : 'text-foreground'}`}>
          已用 {w.percent}%
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full ${color} transition-all`} style={{ width: `${Math.min(100, w.percent)}%` }} />
      </div>
      <p className="mt-0.5 text-[10px] text-muted-foreground">
        剩余 {w.remaining.toLocaleString()} 积分{w.refreshAt ? ` · ${new Date(w.refreshAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })} 刷新` : ''}
      </p>
    </div>
  );
}

/** 积分中心顶部配额卡（403/加载失败静默隐藏） */
export function QuotaCard() {
  const [status, setStatus] = useState<QuotaStatus | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/credits/quota-status', { headers: { accept: 'application/json' } });
        if (res.status === 403) { setHidden(true); return; }
        setStatus((await res.json()) as QuotaStatus);
      } catch {
        setHidden(true);
      }
    })();
  }, []);

  if (hidden) return null;
  if (!status) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border p-4 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> 配额加载中…
      </div>
    );
  }
  if (!status.configured) {
    return (
      <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
        GLM 团队套餐凭据未配置——管理员可在「发送设置→GLM 配额」填入三件套后启用配额监控。
      </div>
    );
  }
  if (!status.quota) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 text-xs text-amber-700">
        配额查询暂不可用（上游异常），稍后自动恢复。
      </div>
    );
  }
  const { fiveHour, weekly } = status.quota;
  const mostUrgent = Math.max(fiveHour.percent, weekly.percent);
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <BatteryMedium className="size-4 text-primary" />
        <h3 className="flex-1 text-sm font-semibold text-foreground">GLM 席位配额</h3>
        {status.offPeak && (
          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-medium text-sky-700">
            当前非高峰，积分 5 折
          </span>
        )}
      </div>
      {mostUrgent >= 90 && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          ⚠ 配额余量严重不足——高消耗任务建议等待窗口刷新或增购席位。
        </div>
      )}
      <WindowBar label="5 小时窗口" w={fiveHour} />
      <WindowBar label="本周窗口" w={weekly} />
    </div>
  );
}

/** 设置页凭据区（admin：三输入框+保存+测试连接） */
export function QuotaConfigSection() {
  const [apiKey, setApiKey] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [configured, setConfigured] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/credits/admin/quota-config');
        const body = (await res.json()) as { configured?: boolean; organization_id?: string; project_id?: string };
        setConfigured(Boolean(body.configured));
        if (body.organization_id) setOrganizationId(body.organization_id);
        if (body.project_id) setProjectId(body.project_id);
      } catch { /* 静默 */ }
    })();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/credits/admin/quota-config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey, organizationId, projectId }),
      });
      const body = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok && body.ok) {
        toast.success('GLM 凭据已保存（Key 加密落库）');
        setConfigured(true);
        setApiKey('');
      } else {
        toast.error(body.error ?? '保存失败');
      }
    } catch {
      toast.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const testConn = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/credits/admin/quota-config/test', { method: 'POST' });
      const body = (await res.json()) as { ok?: boolean; fiveHour?: QuotaWindow; weekly?: QuotaWindow; error?: string };
      if (body.ok) {
        toast.success(`连接成功：5h 窗口已用 ${body.fiveHour?.percent}%，周窗口已用 ${body.weekly?.percent}%`);
      } else {
        toast.error(body.error ?? '测试失败');
      }
    } catch {
      toast.error('测试失败');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">GLM 团队套餐凭据</h3>
      <p className="text-[11px] leading-4 text-muted-foreground">
        三件套从智谱团队后台「我的套餐」页获取（Key/组织 ID/项目 ID）。保存后 Key 加密落库，任何页面不回传明文。
        {configured && <span className="ml-1 font-medium text-emerald-600">已配置 ✓</span>}
      </p>
      <Input
        type="password"
        placeholder="API Key（团队套餐）"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
      <Input placeholder="组织 ID（Bigmodel-Organization）" value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} />
      <Input placeholder="项目 ID（Bigmodel-Project）" value={projectId} onChange={(e) => setProjectId(e.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={saving || !apiKey || !organizationId || !projectId} onClick={() => void save()}>
          保存
        </Button>
        <Button size="sm" variant="outline" disabled={testing || !configured} onClick={() => void testConn()}>
          测试连接
        </Button>
      </div>
    </div>
  );
}
