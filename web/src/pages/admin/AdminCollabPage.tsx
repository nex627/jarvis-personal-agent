/**
 * 三施智能管理后台 · 智能体协作记录（平台薄壳，docs/88）。
 *
 * 内容区已抽成 <CollabModule>，供智能组织 / 智能应用 / 平台三端复用。
 * 本页只保留平台路由语义（/collab 的 PageShell 标题），
 * 数据读取与渲染全交给模块，行为与抽模块前逐字一致。
 */
import { PageShell } from '@/components/layout/PageShell';
import { CollabModule } from '@/components/workbench/CollabModule';

export default function AdminCollabPage() {
  return (
    <PageShell
      title="协作记录"
      subtitle="智能体之间的派活与回复：谁把什么交给了谁，结论怎么一步步形成的。"
    >
      <CollabModule scope={{ source: 'platform' }} />
    </PageShell>
  );
}
