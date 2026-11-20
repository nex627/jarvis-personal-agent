/**
 * 应用市场 · 上架管理（平台控制台）。
 *
 * 定位（docs/93 §二，2026-11-19 15:42）：**平台是一个智能应用市场，只负责上架与记账。**
 * 本页就是"上架"那件事的全部入口：
 *   注册 → 签发密钥 → 改资料（名称/入口/白名单）→ 按组织开启/收回 → 停用 → 转交维护人
 *
 * 三条铁律在本页的体现：
 *   ① 一个应用一条记录：slug 全局唯一，重复会被拒（服务端判，不看组织）
 *   ② 归属 = 账号：列表显示维护人，可转交；组织只出现在"启用关系"里
 *   ③ 开启 = 平台动作：这里按组织逐个开/收，组织侧只能申请
 *
 * 记账不在本页：消耗落在调用方组织（ledger.charged_to），看积分流水页。
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Store,
  Users,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  baseAdmin,
  type AppEnable,
  type ConnectedApp,
  type OrgRow,
} from '@/api/console';

function errMsg(e: unknown): string {
  return (e as { message?: string } | null)?.message || '请求失败';
}

const APP_STATUS: Record<string, { text: string; variant: 'success' | 'neutral' | 'error' }> = {
  active: { text: '已上架', variant: 'success' },
  suspended: { text: '已停用', variant: 'error' },
};

const ENABLE_STATUS: Record<string, { text: string; variant: 'success' | 'warning' | 'error' }> = {
  active: { text: '已开启', variant: 'success' },
  pending: { text: '待审批', variant: 'warning' },
  revoked: { text: '已收回', variant: 'error' },
};

export default function ConsoleAppMarketPage() {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // 注册表单
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [entryUrl, setEntryUrl] = useState('');
  const [originAllow, setOriginAllow] = useState('');
  const [creating, setCreating] = useState(false);

  // 一次性密钥
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // 展开的启用关系面板
  const [openId, setOpenId] = useState<string | null>(null);
  const [enables, setEnables] = useState<Record<string, AppEnable[]>>({});
  const [pickedOrg, setPickedOrg] = useState<Record<string, string>>({});

  // 编辑资料（93 号 §四①′）—— 白名单/入口是必须反复改的字段
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEntry, setEditEntry] = useState('');
  const [editOrigins, setEditOrigins] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [appRes, orgRes] = await Promise.all([
        baseAdmin.listConnectedApps(),
        baseAdmin.listOrgs(),
      ]);
      setApps(appRes.items ?? []);
      setOrgs(orgRes.items ?? []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadEnables = useCallback(async (appId: string) => {
    try {
      const res = await baseAdmin.listConnectedAppEnables(appId);
      setEnables((prev) => ({ ...prev, [appId]: res.items ?? [] }));
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  const toggleOpen = async (app: ConnectedApp) => {
    const next = openId === app.id ? null : app.id;
    setEditingId(null);           // 两个面板互斥，否则同一行同时展开两块
    setOpenId(next);
    if (next) await loadEnables(app.id);
  };

  const openEdit = (app: ConnectedApp) => {
    setOpenId(null);
    setEditingId(app.id);
    setEditName(app.name);
    setEditEntry(app.entry_url || '');
    const list = Array.isArray(app.origin_allow) ? app.origin_allow : [];
    setEditOrigins(list.join('\n'));
  };

  const saveEdit = async (app: ConnectedApp) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const origins = editOrigins
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await baseAdmin.updateConnectedApp(app.id, {
        name: editName.trim(),
        entry_url: editEntry.trim(),      // 空串 = 清空，服务端置 null
        origin_allow: origins,
      });
      setNotice(`「${res.app.name}」资料已更新。白名单立即生效，不用重启。`);
      setEditingId(null);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !slug.trim()) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    setOneTimeSecret(null);
    try {
      const origins = originAllow
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await baseAdmin.createConnectedApp({
        name: name.trim(),
        slug: slug.trim(),
        entry_url: entryUrl.trim() || undefined,
        origin_allow: origins,
        kind: 'external',
      });
      setName('');
      setSlug('');
      setEntryUrl('');
      setOriginAllow('');
      setOneTimeSecret(res.app_secret);
      setCopied(false);
      setNotice(`已上架「${res.app.name}」。注意：注册不会自动对任何组织开启。`);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCreating(false);
    }
  };

  const rotate = async (app: ConnectedApp) => {
    if (!window.confirm(`轮换「${app.name}」的密钥？旧密钥会立即失效，接入方必须同步替换。`)) return;
    setBusyId(app.id);
    setError(null);
    setNotice(null);
    try {
      const res = await baseAdmin.rotateConnectedAppSecret(app.id);
      setOneTimeSecret(res.app_secret);
      setCopied(false);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusyId(null);
    }
  };

  const suspend = async (app: ConnectedApp) => {
    if (!window.confirm(`停用「${app.name}」？停用后所有组织的票据都会失效。`)) return;
    setBusyId(app.id);
    setError(null);
    try {
      await baseAdmin.suspendConnectedApp(app.id);
      setNotice(`「${app.name}」已停用`);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusyId(null);
    }
  };

  const setEnable = async (app: ConnectedApp, orgId: string, status: 'active' | 'revoked') => {
    if (!orgId) {
      setError('先选一家组织');
      return;
    }
    setBusyId(app.id);
    setError(null);
    setNotice(null);
    try {
      await baseAdmin.setConnectedAppEnable(app.id, { org_id: orgId, status });
      setNotice(
        status === 'active'
          ? `已对 ${orgId} 开启「${app.name}」`
          : `已收回 ${orgId} 对「${app.name}」的使用权`,
      );
      await loadEnables(app.id);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusyId(null);
    }
  };

  const copySecret = async () => {
    if (!oneTimeSecret) return;
    try {
      await navigator.clipboard.writeText(oneTimeSecret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <PageShell
      title="应用市场"
      subtitle="平台负责上架与记账：应用归开发方账号，能否使用按组织逐个开启。"
    >
      <div className="space-y-4">
        {oneTimeSecret && (
          <Card className="border-amber-500/50">
            <CardContent className="p-4">
              <div className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">请立即保存应用密钥（app_secret）</div>
                  <p className="mt-1 text-[11px] opacity-80">
                    只此一次明文。关闭后拿不到，只能轮换（旧密钥立即失效）。
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded bg-muted/60 px-2 py-1.5 font-mono text-[11px]">
                      {oneTimeSecret}
                    </code>
                    <Button size="sm" variant="outline" onClick={() => void copySecret()}>
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copied ? '已复制' : '复制'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setOneTimeSecret(null)}>
                      我已保存
                    </Button>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px] text-muted-foreground">
            {notice}
          </div>
        )}

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <Plus className="size-4" /> 上架新应用
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void create(e)} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted-foreground">应用名称 *</span>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如：视频工坊"
                    required
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted-foreground">
                    标识 slug *（全局唯一）
                  </span>
                  <Input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="如：video-studio"
                    required
                    pattern="[a-z0-9][a-z0-9-]{1,30}"
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted-foreground">入口地址（可选）</span>
                  <Input
                    value={entryUrl}
                    onChange={(e) => setEntryUrl(e.target.value)}
                    placeholder="https://video.example.com"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted-foreground">
                    来源白名单（跨域域名，逗号分隔）
                  </span>
                  <Input
                    value={originAllow}
                    onChange={(e) => setOriginAllow(e.target.value)}
                    placeholder="https://video.example.com"
                  />
                </label>
              </div>
              <Button type="submit" size="sm" disabled={creating || !name.trim() || !slug.trim()}>
                <Plus className="mr-1 size-3.5" /> {creating ? '上架中…' : '上架并签发密钥'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <Store className="size-4" /> 已上架应用 · {apps.length}
            </CardTitle>
            <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <div className="px-4 py-8 text-center text-[12px] text-muted-foreground">加载中…</div>
            ) : apps.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12px] text-muted-foreground">
                市场上还没有应用。
              </div>
            ) : (
              <div className="divide-y divide-border">
                {apps.map((app) => {
                  const st = APP_STATUS[app.status || ''] ?? {
                    text: app.status || '未知',
                    variant: 'neutral' as const,
                  };
                  const list = enables[app.id] ?? [];
                  // 列表接口自带 enabled_orgs；展开过就用本地最新的，避免数字对不上
                  const activeCount = openId === app.id
                    ? list.filter((e) => e.status === 'active').length
                    : Number(app.enabled_orgs || 0);
                  return (
                    <div key={app.id}>
                      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-medium">{app.name}</span>
                            <Badge variant={st.variant}>{st.text}</Badge>
                            {app.kind === 'internal' && <Badge variant="outline">自研</Badge>}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                            {app.slug} · 维护人 {app.owner_user_id || '平台'}
                            {' · '}
                            {Array.isArray(app.origin_allow) && app.origin_allow.length > 0
                              ? `白名单 ${app.origin_allow.length} 个域`
                              : '白名单空'}
                          </div>
                          {/* 这是最容易漏的一步：上架、开了组织、票据也换了，浏览器还是拦——
                              因为跨域白名单是空的。不显式喊出来，只有接入方报错时才会发现。 */}
                          {app.status !== 'suspended'
                            && (!Array.isArray(app.origin_allow) || app.origin_allow.length === 0) && (
                            <div className="mt-1 flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400">
                              <AlertTriangle className="size-3 shrink-0" />
                              未配跨域白名单，接入方在浏览器里会被拦
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === app.id}
                            onClick={() => (editingId === app.id ? setEditingId(null) : openEdit(app))}
                          >
                            <Pencil className="mr-1 size-3.5" /> 编辑
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === app.id}
                            onClick={() => void toggleOpen(app)}
                          >
                            <Users className="mr-1 size-3.5" />
                            {openId === app.id ? '收起' : '开启给组织'}
                            <span className="ml-1 text-[10px] text-muted-foreground">
                              {activeCount}
                            </span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === app.id}
                            onClick={() => void rotate(app)}
                          >
                            <KeyRound className="mr-1 size-3.5" /> 轮换
                          </Button>
                          {app.status !== 'suspended' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busyId === app.id}
                              onClick={() => void suspend(app)}
                            >
                              <Ban className="mr-1 size-3.5" /> 停用
                            </Button>
                          )}
                        </div>
                      </div>

                      {editingId === app.id && (
                        <div className="border-t border-border bg-muted/20 px-4 py-3">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block">
                              <span className="mb-1 block text-[11px] text-muted-foreground">
                                应用名称
                              </span>
                              <Input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder="如：视频工坊"
                              />
                            </label>
                            <label className="block">
                              <span className="mb-1 block text-[11px] text-muted-foreground">
                                入口地址（可清空）
                              </span>
                              <Input
                                value={editEntry}
                                onChange={(e) => setEditEntry(e.target.value)}
                                placeholder="https://video.example.com"
                              />
                            </label>
                          </div>
                          <label className="mt-3 block">
                            <span className="mb-1 block text-[11px] text-muted-foreground">
                              来源白名单 · 跨域域名，一行一个（只填到域名，不要带路径）
                            </span>
                            <textarea
                              rows={3}
                              value={editOrigins}
                              onChange={(e) => setEditOrigins(e.target.value)}
                              placeholder={'https://video.example.com\nhttp://localhost:3000'}
                              className="w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 font-mono text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            />
                          </label>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              disabled={saving || !editName.trim()}
                              onClick={() => void saveEdit(app)}
                            >
                              {saving ? '保存中…' : '保存'}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={saving}
                              onClick={() => setEditingId(null)}
                            >
                              取消
                            </Button>
                            <span className="text-[10px] text-muted-foreground">
                              保存后立即生效（每次请求都读库，无缓存）。slug 不可改 ——
                              接入方已按它调接口。
                            </span>
                          </div>
                        </div>
                      )}

                      {openId === app.id && (
                        <div className="border-t border-border bg-muted/20 px-4 py-3">
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="block">
                              <span className="mb-1 block text-[11px] text-muted-foreground">
                                选择组织
                              </span>
                              <select
                                className="h-8 min-w-[180px] rounded-md border border-input bg-background px-2 text-[12px]"
                                value={pickedOrg[app.id] || ''}
                                onChange={(e) =>
                                  setPickedOrg((p) => ({ ...p, [app.id]: e.target.value }))
                                }
                              >
                                <option value="">— 选组织 —</option>
                                {orgs.map((o) => (
                                  <option key={o.org_id} value={o.org_id}>
                                    {o.display_name || o.org_id}（{o.org_id}）
                                  </option>
                                ))}
                              </select>
                            </label>
                            <Button
                              size="sm"
                              disabled={busyId === app.id || !pickedOrg[app.id]}
                              onClick={() =>
                                void setEnable(app, pickedOrg[app.id] || '', 'active')
                              }
                            >
                              开启
                            </Button>
                          </div>

                          <div className="mt-3 space-y-1">
                            {list.length === 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                还没有任何组织开启这个应用。组织也可以在市场上自行提交申请。
                              </div>
                            ) : (
                              list.map((e) => {
                                const es = ENABLE_STATUS[e.status] ?? {
                                  text: e.status,
                                  variant: 'warning' as const,
                                };
                                return (
                                  <div
                                    key={e.org_id}
                                    className="flex items-center gap-2 text-[12px]"
                                  >
                                    <span className="font-mono text-[11px]">{e.org_id}</span>
                                    <Badge variant={es.variant}>{es.text}</Badge>
                                    {e.requested_by && (
                                      <span className="text-[10px] text-muted-foreground">
                                        申请：{e.requested_by}
                                      </span>
                                    )}
                                    <div className="ml-auto">
                                      {e.status !== 'revoked' ? (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          disabled={busyId === app.id}
                                          onClick={() => void setEnable(app, e.org_id, 'revoked')}
                                        >
                                          收回
                                        </Button>
                                      ) : (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          disabled={busyId === app.id}
                                          onClick={() => void setEnable(app, e.org_id, 'active')}
                                        >
                                          恢复
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-[14px]">市场口径</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed text-muted-foreground">
              <li>
                应用<strong className="font-medium text-foreground">不归属组织</strong>，归维护人账号；
                同一应用可开给任意多家组织。
              </li>
              <li>
                <strong className="font-medium text-foreground">上架 ≠ 可用</strong>：
                上架只让它出现在市场里，还要在这里按组织开启。
              </li>
              <li>密钥是应用级的，全局一套；轮换后所有接入方都要同步替换。</li>
              <li>
                <strong className="font-medium text-foreground">白名单为空 = 接不上</strong>：
                票据和开启都对，浏览器仍会拦跨域。在「编辑」里补域名，保存即生效。
              </li>
              <li>消耗记在调用方组织账上（谁用谁付），维护人账号不参与记账。</li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
