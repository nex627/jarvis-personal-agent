/**
 * 三施智能管理后台 · 账号管理（业务层）。
 *
 * 数据源：/admin/v1/accounts（GET / POST / PATCH）。
 * 硬规则：分权只改角色与团队，不改余额（余额只能由 ledger 追加流水）。
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { baseAdmin, type AccountRow } from '@/api/console';

const ROLES = ['admin', 'member', 'viewer'] as const;

function errMsg(e: unknown): string {
  const m = (e as { message?: string } | null)?.message;
  return m || '请求失败';
}

export default function AdminAccountsPage() {
  const [rows, setRows] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [username, setUsername] = useState('');
  const [role, setRole] = useState<string>('member');
  const [team, setTeam] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await baseAdmin.listAccounts();
      setRows(res.items ?? []);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = async (
    a: AccountRow,
    p: { role?: string; team_id?: string | null; is_active?: boolean },
  ) => {
    setBusyId(a.user_id);
    setError(null);
    try {
      await baseAdmin.updateAccount(a.user_id, p);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const name = username.trim();
    if (!name) return;
    setCreating(true);
    setError(null);
    try {
      await baseAdmin.createAccount({
        username: name,
        role,
        team_id: team.trim() || null,
      });
      setUsername('');
      setTeam('');
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <PageShell
      title="账号管理"
      subtitle="注册后自动分配一个分身智能体；分权只改角色与团队，不改余额"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className="h-3.5 w-3.5" /> 刷新
        </Button>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>组织内账号</CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="py-6 text-sm text-muted-foreground">加载中…</div>
            ) : rows.length === 0 ? (
              <div className="py-6 text-sm text-muted-foreground">暂无账号</div>
            ) : (
              <div className="overflow-x-auto rounded-xl ring-1 ring-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">账号</th>
                      <th className="px-3 py-2 text-left font-medium">角色</th>
                      <th className="px-3 py-2 text-left font-medium">团队</th>
                      <th className="px-3 py-2 text-left font-medium">分身</th>
                      <th className="px-3 py-2 text-left font-medium">状态</th>
                      <th className="px-3 py-2 text-left font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a) => (
                      <tr key={a.user_id} className="border-t border-border">
                        <td className="px-3 py-2 font-medium">{a.username}</td>
                        <td className="px-3 py-2">
                          <select
                            className="h-7 rounded-md border border-border bg-background px-2 text-xs"
                            value={a.role}
                            disabled={busyId === a.user_id}
                            onChange={(e) =>
                              void patch(a, { role: e.target.value })
                            }
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {a.team_id || '—'}
                        </td>
                        <td className="px-3 py-2">
                          {a.avatar_resource_id ? (
                            <Badge variant="success">已分配</Badge>
                          ) : (
                            <Badge variant="neutral">未分配</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <Badge
                            variant={a.is_active ? 'success' : 'warning'}
                          >
                            {a.is_active ? '正常' : '停用'}
                          </Badge>
                        </td>
                        <td className="px-3 py-2">
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={busyId === a.user_id}
                            onClick={() =>
                              void patch(a, { is_active: !a.is_active })
                            }
                          >
                            {a.is_active ? '停用' : '启用'}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>开通账号</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreate} className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="acc-name">
                  用户名
                </label>
                <Input
                  id="acc-name"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="zhangsan"
                  className="h-8 w-44"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="acc-role">
                  角色
                </label>
                <select
                  id="acc-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="acc-team">
                  团队（可空）
                </label>
                <Input
                  id="acc-team"
                  value={team}
                  onChange={(e) => setTeam(e.target.value)}
                  placeholder="t_sales"
                  className="h-8 w-44"
                />
              </div>
              <Button type="submit" size="sm" disabled={creating || !username.trim()}>
                <Plus className="h-3.5 w-3.5" /> 开通并分配分身
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              初始额度是一条 grant 流水，不是「修改余额」字段。账本只追加。
            </p>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
