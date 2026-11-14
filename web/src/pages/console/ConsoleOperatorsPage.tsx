/**
 * 后台账号（能进这个管理后台的人）。
 *
 * 2026-11-14 第二轮：这里只剩**平台运营**一种角色。
 *
 * 组织管理员不在这张名单里 —— 他是客户自己公司的负责人，用前台账号登录
 * 后走左侧「组织管理」，不需要也不该有第二个后台账号（服务端登录口会
 * 直接 403 掉 org_admin）。
 *
 * 客户端的 happyclaw 账号也不在这里：那套账号在引擎里，由平台运营在
 * 「成员账号 / 巡检」里给某个组织开通。
 */

import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { consoleOperators, type ConsoleOperatorRow } from '@/api/console';
import { useConsoleAuth } from '@/stores/consoleAuth';

function errMsg(e: unknown): string {
  return (e as { message?: string })?.message || '请求失败';
}

export default function ConsoleOperatorsPage() {
  const { account, isPlatform } = useConsoleAuth();

  const [rows, setRows] = useState<ConsoleOperatorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 新建表单
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    if (!isPlatform()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await consoleOperators.list();
      setRows(res.items || []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [isPlatform]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setError(null);
    setNotice(null);
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username.trim())) {
      setError('用户名 3-32 位，允许字母/数字/下划线/点/连字符');
      return;
    }
    if (password.length < 8) {
      setError('密码至少 8 位');
      return;
    }
    setCreating(true);
    try {
      await consoleOperators.create({
        username: username.trim(),
        password,
        display_name: displayName.trim() || undefined,
        role: 'platform',
        org_scope: null,
      });
      setNotice(`已创建后台账号 ${username.trim()}`);
      setUsername('');
      setDisplayName('');
      setPassword('');
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCreating(false);
    }
  };

  const resetPassword = async (row: ConsoleOperatorRow) => {
    const next = window.prompt(`给 ${row.username} 设置新密码（至少 8 位）`);
    if (!next) return;
    if (next.length < 8) {
      setError('密码至少 8 位');
      return;
    }
    try {
      await consoleOperators.patch(row.id, { password: next });
      setNotice(`已重置 ${row.username} 的密码`);
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const toggleStatus = async (row: ConsoleOperatorRow) => {
    try {
      await consoleOperators.patch(row.id, {
        status: row.status === 'active' ? 'disabled' : 'active',
      });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  if (!isPlatform()) {
    return (
      <PageShell title="后台账号" subtitle="只有平台运营账号可以管理后台账号">
        <div className="px-4 pb-10 pt-6 lg:px-6">
          <Card>
            <CardContent className="flex items-start gap-3 p-6 text-[13px] text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" />
              <div>
                你当前是<strong className="text-foreground">组织管理员</strong>
                （{account?.org_scope}）。这一页管理的是「谁能进后台」，
                属于平台侧名单，组织管理员看不到也改不了。
              </div>
            </CardContent>
          </Card>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell
      title="后台账号"
      subtitle="能登录这个管理后台的账号（独立于客户端用户账号）"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-1.5 size-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      }
    >
      <div className="space-y-5 px-4 pb-10 pt-6 lg:px-6">
        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-[13px] text-destructive">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-success/30 bg-success-bg p-3 text-[13px] text-success">
            {notice}
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <Plus className="size-4" />
              新建后台账号
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">登录名</label>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如 ops_wang"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">显示名</label>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如 运营 · 小王"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">初始密码</label>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 8 位"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-muted-foreground">范围</label>
              <div className="flex h-8 items-center rounded-md border border-dashed border-border px-2 text-[12px] text-muted-foreground">
                全部组织（平台运营）
              </div>
            </div>
            <div className="sm:col-span-2 lg:col-span-5">
              <Button size="sm" onClick={() => void create()} disabled={creating}>
                {creating ? '创建中…' : '创建账号'}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[14px]">
              <Users className="size-4" />
              账号列表
              <span className="text-[12px] font-normal text-muted-foreground">
                {rows.length} 个
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-[11px] text-muted-foreground">
                    <th className="px-4 py-2 text-left font-medium">账号</th>
                    <th className="px-4 py-2 text-left font-medium">角色</th>
                    <th className="px-4 py-2 text-left font-medium">范围</th>
                    <th className="px-4 py-2 text-left font-medium">状态</th>
                    <th className="px-4 py-2 text-left font-medium">最近登录</th>
                    <th className="px-4 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b border-border/60 last:border-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-foreground">
                          {r.display_name || r.username}
                        </div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {r.username}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={r.role === 'platform' ? 'default' : 'secondary'}>
                          {r.role === 'platform' ? '平台运营' : '组织管理员'}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {r.role === 'platform' ? '全部组织' : r.org_scope || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={r.status === 'active' ? 'success' : 'error'}>
                          {r.status === 'active' ? '启用' : '停用'}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-[12px] text-muted-foreground">
                        {r.last_login_at ? r.last_login_at.slice(0, 19).replace('T', ' ') : '从未'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-[12px]"
                            onClick={() => void resetPassword(r)}
                          >
                            <KeyRound className="mr-1 size-3.5" />
                            改密
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-[12px]"
                            disabled={r.id === account?.id}
                            onClick={() => void toggleStatus(r)}
                          >
                            {r.status === 'active' ? '停用' : '启用'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                        还没有后台账号
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
