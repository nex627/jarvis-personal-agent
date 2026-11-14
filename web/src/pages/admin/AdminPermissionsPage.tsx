/**
 * 三施智能管理后台 · 权限（业务层）。
 *
 * 静态口径页：角色分权矩阵 + 资源四档可见性。
 * 权限模型的唯一实现仍在底座（requireUser + role + visibility），
 * 这里只做「让人看得懂」的呈现，不承载授权逻辑。
 */

import { PageShell } from '@/components/layout/PageShell';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

const ROLES = ['admin', 'member', 'viewer'] as const;

const ABILITIES: Array<{ name: string; allow: Record<string, boolean> }> = [
  {
    name: '查看组织 / 账号',
    allow: { admin: true, member: true, viewer: true },
  },
  { name: '创建组织 / 账号', allow: { admin: true, member: false, viewer: false } },
  { name: '改角色 / 权限', allow: { admin: true, member: false, viewer: false } },
  { name: '发放 / 冲正积分', allow: { admin: true, member: false, viewer: false } },
  { name: '注册 / 上下架智能体', allow: { admin: true, member: false, viewer: false } },
  { name: '调用智能体（消耗积分）', allow: { admin: true, member: true, viewer: false } },
];

const VISIBILITY: Array<{ key: string; label: string; desc: string }> = [
  { key: 'private', label: 'private', desc: '仅创建者本人可见（个人草稿智能体）' },
  { key: 'shared', label: 'specified', desc: '指定组织 / 账号可见（跨团队共享工具）' },
  { key: 'team', label: 'team', desc: '团队内可见（默认档位）' },
  { key: 'org', label: 'org', desc: '组织内全员可见（部门级知识库）' },
];

export default function AdminPermissionsPage() {
  return (
    <PageShell
      title="权限"
      subtitle="角色分权 + 资源四档可见性；两者正交，可见性在资源注册时一次性定下"
    >
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>角色分权矩阵</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-xl ring-1 ring-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">能力</th>
                    {ROLES.map((r) => (
                      <th key={r} className="px-3 py-2 text-center font-medium">
                        {r}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ABILITIES.map((ab) => (
                    <tr key={ab.name} className="border-t border-border">
                      <td className="px-3 py-2">{ab.name}</td>
                      {ROLES.map((r) => (
                        <td key={r} className="px-3 py-2 text-center">
                          {ab.allow[r] ? (
                            <span className="font-semibold text-success">✓</span>
                          ) : (
                            <span className="text-muted-foreground/40">—</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>资源四档可见性</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-xl ring-1 ring-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">档位</th>
                    <th className="px-3 py-2 text-left font-medium">含义</th>
                  </tr>
                </thead>
                <tbody>
                  {VISIBILITY.map((v) => (
                    <tr key={v.key} className="border-t border-border">
                      <td className="px-3 py-2 font-mono text-xs">{v.label}</td>
                      <td className="px-3 py-2 text-muted-foreground">{v.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              可见性是资源注册表的字段，创建时一次性定下；与角色分权是两个正交维度。
            </p>
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}
