/**
 * 客户开户向导（O4）：三步完成 建账号 → 开组织 → 发放赠送。
 * 一步提交，后端幂等（同一次提交重复点击不会重复建号）。
 */
import { useMemo, useState } from 'react';
import { ArrowRight, Copy, Check, Loader2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { orgsAdminApi } from '../../api/org';

const PLAN_OPTIONS = [
  { key: 'standard' as const, label: '标准版', price: 4980, seats: 1, gift: 3000, months: 1 },
  { key: 'upgrade' as const, label: '升级版', price: 9980, seats: 3, gift: 27000, months: 3 },
  { key: 'flagship' as const, label: '旗舰版', price: 19800, seats: 5, gift: 45000, months: 3 },
];

function genPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function plusYears(dateStr: string, years: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

export function OnboardWizard({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<null | {
    orgName: string;
    username: string;
    password: string;
    plan: string;
    seats: number;
    validTo: string;
    giftCredits: number;
    onboardId: string;
  }>(null);
  const [copied, setCopied] = useState(false);

  const [orgName, setOrgName] = useState('');
  const [industry, setIndustry] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState(genPassword());
  const [displayName, setDisplayName] = useState('');
  const [contact, setContact] = useState('');
  const [notes, setNotes] = useState('');

  const [plan, setPlan] = useState<'standard' | 'upgrade' | 'flagship'>('standard');
  const [startDate, setStartDate] = useState(todayIso());
  const [endDate, setEndDate] = useState(plusYears(todayIso(), 1));
  const [targetSeats, setTargetSeats] = useState(1);
  const [planPreview, setPlanPreview] = useState<null | {
    recommended: { action: string; plan: string; seats: number; cost: number; label: string };
    paths: Array<{ action: string; seats: number; cost: number; label: string }>;
  }>(null);

  const [idempotencyKey] = useState(() => `ob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const planMeta = useMemo(
    () => PLAN_OPTIONS.find((p) => p.key === plan)!,
    [plan],
  );

  const previewSeats = async (nextPlan: typeof plan, target: number) => {
    try {
      const r = await orgsAdminApi.seatPlan({
        plan: nextPlan,
        targetSeats: Math.max(target, PLAN_OPTIONS.find((p) => p.key === nextPlan)!.seats),
      });
      setPlanPreview({ recommended: r.recommended, paths: r.paths });
    } catch {
      setPlanPreview(null);
    }
  };

  const reset = () => {
    setStep(1);
    setOrgName('');
    setIndustry('');
    setUsername('');
    setPassword(genPassword());
    setDisplayName('');
    setContact('');
    setNotes('');
    setPlan('standard');
    setStartDate(todayIso());
    setEndDate(plusYears(todayIso(), 1));
    setTargetSeats(1);
    setPlanPreview(null);
    setResult(null);
    setCopied(false);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await orgsAdminApi.onboard({
        idempotencyKey,
        orgName: orgName.trim(),
        industry: industry.trim() || undefined,
        username: username.trim(),
        password,
        displayName: displayName.trim() || orgName.trim(),
        phone: contact.trim() || undefined,
        notes: notes.trim() || undefined,
        plan,
        validFrom: `${startDate}T00:00:00.000Z`,
        validTo: `${endDate}T00:00:00.000Z`,
        extraSeats: Math.max(0, targetSeats - planMeta.seats),
      });
      setResult(r.result);
      setStep(4);
      onDone();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '开户失败');
    } finally {
      setBusy(false);
    }
  };

  const copyResult = async () => {
    if (!result) return;
    const text = [
      `客户：${result.orgName}`,
      `登录账号：${result.username}`,
      `初始密码：${result.password}`,
      `版本：${PLAN_OPTIONS.find((p) => p.key === result.plan)?.label ?? result.plan}（${result.seats} 席）`,
      `到期日：${result.validTo.slice(0, 10)}`,
      `赠送积分：${result.giftCredits}`,
      `开户单号：${result.onboardId}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success('已复制开户信息');
    } catch {
      toast.error('复制失败，请手动选择文本');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          onClose();
          reset();
        }
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-4 w-4" />
            给客户开户
            <span className="text-xs font-normal text-muted-foreground">
              第 {Math.min(step, 3)} / 3 步
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* 步骤条 */}
        {step <= 3 && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {['客户与主账号', '档位与席位', '确认与开通'].map((label, i) => (
              <span
                key={label}
                className={`rounded px-2 py-1 ${
                  step === i + 1
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted'
                }`}
              >
                {i + 1}. {label}
              </span>
            ))}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>公司名称 *</Label>
                <Input
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="如：宁波某某进出口有限公司"
                />
              </div>
              <div className="space-y-1">
                <Label>行业</Label>
                <Input
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  placeholder="如：五金工具出口"
                />
              </div>
              <div className="space-y-1">
                <Label>登录用户名 *</Label>
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="英文/数字，3-32 位"
                />
              </div>
              <div className="space-y-1">
                <Label>初始密码 *（可一键换）</Label>
                <div className="flex gap-1">
                  <Input value={password} onChange={(e) => setPassword(e.target.value)} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPassword(genPassword())}
                  >
                    换一个
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  客户首次登录会强制改密；密码只在结果页显示一次
                </p>
              </div>
              <div className="space-y-1">
                <Label>管理员显示名</Label>
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="默认同公司名称"
                />
              </div>
              <div className="space-y-1">
                <Label>联系方式</Label>
                <Input
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="手机或邮箱"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>备注（销售/合同号）</Label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="如：张三介绍，合同号 HT-2026-001"
              />
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              {PLAN_OPTIONS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => {
                    setPlan(p.key);
                    setTargetSeats(p.seats);
                    void previewSeats(p.key, p.seats);
                  }}
                  className={`rounded-lg border p-3 text-left text-sm transition-colors ${
                    plan === p.key
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:bg-muted'
                  }`}
                >
                  <div className="font-medium">{p.label}</div>
                  <div className="text-xs text-muted-foreground">¥{p.price}/年 · {p.seats} 席</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    赠 {p.months} 个月 · {p.gift} 积分
                  </div>
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>开通日</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setEndDate(plusYears(e.target.value, 1));
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label>到期日</Label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>目标席位数</Label>
                <Input
                  type="number"
                  min={planMeta.seats}
                  max={12}
                  value={targetSeats}
                  onChange={(e) => {
                    const v = Number(e.target.value) || planMeta.seats;
                    setTargetSeats(v);
                    void previewSeats(plan, v);
                  }}
                />
              </div>
            </div>

            {planPreview && planPreview.paths.length > 1 && (
              <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <div className="mb-1 font-medium text-foreground">
                  系统建议：{planPreview.recommended.label}（¥{planPreview.recommended.cost}）
                </div>
                {planPreview.paths.map((p, i) => (
                  <div key={i} className="text-muted-foreground">
                    · {p.label}：¥{p.cost}
                    {p.cost === planPreview.recommended.cost ? ' ← 推荐' : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-2 text-sm">
            <Row label="公司名称" value={orgName} />
            <Row label="登录账号" value={username} />
            <Row label="版本" value={`${planMeta.label}（¥${planMeta.price}/年）`} />
            <Row label="席位" value={`${targetSeats} 席`} />
            <Row label="有效期" value={`${startDate} ~ ${endDate}`} />
            <Row
              label="本次赠送"
              value={`${planMeta.gift + Math.max(0, targetSeats - planMeta.seats) * 3000 * planMeta.months} 积分`}
            />
            <Row label="应收金额" value={`¥${planMeta.price + Math.max(0, targetSeats - planMeta.seats) * 4980}`} />
            <p className="pt-2 text-xs text-muted-foreground">
              说明：年费含软件使用权 + 赠送额度；超出部分由客户按积分充值。赠送额度在有效期内未用完不结转。
            </p>
          </div>
        )}

        {step === 4 && result && (
          <div className="space-y-3">
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
              开户成功，请把下面的信息发给客户（密码只显示这一次）
            </div>
            <div className="space-y-1 rounded-lg border border-border p-3 text-sm">
              <Row label="公司" value={result.orgName} />
              <Row label="账号" value={result.username} />
              <Row label="初始密码" value={result.password} mono />
              <Row label="版本 / 席位" value={`${PLAN_OPTIONS.find((p) => p.key === result.plan)?.label} / ${result.seats} 席`} />
              <Row label="到期日" value={result.validTo.slice(0, 10)} />
              <Row label="赠送积分" value={String(result.giftCredits)} />
              <Row label="开户单号" value={result.onboardId} mono />
            </div>
            <Button variant="outline" size="sm" onClick={() => void copyResult()}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              复制给客户
            </Button>
          </div>
        )}

        <div className="flex justify-between pt-2">
          <div>
            {step > 1 && step <= 3 && (
              <Button variant="ghost" size="sm" onClick={() => setStep(step - 1)}>
                上一步
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              {step === 4 ? '关闭' : '取消'}
            </Button>
            {step < 3 && (
              <Button
                size="sm"
                disabled={
                  (step === 1 && (!orgName.trim() || !username.trim() || !password)) ||
                  (step === 2 && !endDate)
                }
                onClick={() => {
                  if (step === 1) {
                    void previewSeats(plan, targetSeats);
                  }
                  setStep(step + 1);
                }}
              >
                下一步
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
            {step === 3 && (
              <Button size="sm" disabled={busy} onClick={() => void submit()}>
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                确认开户
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Row({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className={`text-right ${mono ? 'font-mono' : ''}`}>{value || '—'}</span>
    </div>
  );
}
