// 站点设置页签：把站点档案登记清楚。
//
// 档案是全站口径的来源：域名决定上线地址怎么写、主市场决定关键词按哪个市场看、
// GSC 状态决定概览里的点击/展现是真实数据还是「未接入」。
import { useEffect, useState } from 'react';
import { Loader2, Save, Settings2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '../../api/client';
import { apiErrorMessage, parseLanguages } from './shared';
import type { SiteProfile } from './types';

const BASE = '/api/business/website';

/** 站点设置页签入参。 */
export interface SettingsTabProps {
  profile: SiteProfile | null;
  loading: boolean;
  /** 保存成功后刷新概览（站点条与 KPI 依赖档案）。 */
  onSaved: () => Promise<void>;
}

/** 表单模型：全部用字符串，避免受控/非受控切换。 */
interface ProfileForm {
  domain: string;
  brand_name: string;
  platform: string;
  primary_market: string;
  /** 表单里用逗号分隔展示；提交时再转成 string[]。 */
  languages: string;
  launch_status: string;
  sitemap_url: string;
  gsc_status: string;
  ga4_status: string;
  notes: string;
}

/** 档案 → 表单。 */
function toForm(profile: SiteProfile | null): ProfileForm {
  return {
    domain: profile?.domain ?? '',
    brand_name: profile?.brand_name ?? '',
    platform: profile?.platform ?? 'unknown',
    primary_market: profile?.primary_market ?? '',
    languages: parseLanguages(profile?.languages).join(', '),
    launch_status: profile?.launch_status ?? 'planning',
    sitemap_url: profile?.sitemap_url ?? '',
    gsc_status: profile?.gsc_status ?? 'not_connected',
    ga4_status: profile?.ga4_status ?? 'not_connected',
    notes: profile?.notes ?? '',
  };
}

export function SettingsTab({ profile, loading, onSaved }: SettingsTabProps) {
  const [form, setForm] = useState<ProfileForm>(toForm(profile));
  const [saving, setSaving] = useState(false);
  /** 本页自行拉取的档案：比概览里的副本更新，保存后清空以回落到概览数据。 */
  const [fresh, setFresh] = useState<SiteProfile | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .get<{ profile: SiteProfile | null }>(`${BASE}/profile`)
      .then((data) => {
        if (!cancelled) setFresh(data.profile ?? null);
      })
      .catch(() => {
        // 概览已带档案副本，单独取失败不阻塞表单。
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 档案在父层刷新后同步到表单（例如刚保存完或切回页签）。
  useEffect(() => {
    setForm(toForm(fresh ?? profile));
  }, [fresh, profile]);

  const update = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    if (form.domain.trim()) {
      try {
        const parsed = new URL(
          form.domain.trim().startsWith('http') ? form.domain.trim() : `https://${form.domain.trim()}`,
        );
        if (!parsed.hostname.includes('.')) {
          toast.error('域名格式看起来不对，请填如 www.example.com');
          return;
        }
      } catch {
        toast.error('域名格式看起来不对，请填如 www.example.com');
        return;
      }
    }

    setSaving(true);
    try {
      await api.put(`${BASE}/profile`, {
        domain: form.domain.trim() || null,
        brand_name: form.brand_name.trim() || null,
        platform: form.platform,
        primary_market: form.primary_market.trim() || null,
        // 后端存 JSON 数组文本，这里直接传 string[]
        languages: form.languages
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
        launch_status: form.launch_status,
        sitemap_url: form.sitemap_url.trim() || null,
        gsc_status: form.gsc_status,
        ga4_status: form.ga4_status,
        notes: form.notes.trim() || null,
      });
      toast.success('站点档案已保存');
      setFresh(null);
      await onSaved();
    } catch (err) {
      toast.error(apiErrorMessage(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在读取站点档案…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border bg-card">
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <Settings2 className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">站点档案</h3>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {profile ? '已建档，修改后记得保存' : '尚未建档'}
          </span>
        </div>
        <div className="grid gap-3 px-4 py-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-domain">
              域名
            </label>
            <Input
              id="site-domain"
              placeholder="www.example.com"
              value={form.domain}
              onChange={(event) => update('domain', event.target.value)}
            />
            <p className="mt-1 text-[10px] text-muted-foreground">
              只填域名，不带路径；用于拼接上线地址与 sitemap。
            </p>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-brand">
              品牌名
            </label>
            <Input
              id="site-brand"
              placeholder="如 ACME Flange"
              value={form.brand_name}
              onChange={(event) => update('brand_name', event.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-platform">
              建站平台
            </label>
            <select
              id="site-platform"
              className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
              value={form.platform}
              onChange={(event) => update('platform', event.target.value)}
            >
              <option value="wordpress">WordPress</option>
              <option value="shopify">Shopify</option>
              <option value="custom">自建站</option>
              <option value="unknown">未确认</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-market">
              主市场
            </label>
            <Input
              id="site-market"
              placeholder="如 美国 / 德国 / 俄罗斯"
              value={form.primary_market}
              onChange={(event) => update('primary_market', event.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-languages">
              语言
            </label>
            <Input
              id="site-languages"
              placeholder="en, de, ru"
              value={form.languages}
              onChange={(event) => update('languages', event.target.value)}
            />
            <p className="mt-1 text-[10px] text-muted-foreground">多个语言用逗号分隔。</p>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-status">
              上线状态
            </label>
            <select
              id="site-status"
              className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
              value={form.launch_status}
              onChange={(event) => update('launch_status', event.target.value)}
            >
              <option value="planning">规划中</option>
              <option value="building">建设中</option>
              <option value="live">已上线</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-sitemap">
              Sitemap 地址
            </label>
            <Input
              id="site-sitemap"
              placeholder="https://www.example.com/sitemap.xml"
              value={form.sitemap_url}
              onChange={(event) => update('sitemap_url', event.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-gsc">
              Search Console
            </label>
            <select
              id="site-gsc"
              className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
              value={form.gsc_status}
              onChange={(event) => update('gsc_status', event.target.value)}
            >
              <option value="not_connected">未接入</option>
              <option value="connected">已接入</option>
              <option value="imported">CSV 导入</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-ga4">
              GA4
            </label>
            <select
              id="site-ga4"
              className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
              value={form.ga4_status}
              onChange={(event) => update('ga4_status', event.target.value)}
            >
              <option value="not_connected">未接入</option>
              <option value="connected">已接入</option>
              <option value="imported">CSV 导入</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="site-note">
              备注
            </label>
            <Textarea
              id="site-note"
              rows={3}
              placeholder="如：主推法兰与管件，客户以欧美批发商为主；站点由外包建站，改动需提前排期。"
              value={form.notes}
              onChange={(event) => update('notes', event.target.value)}
            />
          </div>
        </div>
        <div className="flex items-center justify-between border-t px-4 py-3">
          <p className="text-[11px] text-muted-foreground">
            GSC 未接入前，排名/点击/展现靠关键词页的 CSV 导入或手填。
          </p>
          <Button disabled={saving} onClick={() => void save()}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            保存档案
          </Button>
        </div>
      </div>

      <p className="rounded-lg border border-dashed px-3 py-2 text-[11px] leading-4 text-muted-foreground">
        这里只登记站点身份与数据源状态，不做建站操作。页面结构、模板与发布由建站专家给出方案后，
        在站点后台执行；本页负责记录结果并跟踪效果。
      </p>
    </div>
  );
}
