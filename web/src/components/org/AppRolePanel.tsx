/**
 * 应用角色（66 号 §十四 · 授予段）
 *
 * 这一屏只做一件事：**谁在这个应用里是什么角色、看多大范围**。
 * 身份对应（底座用户 ↔ 业务系统账号）不在这里 —— 由服务端按邮箱自动完成，
 * 页面只显示"已就绪 / 缺邮箱 / 邮箱对不上"三种状态（用户 11-18 14:41 的口径：
 * 不该让人从前台去配账号关系，只配权限）。
 *
 * 三个刻意的取舍：
 *   · 角色是**勾选即生效**的开关，不是表单 + 保存按钮 —— 权限变动应该一眼看到结果；
 *   · 团队只填数字 ID，引用格式（crm.team:1）由服务端按 connector 拼，前端不认厂商表名；
 *   · 「全组织」必须写理由：能看全公司数据这件事，事后必须能回答"谁批的、为什么"。
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';

import { apiFetch } from '@/api/client';
import { getActiveOrg } from '@/api/activeOrg';
import {
  permApi,
  fetchOrgScope,
  type OrgScopeResult,
  type PermApiError,
  type PermMember,
  type PermMembersResult,
  type Scope,
} from '@/api/perm';

type AppItem = { app_key: string; title: string; status?: string };

const SCOPE_LABEL: Record<Scope, string> = { self: '仅自己', team: '团队', all: '全组织' };
const ORG_ROLE: Record<string, string> = { owner: '群主', admin: '管理员', member: '成员', viewer: '只读' };

const teamIds = (refs: string[]) => refs.map((r) => String(r).split(':').pop() || '').filter(Boolean);

export function AppRolePanel() {
  const org = getActiveOrg();
  const [apps, setApps] = useState<AppItem[]>([]);
  const [appKey, setAppKey] = useState('');
  const [data, setData] = useState<PermMembersResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [emailFor, setEmailFor] = useState<string | null>(null);
  const [emailDraft, setEmailDraft] = useState('');
  const [ovFor, setOvFor] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [teamDraft, setTeamDraft] = useState<Record<string, string>>({});

  // 组织业务域（73 号）：它是硬边界，不是权限。这里只显示，不给改 ——
  // 改绑定等于改数据归属，只走平台运营的运维接口。
  const [bizScope, setBizScope] = useState<OrgScopeResult | null>(null);
  useEffect(() => {
    if (!org) return;
    void (async () => {
      try { setBizScope(await fetchOrgScope(org)); } catch { setBizScope(null); }
    })();
  }, [org]);

  // 应用清单：只列已上架的（没上架的应用配了权限也没人能用）
  useEffect(() => {
    void (async () => {
      try {
        const r = await apiFetch<{ apps: AppItem[] }>('/base-sdk/v1/app/factory/apps');
        const list = (r.apps || []).map((a) => ({ app_key: a.app_key, title: a.title, status: a.status }));
        setApps(list);
        if (list.length) setAppKey((k) => k || list[0].app_key);
      } catch {
        setErr('读取应用清单失败');
        setLoading(false);
      }
    })();
  }, []);

  const load = useCallback(async () => {
    if (!org || !appKey) { setLoading(false); return; }
    setLoading(true);
    try {
      const r = await permApi.members(org, appKey);
      setData(r);
      setTeamDraft(Object.fromEntries(r.items.map((m) => [m.user_id, teamIds(m.teams).join(',')])));
      setErr(null);
    } catch (e) {
      setErr((e as PermApiError)?.message || '读取应用角色失败');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [org, appKey]);

  useEffect(() => { void load(); }, [load]);

  const act = async (tag: string, fn: () => Promise<string | null>) => {
    setBusy(tag);
    setErr(null);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      await load();
    } catch (e) {
      setErr((e as PermApiError)?.message || '操作失败');
    } finally {
      setBusy(null);
    }
  };

  const toggleRole = (m: PermMember, key: string) => {
    const next = m.roles.includes(key) ? m.roles.filter((r) => r !== key) : [...m.roles, key];
    void act(m.user_id, async () => {
      await permApi.grant(org as string, appKey, m.user_id, next, teamIds(m.teams));
      return null;
    });
  };

  const saveTeams = (m: PermMember) => {
    const ids = (teamDraft[m.user_id] || '')
      .split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.join(',') === teamIds(m.teams).join(',')) return;
    void act(`team:${m.user_id}`, async () => {
      await permApi.grant(org as string, appKey, m.user_id, m.roles, ids);
      return '团队已更新';
    });
  };

  const submitOverride = (m: PermMember, granted: boolean) => {
    void act(`ov:${m.user_id}`, async () => {
      await permApi.override(org as string, appKey, m.user_id, granted, granted ? reason : '');
      setOvFor(null);
      setReason('');
      return granted ? '已授权全组织范围' : '已收回全组织范围';
    });
  };

  const submitEmail = (m: PermMember) => {
    const email = emailDraft.trim();
    void act(`email:${m.user_id}`, async () => {
      await permApi.setEmail(org as string, m.user_id, email);
      // 补完邮箱立刻重试一次自动匹配 —— 否则用户要等到"下次登录"才生效，
      // 会以为按钮没起作用（这也是系统自动匹配的第二个触发点）
      const r = await permApi.auto(org as string);
      setEmailFor(null);
      setEmailDraft('');
      return `邮箱已保存；自动匹配：命中 ${r.matched.length} 人，未命中 ${r.unmatched.length} 人`;
    });
  };

  const policy = data?.policy;
  const supportsTeam = Boolean(policy?.roles.some((r) => r.scope === 'team'));

  return (
    <div className="space-y-3">
      {(err || notice) && (
        <div className={`rounded-lg border px-3 py-2 text-[12px] ${
          err ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'border-success/30 bg-success-bg text-success'
        }`}>
          {err || notice}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {apps.map((a) => (
            <button
              key={a.app_key}
              type="button"
              onClick={() => setAppKey(a.app_key)}
              className={`rounded-lg px-3 py-1.5 text-[12px] transition-colors ${
                appKey === a.app_key ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {a.title || a.app_key}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          {data && (
            <span>
              身份就绪 {data.stats.identified}/{data.stats.total} · 已授予 {data.stats.granted} 人
            </span>
          )}
          <button
            type="button"
            disabled={busy !== null || !appKey}
            onClick={() => void act('auto', async () => {
              const r = await permApi.auto(org as string);
              return `重新匹配完成：命中 ${r.matched.length} 人，未命中 ${r.unmatched.length} 人`;
            })}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 hover:border-primary/40 disabled:opacity-40"
          >
            <RefreshCw className={`size-3 ${busy === 'auto' ? 'animate-spin' : ''}`} />重新匹配
          </button>
        </div>
      </div>

      {policy && (
        <p className="text-[11px] leading-5 text-muted-foreground">
          角色决定「能做什么」和「看多大范围」。
          {policy.scopeRules?.all ? `「${SCOPE_LABEL.all}」需要在这里单独授权并写明理由：${policy.scopeRules.all.reason}` : ''}
          身份对应由系统按邮箱自动完成，不需要人工指定账号。
        </p>
      )}

      {/* 业务域：角色再大也越不过这条线，所以摆在角色说明旁边，避免"授了全组织就以为全都能看" */}
      {bizScope && (
        bizScope.bound ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">本组织业务域</span>
            {bizScope.companies.map((c) => (
              <span key={c.id} className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">
                {c.name || `公司 #${c.id}`}
              </span>
            ))}
            <span className="opacity-80">· 任何角色都只能看到这些公司的数据</span>
          </div>
        ) : (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
            本组织还没绑定业务域，成员打开应用会被拒绝（ORG_SCOPE_UNBOUND）—— 这不是权限问题，需要平台运营在运维接口里绑定公司。
          </div>
        )
      )}

      {loading && !data ? (
        <div className="flex items-center gap-2 py-8 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />正在读取…
        </div>
      ) : !data ? (
        <div className="py-8 text-center text-[12px] text-muted-foreground">选一个应用查看成员角色</div>
      ) : (
        <div className="overflow-x-auto rounded-xl ring-1 ring-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-[11px] text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-medium">成员</th>
                <th className="px-3 py-2 text-left font-medium">身份</th>
                <th className="px-3 py-2 text-left font-medium">角色</th>
                {supportsTeam && <th className="px-3 py-2 text-left font-medium">团队</th>}
                <th className="px-3 py-2 text-left font-medium">数据范围</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((m) => {
                const tag = busy === m.user_id;
                return (
                  <tr key={m.user_id} className="border-t border-border align-top">
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1.5">
                        <UserRound className="size-3.5 text-muted-foreground" />
                        <span className="font-medium">{m.username}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-muted-foreground">{ORG_ROLE[m.org_role] || m.org_role}</div>
                    </td>

                    <td className="px-3 py-2">
                      {m.identity.ready ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-success" title={m.identity.odoo_login || ''}>
                          <Check className="size-3" />已就绪
                        </span>
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          <span className="text-[11px] leading-none text-warning">
                            {m.identity.code === 'NO_EMAIL' ? '缺邮箱' : '邮箱对不上'}
                          </span>
                          {emailFor === m.user_id ? (
                            <div className="flex items-center gap-1">
                              <input
                                autoFocus
                                value={emailDraft}
                                onChange={(e) => setEmailDraft(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') submitEmail(m); if (e.key === 'Escape') setEmailFor(null); }}
                                placeholder="name@company.com"
                                className="h-6 w-40 rounded border border-input bg-background px-1.5 text-[11px] outline-none focus:ring-1 focus:ring-primary/30"
                              />
                              <button type="button" onClick={() => submitEmail(m)} className="text-[11px] text-primary">保存</button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => { setEmailFor(m.user_id); setEmailDraft(m.email || ''); }}
                              className="text-[11px] text-primary underline-offset-2 hover:underline"
                            >
                              补邮箱
                            </button>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {(policy?.roles || []).map((r) => {
                          const on = m.roles.includes(r.key);
                          return (
                            <button
                              key={r.key}
                              type="button"
                              disabled={tag}
                              onClick={() => toggleRole(m, r.key)}
                              title={`${r.label} · ${SCOPE_LABEL[r.scope]} · ${r.caps.join(', ')}`}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50 ${
                                on
                                  ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                                  : 'border-border text-muted-foreground hover:border-primary/30'
                              }`}
                            >
                              {tag && <Loader2 className="size-2.5 animate-spin" />}
                              {r.label}
                            </button>
                          );
                        })}
                        {!m.roles.length && <span className="text-[11px] text-muted-foreground">未授予</span>}
                      </div>
                    </td>

                    {supportsTeam && (
                      <td className="px-3 py-2">
                        <input
                          value={teamDraft[m.user_id] ?? ''}
                          onChange={(e) => setTeamDraft((t) => ({ ...t, [m.user_id]: e.target.value }))}
                          onBlur={() => saveTeams(m)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                          placeholder="如 1,3"
                          className="h-7 w-20 rounded border border-input bg-background px-1.5 text-[11px] outline-none focus:ring-1 focus:ring-primary/30"
                        />
                      </td>
                    )}

                    <td className="px-3 py-2">
                      {m.scope_override === 'all' ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => submitOverride(m, false)}
                          className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] text-primary"
                          title="点击收回"
                        >
                          <ShieldCheck className="size-3" />全组织 · 已授权
                        </button>
                      ) : ovFor === m.user_id ? (
                        <div className="flex items-center gap-1">
                          <input
                            autoFocus
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') submitOverride(m, true); if (e.key === 'Escape') setOvFor(null); }}
                            placeholder="理由（至少 4 个字）"
                            className="h-6 w-44 rounded border border-input bg-background px-1.5 text-[11px] outline-none focus:ring-1 focus:ring-primary/30"
                          />
                          <button type="button" onClick={() => submitOverride(m, true)} className="text-[11px] text-primary">确认</button>
                        </div>
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          <div className="text-[11px] leading-none text-muted-foreground">
                            {m.roles.length ? SCOPE_LABEL[roleScope(policy?.roles, m.roles)] : '未授予角色'}
                          </div>
                          {/* 没角色时不存在"扩大范围"，不摆一个点了没意义的按钮 */}
                          {m.roles.length > 0 && (
                            <button
                              type="button"
                              onClick={() => { setOvFor(m.user_id); setReason(''); }}
                              className="text-[10px] leading-none text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
                            >
                              授权全组织
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 多角色取最宽（与后端 R-P4 同一口径，仅用于显示） */
function roleScope(
  roles: Array<{ key: string; scope: Scope }> | undefined,
  mine: string[],
): Scope {
  const w: Record<Scope, number> = { self: 0, team: 1, all: 2 };
  let out: Scope = 'self';
  for (const r of roles || []) {
    if (!mine.includes(r.key)) continue;
    if (w[r.scope] > w[out]) out = r.scope;
  }
  return out;
}
