import { useEffect, useMemo, useRef, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  BookOpenCheck,
  Search,
  Plus,
  Pencil,
  Trash2,
  Sparkles,
  Eye,
  Download,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

import {
  useBusinessStore,
  type BizProposal,
} from '../stores/business';
import {
  invokeDigitalEmployee,
  customerContext,
} from '../utils/agent-bridge';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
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

interface ProposalForm {
  name: string;
  industry: string;
  customer_type: string;
  version: string;
  content: string;
  quote: string;
  tags: string;
  related_customer_id: string;
  related_project_id: string;
}

const EMPTY_FORM: ProposalForm = {
  name: '',
  industry: '',
  customer_type: '规上制造',
  version: 'V1.0',
  content: '',
  quote: '',
  tags: '',
  related_customer_id: 'none',
  related_project_id: 'none',
};

/** 标签行最多展示 3 个 chip，其余折成 +N */
const MAX_VISIBLE_CHIPS = 3;

/** 统一 chip 尺寸 / 圆角：业务标签 navy 8%，类型标签 bronze 10% */
const CHIP_BASE =
  'inline-flex max-w-[10rem] items-center truncate rounded-md px-2 py-0.5 text-[11px] font-medium leading-5';
const CHIP_BIZ = `${CHIP_BASE} bg-[#1e3a5f]/[0.08] text-[#1e3a5f]`;
const CHIP_TYPE = `${CHIP_BASE} bg-[#a1743a]/[0.10] text-[#6b4f2a]`;

/**
 * 方案卡片：头部层级 / 标签统一 / 正文两行折叠 / 操作区固定底部。
 * 所有原有操作（预览、导出、编辑、删除）与事件绑定保持不变。
 */
function ProposalCard({
  proposal,
  customerName,
  onPreview,
  onExport,
  onEdit,
  onDelete,
}: {
  proposal: BizProposal;
  customerName: string;
  onPreview: (p: BizProposal) => void;
  onExport: (p: BizProposal) => void;
  onEdit: (p: BizProposal) => void;
  onDelete: (p: BizProposal) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const content = proposal.content || '';

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || expanded) return;
    const measure = () => {
      setOverflowing(el.scrollHeight - el.clientHeight > 2);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [expanded, content]);

  const chips = useMemo(() => {
    const list: Array<{ label: string; kind: 'type' | 'biz' }> = [
      { label: proposal.customer_type || '通用客户', kind: 'type' },
      ...(proposal.tags || [])
        .filter((t) => t.trim().length > 0)
        .map((t) => ({ label: t, kind: 'biz' as const })),
    ];
    return {
      visible: list.slice(0, MAX_VISIBLE_CHIPS),
      hidden: list.slice(MAX_VISIBLE_CHIPS),
    };
  }, [proposal.customer_type, proposal.tags]);

  return (
    <article
      data-proposal-row
      className="flex h-full flex-col rounded-xl border border-border bg-card p-4 transition-all hover:border-[#1e3a5f]/25 hover:shadow-[0_6px_18px_rgba(28,43,58,0.08)]"
    >
      {/* ── 头部：标题 / 版本 / 客户与日期 / 报价口径 ── */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3
              title={proposal.name}
              className="min-w-0 truncate text-base font-semibold leading-6 text-foreground"
            >
              {proposal.name}
            </h3>
            <span className="shrink-0 rounded-full border border-[#1e3a5f]/15 bg-[#1e3a5f]/[0.06] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#1e3a5f]">
              {proposal.version || 'V1.0'}
            </span>
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            <span className="max-w-[12rem] truncate" title={customerName}>
              {customerName}
            </span>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="max-w-[10rem] truncate">
              {proposal.industry || '通用行业'}
            </span>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="tabular-nums">
              {(proposal.created_at || '').slice(0, 10) || '日期未记录'}
            </span>
          </div>
        </div>
        {proposal.quote ? (
          <div className="shrink-0 text-right">
            <div className="text-[10.5px] tracking-wide text-muted-foreground">
              报价口径
            </div>
            <div
              title={proposal.quote}
              className="mt-0.5 max-w-[13rem] truncate text-xs font-semibold text-[#8a5f2e]"
            >
              {proposal.quote}
            </div>
          </div>
        ) : null}
      </div>

      {/* ── 标签：统一尺寸/圆角/配色，最多 3 个 ── */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {chips.visible.map((chip) => (
          <span
            key={`${chip.kind}-${chip.label}`}
            title={chip.label}
            className={chip.kind === 'type' ? CHIP_TYPE : CHIP_BIZ}
          >
            {chip.label}
          </span>
        ))}
        {chips.hidden.length > 0 && (
          <span
            title={chips.hidden.map((c) => c.label).join('、')}
            className={`${CHIP_BASE} bg-muted text-muted-foreground`}
          >
            +{chips.hidden.length}
          </span>
        )}
      </div>

      {/* ── 正文：默认 2 行，溢出可展开 ── */}
      <div className="mt-2 flex-1">
        <p
          ref={bodyRef}
          className={`text-xs leading-5 text-foreground/75 ${
            expanded ? 'whitespace-pre-line' : 'line-clamp-2'
          }`}
        >
          {content || '（暂无方案正文）'}
        </p>
        {(overflowing || expanded) && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="mt-1 inline-flex items-center gap-0.5 rounded text-[11px] font-medium text-[#1e3a5f] transition-colors hover:text-[#a1743a]"
          >
            {expanded ? '收起' : '展开'}
            {expanded ? (
              <ChevronUp className="size-3" />
            ) : (
              <ChevronDown className="size-3" />
            )}
          </button>
        )}
      </div>

      {/* ── 操作区：固定卡片底部 ── */}
      <div className="mt-auto flex items-center gap-1.5 border-t border-border/70 pt-3">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs text-foreground/80 hover:bg-[#1e3a5f]/[0.06] hover:text-[#1e3a5f]"
          onClick={() => onPreview(proposal)}
        >
          <Eye className="size-3.5" />
          预览
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs text-foreground/80 hover:bg-[#1e3a5f]/[0.06] hover:text-[#1e3a5f]"
          onClick={() => onExport(proposal)}
        >
          <Download className="size-3.5" />
          导出
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs text-foreground/80 hover:bg-[#1e3a5f]/[0.06] hover:text-[#1e3a5f]"
          aria-label={`编辑方案 ${proposal.name}`}
          onClick={() => onEdit(proposal)}
        >
          <Pencil className="size-3.5" />
          编辑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto h-7 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
          aria-label={`删除方案 ${proposal.name}`}
          onClick={() => onDelete(proposal)}
        >
          <Trash2 className="size-3.5" />
          删除
        </Button>
      </div>
    </article>
  );
}

export function ProposalLibraryPage({ embed = false }: { embed?: boolean } = {}) {
  const { uiStyle } = useUiStyle();
  const navigate = useNavigate();
  const {
    proposals,
    proposalsLoading,
    customers,
    projects,
    loadProposals,
    loadCustomers,
    loadProjects,
    createProposal,
    updateProposal,
    deleteProposal,
  } = useBusinessStore();

  const [query, setQuery] = useState('');
  const [industryFilter, setIndustryFilter] = useState('all');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<BizProposal | null>(null);
  const [form, setForm] = useState<ProposalForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<BizProposal | null>(null);
  const [matchCustomer, setMatchCustomer] = useState<string>('none');
  const [agentBusy, setAgentBusy] = useState(false);

  useEffect(() => {
    loadProposals();
    loadCustomers();
    loadProjects();
  }, [loadProposals, loadCustomers, loadProjects]);

  const industries = useMemo(
    () => Array.from(new Set(proposals.map((p) => p.industry).filter(Boolean))),
    [proposals],
  );

  const filtered = useMemo(() => {
    return proposals.filter((p) => {
      if (industryFilter !== 'all' && p.industry !== industryFilter) return false;
      if (!query.trim()) return true;
      const q = query.trim().toLowerCase();
      return (
        p.name.toLowerCase().includes(q) ||
        (p.content || '').toLowerCase().includes(q) ||
        (p.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [proposals, query, industryFilter]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (p: BizProposal) => {
    setEditing(p);
    setForm({
      name: p.name,
      industry: p.industry || '',
      customer_type: p.customer_type || '规上制造',
      version: p.version || 'V1.0',
      content: p.content || '',
      quote: p.quote || '',
      tags: (p.tags || []).join('、'),
      related_customer_id: p.related_customer_id || 'none',
      related_project_id: p.related_project_id || 'none',
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('请填写方案名称');
      return;
    }
    setSaving(true);
    const payload = {
      ...form,
      tags: form.tags.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
      related_customer_id:
        form.related_customer_id === 'none' ? null : form.related_customer_id,
      related_project_id:
        form.related_project_id === 'none' ? null : form.related_project_id,
    };
    const result = editing
      ? await updateProposal(editing.id, payload)
      : await createProposal(payload);
    setSaving(false);
    if (result) {
      toast.success(editing ? '方案已更新' : '方案已创建');
      setDialogOpen(false);
    } else {
      toast.error('保存失败');
    }
  };

  const handleDelete = async (p: BizProposal) => {
    if (!confirm(`确定删除方案「${p.name}」？`)) return;
    const ok = await deleteProposal(p.id);
    if (ok) toast.success('方案已删除');
    else toast.error('删除失败');
  };

  // 智能匹配：把客户需求 + 候选方案库摘要交给数字员工
  const handleMatch = async () => {
    const customer = customers.find((c) => c.id === matchCustomer);
    if (!customer) {
      toast.error('请先选择要匹配的客户');
      return;
    }
    const candidates = proposals
      .map(
        (p, i) =>
          `候选方案${i + 1}：${p.name}（${p.industry} / ${p.version} / 报价：${p.quote}）\n${(p.content || '').slice(0, 200)}`,
      )
      .join('\n\n');
    setAgentBusy(true);
    toast.info('正在唤起数字员工进行方案匹配…');
    const ok = await invokeDigitalEmployee(
      'match-proposal',
      `${customerContext(customer)}\n\n=== 方案库候选 ===\n${candidates}\n\n请从候选方案中选出最匹配的 1-2 个，说明匹配理由，并基于客户关键需求给出定制化方案初稿的结构建议。`,
    );
    setAgentBusy(false);
    if (ok) {
      toast.success('已提交给数字员工，请在工作台查看匹配结果');
      navigate('/chat');
    } else {
      toast.error('唤起失败：未找到可用工作台');
    }
  };

  const handleExport = (p: BizProposal) => {
    const text = [
      `# ${p.name}`,
      '',
      `- 适用行业：${p.industry || '-'}`,
      `- 客户类型：${p.customer_type || '-'}`,
      `- 方案版本：${p.version || '-'}`,
      `- 配套报价：${p.quote || '-'}`,
      `- 标签：${(p.tags || []).join('、') || '-'}`,
      '',
      '## 方案内容',
      '',
      p.content || '',
    ].join('\n');
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${p.name}-${p.version || 'V1.0'}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('方案已导出为 Markdown');
  };

  const fieldCls = 'space-y-1.5';

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'proposals' : undefined} className={embed ? 'space-y-4' : 'min-h-full bg-background'}>
      <PageShell
        title="报价与方案"
        badge={
          <span className="rounded-full bg-[#1e3a5f]/[0.07] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#1e3a5f]">
            {proposals.length}
          </span>
        }
        filters={
          <>
            <div className="relative w-44 sm:w-56">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索方案/标签/内容"
                className="h-9 pl-8"
              />
            </div>
            <Select value={industryFilter} onValueChange={setIndustryFilter}>
              <SelectTrigger className="h-9 w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部行业</SelectItem>
                {industries.map((i) => (
                  <SelectItem key={i} value={i}>
                    {i}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" />
              新增方案
            </Button>
          </>
        }
      >

      <div data-proposal-match className="border-b border-border/70 bg-muted/30 px-4 py-2.5 lg:px-6">
        {uiStyle === 'neo' && <div className="nc-match-heading"><span className="nc-eyebrow">客户协作</span><h2>找到适合客户的方案</h2><p>先选择客户，再交给数字员工匹配。不会自动发送给客户。</p></div>}
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>共 {proposals.length} 份方案 · 支持预览 / 导出 / 智能匹配</span>
          <div className="ml-auto flex items-center gap-2">
            <Sparkles className="size-3.5 text-primary" />
            <Select value={matchCustomer} onValueChange={setMatchCustomer}>
              <SelectTrigger className="h-7 w-48 text-xs">
                <SelectValue placeholder="选择客户进行方案匹配" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">选择客户…</SelectItem>
                {customers.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={agentBusy}
              onClick={handleMatch}
            >
              AI 方案匹配
            </Button>
          </div>
        </div>
      </div>

      <div data-proposal-list className="pb-4">
        {uiStyle === 'neo' && <div className="nc-list-heading"><div><h2>方案目录</h2><p>当前显示 {filtered.length} 份 · 保留版本、报价与关联信息</p></div></div>}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {proposalsLoading && proposals.length === 0 && (
            <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-sm text-muted-foreground lg:col-span-2">
              正在加载方案数据…
            </div>
          )}
          {!proposalsLoading && filtered.length === 0 && (
            uiStyle === 'neo' ? (
              <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-sm text-muted-foreground lg:col-span-2">
                暂无方案，点击右上角「新增方案」创建
              </div>
            ) : (
              <div className="rounded-xl border border-[#e8dfcf] bg-[#fffdf8] lg:col-span-2">
                {proposals.length > 0 ? (
                  <EmptyState
                    variant="classic"
                    icon={Search}
                    title="没有匹配的方案"
                    description="换个关键词，或把行业筛选切回「全部行业」再试试。"
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setQuery('');
                          setIndustryFilter('all');
                        }}
                      >
                        清除筛选条件
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    variant="classic"
                    icon={BookOpenCheck}
                    title="还没有方案"
                    description="方案库用来沉淀可复用的报价与提案，支持预览、导出，以及按客户智能匹配后一键引用。"
                    action={
                      <Button size="sm" onClick={openCreate}>
                        <Plus className="size-4" />
                        新增方案
                      </Button>
                    }
                  />
                )}
              </div>
            )
          )}
          {filtered.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              customerName={
                customers.find((c) => c.id === p.related_customer_id)?.name ||
                '未关联客户'
              }
              onPreview={setPreview}
              onExport={handleExport}
              onEdit={openEdit}
              onDelete={handleDelete}
            />
          ))}
        </div>
      </div>
      </PageShell>

      {/* 新增/编辑 */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent data-neo-dialog="collaboration" className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑方案' : '新增方案'}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>方案名称 *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className={fieldCls}>
              <Label>适用行业</Label>
              <Input
                value={form.industry}
                onChange={(e) => setForm({ ...form, industry: e.target.value })}
                placeholder="如：通用设备制造"
              />
            </div>
            <div className={fieldCls}>
              <Label>客户类型</Label>
              <Input
                value={form.customer_type}
                onChange={(e) =>
                  setForm({ ...form, customer_type: e.target.value })
                }
                placeholder="如：规上制造"
              />
            </div>
            <div className={fieldCls}>
              <Label>方案版本</Label>
              <Input
                value={form.version}
                onChange={(e) => setForm({ ...form, version: e.target.value })}
                placeholder="V1.0"
              />
            </div>
            <div className={fieldCls}>
              <Label>配套报价</Label>
              <Input
                value={form.quote}
                onChange={(e) => setForm({ ...form, quote: e.target.value })}
                placeholder="如：一期 18 万；年度运维 15%"
              />
            </div>
            <div className={fieldCls}>
              <Label>关联客户</Label>
              <Select
                value={form.related_customer_id}
                onValueChange={(v) =>
                  setForm({ ...form, related_customer_id: v })
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择客户" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不关联</SelectItem>
                  {customers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>关联项目</Label>
              <Select
                value={form.related_project_id}
                onValueChange={(v) =>
                  setForm({ ...form, related_project_id: v })
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择项目" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不关联</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>标签（逗号分隔）</Label>
              <Input
                value={form.tags}
                onChange={(e) => setForm({ ...form, tags: e.target.value })}
                placeholder="如：安环场景、知识库"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>方案内容</Label>
              <Textarea
                rows={10}
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
                placeholder="一、痛点…&#10;二、方案…&#10;三、价值…&#10;四、实施…&#10;五、报价…"
              />
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 预览 */}
      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent data-neo-dialog="collaboration" className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {preview?.name}
              <Badge variant="outline">{preview?.version}</Badge>
            </DialogTitle>
          </DialogHeader>
          {preview && (
            <>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>行业：{preview.industry || '-'}</span>
                <span>客户类型：{preview.customer_type || '-'}</span>
                <span>报价：{preview.quote || '-'}</span>
                <span>上传：{(preview.created_at || '').slice(0, 10)}</span>
              </div>
              <pre className="whitespace-pre-wrap rounded-lg bg-muted/50 p-4 text-xs leading-6 text-foreground/90">
                {preview.content || '（无内容）'}
              </pre>
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => handleExport(preview)}
                >
                  <Download className="size-4" />
                  导出 Markdown
                </Button>
                <Button onClick={() => handleExport(preview)}>导出</Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
