// 海江知识库（KB-01～10，2026-12-14）
//
// 与平台通用知识库（modules/knowledge）分工不同：
//   通用知识库 = 人写的条目 + 上传的文件，任意业务都能用；
//   本页 = 海江三类资产：投标素材 / 材质参数 / 证照效期，分库、分权限、统一检索。
// 为什么单开一页而不是塞进通用知识库：三类资产的字段完全不同（证照要效期，参数要材质占比），
// 塞进同一张表只能全塞 JSON，检索和预警都没法定。
//
// 导航形态与招投标/物料估量一致：顶部单条（应用名 ｜ 标签 ｜ 右侧动作），全程一条。
import { Fragment, useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, FileStack, Plus, Search, ShieldCheck, Sigma } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, KpiGrid, ModulePageShell, Table, Tag } from '@/modules/ModuleUI';
import KbEntrySheet, { type KbKind } from './KbEntrySheet';
import { withBasePath } from '@/utils/url';

const API = '/mat-api';

async function kbApi<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(withBasePath(`${API}${path}`), {
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    ...init,
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error || `HTTP ${r.status}`);
  return body as T;
}

type Overview = {
  assets: { bid_material: number; material_param: number; certificate: number };
  refs: number;
  cert: { expired: number; in30: number; in90: number };
  recent: { id: string; kind: string; title: string; updated_at: string }[];
};

type CertRow = {
  id: string;
  title: string;
  certNo: string | null;
  expiresAt: string | null;
  daysLeft: number | null;
  level: 'expired' | 'in30' | 'in90' | 'ok' | 'unknown' | 'archived';
  refCount: number;
  status?: string;
};

type Asset = {
  id: string;
  kind: string;
  category: string | null;
  title: string;
  summary: string | null;
  tags: string[];
  expiresAt: string | null;
  refCount: number;
  updatedAt: string;
  status?: string;
};

type Param = {
  id: string;
  title: string;
  summary: string;
  steelPct: number | null;
  copperPct: number | null;
  aluPct: number | null;
  stainlessPct: number | null;
  unitWeight: string | null;
  deviation: string | null;
};

type Tab = 'search' | 'material' | 'param' | 'cert';

const CERT_LEVEL: Record<CertRow['level'], { label: string; cls: string }> = {
  expired: { label: '已过期', cls: 'bg-rose-50 text-rose-700' },
  in30: { label: '30 天内到期', cls: 'bg-amber-50 text-amber-700' },
  in90: { label: '90 天内到期', cls: 'bg-amber-50/70 text-amber-700' },
  ok: { label: '有效', cls: 'bg-emerald-50 text-emerald-700' },
  unknown: { label: '未填效期', cls: 'bg-navy-900/[0.05] text-navy-900/60' },
  archived: { label: '已归档', cls: 'bg-navy-900/[0.05] text-navy-900/45' },
};

export default function HaiKbPage() {
  const [params, setParams] = useSearchParams();
  const tab = ((params.get('tab') as Tab) || 'search') as Tab;
  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    if (t === 'search') p.delete('tab');
    else p.set('tab', t);
    setParams(p);
  };

  const [ov, setOv] = useState<Overview | null>(null);
  const [certs, setCerts] = useState<CertRow[]>([]);
  const [q, setQ] = useState('');
  const [result, setResult] = useState<{ assets: Asset[]; params: Param[] }>({ assets: [], params: [] });
  const [err, setErr] = useState<string | null>(null);
  /** 打开哪个录入表单（null = 关闭） */
  const [entryKind, setEntryKind] = useState<KbKind | null>(null);
  /** KB-10：是否显示已归档资产（默认隐藏；带开关可恢复） */
  const [showArchived, setShowArchived] = useState(false);
  /* KB-09 分类维护面板 */
  const [catOpen, setCatOpen] = useState(false);
  const [cats, setCats] = useState<{ id: string; name: string; count: number }[]>([]);
  const [newCat, setNewCat] = useState('');
  const [catMsg, setCatMsg] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  /* KB-05 改参数影响面 */
  const [editId, setEditId] = useState<string | null>(null);
  const [editVals, setEditVals] = useState<{ steelPct: string; copperPct: string; aluPct: string; stainlessPct: string }>({ steelPct: '', copperPct: '', aluPct: '', stainlessPct: '' });
  const [impact, setImpact] = useState<{ affectedCount: number; affected: { id: string; name: string; status: string; before: Record<string, number | null>; after: Record<string, number | null> }[]; nextPct: Record<string, number | null> } | null>(null);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const refresh = useCallback(() => {
    return Promise.all([kbApi<Overview>('/kb/overview'), kbApi<{ rows: CertRow[] }>('/kb/certificates?includeArchived=1')])
      .then(([o, c]) => {
        /* 接口返回异常（空对象 / 缺字段）时给默认值兜底，别让整页白屏 */
        const oa = o?.assets;
        const oc = o?.cert;
        setOv({
          assets: {
            bid_material: oa?.bid_material ?? 0,
            material_param: oa?.material_param ?? 0,
            certificate: oa?.certificate ?? 0,
          },
          refs: o?.refs ?? 0,
          cert: { expired: oc?.expired ?? 0, in30: oc?.in30 ?? 0, in90: oc?.in90 ?? 0 },
          recent: o?.recent ?? [],
        });
        setCerts(c?.rows ?? []);
        setErr(null);
      })
      .catch((e: Error) => setErr(`读取知识库失败：${e.message}`));
  }, []);

  const loadCats = useCallback(() => {
    kbApi<{ rows: { id: string; name: string; count: number }[] }>('/kb/categories?kind=bid_material')
      .then((j) => setCats(j.rows ?? []))
      .catch((e: Error) => setCatMsg(`分类读取失败：${e.message}`));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const doSearch = (kw: string, arch?: boolean) => {
    const query = kw.trim();
    const wantArch = arch ?? showArchived;
    const parts: string[] = [];
    if (query) parts.push(`q=${encodeURIComponent(query)}`);
    if (wantArch) parts.push('includeArchived=1');
    const path = parts.length ? `/kb/search?${parts.join('&')}` : '/kb/search';
    kbApi<{ assets: Asset[]; params: Param[] }>(path)
      .then((j) => setResult({ assets: j.assets ?? [], params: j.params ?? [] }))
      .catch((e: Error) => setErr(`检索失败：${e.message}`));
  };

  useEffect(() => {
    if (tab === 'search') doSearch('');
    // 深链/刷新直接进素材或参数页时，列表数据来自 /kb/search，必须同时触发加载
    if (tab === 'material') { doSearch(''); loadCats(); }
    if (tab === 'param') doSearch('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, showArchived]);

  /* KB-10 归档 / 恢复（证照与素材通用） */
  const toggleArchive = async (id: string, next: 'archived' | 'active') => {
    try {
      await kbApi(`/kb/assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: next, by: '当前账号' }) });
      await refresh();
      doSearch(q);
      setErr(null);
    } catch (e) {
      setErr(`${next === 'archived' ? '归档' : '恢复'}失败：${(e as Error).message}`);
    }
  };

  /* KB-09 分类维护动作 */
  const addCat = async () => {
    const name = newCat.trim();
    if (!name) return;
    try {
      const j = await kbApi<{ duplicate?: boolean }>('/kb/categories', { method: 'POST', body: JSON.stringify({ kind: 'bid_material', name }) });
      setCatMsg(j.duplicate ? `分类「${name}」已存在` : `已添加分类「${name}」`);
      setNewCat('');
      loadCats();
    } catch (e) {
      setCatMsg(`添加失败：${(e as Error).message}`);
    }
  };
  const renameCat = async () => {
    if (!renaming || !renaming.from.trim() || !renaming.to.trim()) return;
    try {
      const j = await kbApi<{ renamedAssets: number; refsIntact: boolean }>('/kb/categories/rename', {
        method: 'POST',
        body: JSON.stringify({ kind: 'bid_material', from: renaming.from, to: renaming.to, by: '当前账号' }),
      });
      setCatMsg(`已改名：${j.renamedAssets} 份素材归入「${renaming.to}」，引用关系不受影响（${j.refsIntact ? '完整' : '异常'}）`);
      setRenaming(null);
      loadCats();
      refresh();
      doSearch(q);
    } catch (e) {
      setCatMsg(`改名失败：${(e as Error).message}`);
    }
  };
  const deleteCat = async (name: string) => {
    try {
      const j = await kbApi<{ clearedAssets: number; refsIntact: boolean }>('/kb/categories/delete', {
        method: 'POST',
        body: JSON.stringify({ kind: 'bid_material', name, by: '当前账号' }),
      });
      setCatMsg(`已删除分类「${name}」：${j.clearedAssets} 份素材分类置空，引用关系不受影响`);
      loadCats();
      refresh();
      doSearch(q);
    } catch (e) {
      setCatMsg(`删除失败：${(e as Error).message}`);
    }
  };

  /* KB-05 改参数：先看影响面，再保存联动重算 */
  const openParamEdit = (p: Param) => {
    setEditId(p.id);
    setEditVals({
      steelPct: p.steelPct == null ? '' : String(p.steelPct),
      copperPct: p.copperPct == null ? '' : String(p.copperPct),
      aluPct: p.aluPct == null ? '' : String(p.aluPct),
      stainlessPct: p.stainlessPct == null ? '' : String(p.stainlessPct),
    });
    setImpact(null);
    setEditMsg(null);
  };
  const previewImpact = async (p: Param, vals: typeof editVals) => {
    try {
      const qs = new URLSearchParams();
      for (const k of ['steelPct', 'copperPct', 'aluPct', 'stainlessPct'] as const) {
        if (vals[k] !== '') qs.set(k, vals[k]);
      }
      const j = await kbApi<typeof impact>(`/kb/params/${encodeURIComponent(p.id)}/impact?${qs.toString()}`);
      setImpact(j);
    } catch (e) {
      setEditMsg(`影响面预览失败：${(e as Error).message}`);
    }
  };
  const saveParam = async (p: Param) => {
    setEditBusy(true);
    setEditMsg(null);
    try {
      const body: Record<string, unknown> = { by: '当前账号' };
      for (const k of ['steelPct', 'copperPct', 'aluPct', 'stainlessPct'] as const) {
        if (editVals[k] !== '') body[k] = Number(editVals[k]);
      }
      const j = await kbApi<{ affectedCount: number; applied?: { id: string; name: string }[] }>(`/kb/params/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setEditMsg(`已保存并联动重算 ${j.applied?.length ?? 0} 个在估项目（命中参数引用 ${j.affectedCount} 个）`);
      setEditId(null);
      setImpact(null);
      refresh();
      doSearch(q);
    } catch (e) {
      setEditMsg(`保存失败：${(e as Error).message}`);
    } finally {
      setEditBusy(false);
    }
  };

  const navCls = 'sticky top-0 z-20 -mx-4 mb-4 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5 lg:-mx-6 lg:px-6';
  const tabCls = (active: boolean) =>
    [
      'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] transition-colors',
      active ? 'bg-accent font-semibold text-accent-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
    ].join(' ');

  const TABS: { key: Tab; label: string; n?: number }[] = [
    { key: 'search', label: '总览与检索' },
    { key: 'material', label: '投标素材', n: ov?.assets.bid_material },
    { key: 'param', label: '材质参数', n: ov?.assets.material_param },
    { key: 'cert', label: '证照与效期', n: ov?.assets.certificate },
  ];

  return (
    <ModulePageShell large noHeader title="知识库">
      <nav className={navCls}>
        <span className="shrink-0 text-sm font-semibold text-foreground">知识库</span>
        <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? 'page' : undefined}
              className={tabCls(tab === t.key)}
            >
              {t.label}
              {t.n != null && t.n > 0 && (
                <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums">{t.n}</span>
              )}
            </button>
          ))}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setTab('search');
                  doSearch(q);
                }
              }}
              placeholder="搜素材、参数、证照"
              className="h-8 w-[220px] pl-8 text-xs"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setTab('search');
              doSearch(q);
            }}
          >
            检索
          </Button>
        </div>
      </nav>

      {err && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" className="flex-none text-[11px] underline" onClick={() => setErr(null)}>
            知道了
          </button>
        </div>
      )}

      {/* 总览与检索（KB-01）：三类资产一次命中 */}
      {tab === 'search' && (
        <div className="space-y-3">
          <KpiGrid
            large
            items={[
              {
                label: '投标素材',
                value: String(ov?.assets.bid_material ?? '–'),
                meta: '历史标书 / 技术方案 / 业绩',
                icon: <FileStack className="h-3.5 w-3.5" />,
                tone: 'blue',
              },
              {
                label: '材质参数',
                value: String(ov?.assets.material_param ?? '–'),
                meta: '设备材质构成与单重基准',
                icon: <Sigma className="h-3.5 w-3.5" />,
                tone: 'green',
              },
              {
                label: '证照与资质',
                value: String(ov?.assets.certificate ?? '–'),
                meta: ov ? `已过期 ${ov.cert.expired} · 30 天内 ${ov.cert.in30}` : '—',
                icon: <ShieldCheck className="h-3.5 w-3.5" />,
                tone: 'purple',
              },
              {
                label: '被引用次数',
                value: String(ov?.refs ?? '–'),
                meta: '标书与估量报告引用合计',
                icon: <BookOpen className="h-3.5 w-3.5" />,
                tone: 'amber',
              },
            ]}
          />

          <Card title="检索结果" right={<span className="text-[11px] text-muted-foreground">{q ? `关键词「${q}」` : '全部资产'}</span>}>
            <Table heads={['类型', '名称', '说明', '标签', '被引用']}>
              {result.assets.map((a) => (
                <tr key={a.id} className="hover:bg-[#FAF8F4]">
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <Tag text={a.kind === 'certificate' ? '证照' : a.kind === 'bid_material' ? '投标素材' : '参数'} />
                  </td>
                  <td className="max-w-[320px] px-4 py-2.5">
                    <div className="line-clamp-2 text-[13px] font-semibold text-navy-900">{a.title}</div>
                    {a.category && <div className="mt-1 text-[11px] text-muted-foreground">{a.category}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">{a.summary ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/60">{a.tags.join(' · ') || '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-navy-900/75">{a.refCount}</td>
                </tr>
              ))}
              {result.params.map((p) => (
                <tr key={p.id} className="hover:bg-[#FAF8F4]">
                  <td className="whitespace-nowrap px-4 py-2.5"><Tag text="材质参数" /></td>
                  <td className="px-4 py-2.5 text-[13px] font-semibold text-navy-900">{p.title}</td>
                  <td className="px-4 py-2.5 text-[11px] text-muted-foreground">{p.summary}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/60">{p.unitWeight ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/60">{p.deviation ?? '—'}</td>
                </tr>
              ))}
              {result.assets.length === 0 && result.params.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center text-xs text-muted-foreground">
                    {q ? `没有匹配「${q}」的资产` : '知识库还没有资产。先从「投标素材」或「证照与效期」录入。'}
                  </td>
                </tr>
              )}
            </Table>
          </Card>
        </div>
      )}

      {/* 投标素材（KB-02/03） */}
      {tab === 'material' && (
        <div className="space-y-3">
          <Card
            title="投标素材库"
            right={
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">历史标书 / 技术方案 / 业绩案例</span>
                <label className="flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground">
                  <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="h-3 w-3 accent-primary" />
                  显示已归档
                </label>
                <Button size="sm" variant="outline" onClick={() => { setCatOpen((v) => !v); if (!catOpen) loadCats(); }}>
                  {catOpen ? '收起分类维护' : '分类维护'}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEntryKind('bid_material')}>
                  <Plus className="mr-1 h-3 w-3" />
                  新增素材
                </Button>
              </div>
            }
          >
            {catOpen && (
              <div className="border-b border-navy-900/[0.06] px-4 py-3">
                <div className="text-[11px] font-medium text-navy-900/75">分类维护（KB-09）· 改分类不影响引用关系（引用按素材 ID）</div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="新分类名称" className="h-8 w-[180px] text-xs" />
                  <Button size="sm" variant="outline" disabled={!newCat.trim()} onClick={() => void addCat()}>
                    添加分类
                  </Button>
                  {catMsg && <span className="text-[11px] text-navy-900/65">{catMsg}</span>}
                </div>
                <ul className="mt-2.5 space-y-1.5">
                  {cats.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-900/[0.07] px-2.5 py-1.5 text-[11px]">
                      {renaming?.from === c.name ? (
                        <>
                          <Input value={renaming.to} onChange={(e) => setRenaming({ from: c.name, to: e.target.value })} className="h-7 w-[160px] text-[11px]" placeholder="新名称" />
                          <button type="button" className="font-medium text-primary hover:underline" onClick={() => void renameCat()}>保存</button>
                          <button type="button" className="text-muted-foreground hover:underline" onClick={() => setRenaming(null)}>取消</button>
                        </>
                      ) : (
                        <>
                          <span className="font-medium text-navy-900">{c.name}</span>
                          <span className="text-muted-foreground">{c.count} 份素材</span>
                          <span className="ml-auto flex items-center gap-2">
                            <button type="button" className="text-primary hover:underline" onClick={() => setRenaming({ from: c.name, to: c.name })}>改名</button>
                            <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => void deleteCat(c.name)}>删除</button>
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                  {cats.length === 0 && <li className="text-[11px] text-muted-foreground">还没有分类，可在上方添加。</li>}
                </ul>
              </div>
            )}
            <Table heads={['分类', '名称', '说明', '标签', '被引用', '状态 / 操作']}>
              {result.assets.filter((a) => a.kind === 'bid_material').map((a) => (
                <tr key={a.id} className={a.status === 'archived' ? 'opacity-60' : 'hover:bg-[#FAF8F4]'}>
                  <td className="whitespace-nowrap px-4 py-2.5"><Tag text={a.category ?? '未分类'} /></td>
                  <td className="max-w-[340px] px-4 py-2.5">
                    <div className="line-clamp-2 text-[13px] font-semibold text-navy-900">{a.title}</div>
                  </td>
                  <td className="px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">{a.summary ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/60">{a.tags.join(' · ') || '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{a.refCount}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      {a.status === 'archived' && <span className="rounded-full bg-navy-900/[0.05] px-2 py-0.5 text-[10px] text-navy-900/50">已归档</span>}
                      <button
                        type="button"
                        className={`text-[11px] hover:underline ${a.status === 'archived' ? 'text-primary' : 'text-muted-foreground hover:text-destructive'}`}
                        onClick={() => void toggleArchive(a.id, a.status === 'archived' ? 'active' : 'archived')}
                      >
                        {a.status === 'archived' ? '恢复' : '归档'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {result.assets.filter((a) => a.kind === 'bid_material').length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-14 text-center text-xs text-muted-foreground">
                    还没有投标素材。中标标书归档后会进这里，供标书生成引用。
                  </td>
                </tr>
              )}
            </Table>
          </Card>
        </div>
      )}

      {/* 材质参数（KB-04/05） */}
      {tab === 'param' && (
        <div className="space-y-3">
          {/* 保存成功后编辑行会收起，提示放在页签级，避免「点完保存什么都没看到」 */}
          {editMsg && editId == null && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] leading-relaxed text-emerald-800">{editMsg}</div>
          )}
          <Card
            title="材质参数库"
            right={
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">老师傅经验结构化 · 供估量计算调用</span>
                <Button size="sm" variant="outline" onClick={() => setEntryKind('material_param')}>
                  <Plus className="mr-1 h-3 w-3" />
                  新增参数
                </Button>
              </div>
            }
          >
            <Table heads={['设备 / 构件', '钢 %', '铜 %', '铝 %', '不锈钢 %', '单重基准', '历史偏差', '操作']}>
              {result.params.map((p) => (
                <Fragment key={p.id}>
                  <tr className="hover:bg-[#FAF8F4]">
                    <td className="px-4 py-2.5">
                      <div className="text-[13px] font-semibold text-navy-900">{p.title}</div>
                      <div className="mt-1 text-[11px] text-muted-foreground">{p.summary.split(' · ')[0]}</div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{p.steelPct ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{p.copperPct ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{p.aluPct ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{p.stainlessPct ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/70">{p.unitWeight ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/60">{p.deviation ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <button type="button" className="text-[11px] font-medium text-primary hover:underline" onClick={() => openParamEdit(p)}>
                        改占比
                      </button>
                    </td>
                  </tr>
                  {editId === p.id && (
                    <tr className="bg-[#FAF8F4]">
                      <td colSpan={8} className="px-4 py-3">
                        <div className="text-[11px] font-medium text-navy-900/75">修改「{p.title}」材质占比（KB-05：保存前先看影响面）</div>
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {([
                            ['steelPct', '钢 %'],
                            ['copperPct', '铜 %'],
                            ['aluPct', '铝 %'],
                            ['stainlessPct', '不锈钢 %'],
                          ] as const).map(([k, label]) => (
                            <label key={k} className="text-[11px] text-muted-foreground">
                              {label}
                              <Input
                                value={editVals[k]}
                                onChange={(e) => setEditVals((v) => ({ ...v, [k]: e.target.value }))}
                                className="mt-1 h-8 text-xs tabular-nums"
                                inputMode="decimal"
                              />
                            </label>
                          ))}
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="outline" onClick={() => void previewImpact(p, editVals)}>
                            预览影响面
                          </Button>
                          <Button size="sm" disabled={editBusy} onClick={() => void saveParam(p)}>
                            {editBusy ? '保存中…' : '保存并联动重算'}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => { setEditId(null); setImpact(null); setEditMsg(null); }}>
                            取消
                          </Button>
                          {editMsg && <span className="text-[11px] text-navy-900/70">{editMsg}</span>}
                        </div>
                        {impact && (
                          <div className="mt-2.5 rounded-lg border border-navy-900/[0.08] bg-white px-3 py-2 text-[11px] leading-relaxed">
                            <div className="font-medium text-navy-900/80">
                              影响面：{impact.affectedCount === 0 ? '当前没有在估项目引用该参数' : `将影响 ${impact.affectedCount} 个在估项目并联动重算金属量`}
                            </div>
                            {impact.affected.length > 0 && (
                              <ul className="mt-1.5 space-y-1">
                                {impact.affected.map((a) => (
                                  <li key={a.id} className="text-[11px] text-navy-900/70">
                                    {a.name}（{a.status}）：铜 {a.before.copperKg ?? '—'} → <b className="text-navy-900">{a.after.copperKg ?? '—'}</b> kg
                                    ，钢 {a.before.steelKg ?? '—'} → <b className="text-navy-900">{a.after.steelKg ?? '—'}</b> kg
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                        {editMsg && impact == null && (
                          <div className="mt-2 text-[11px] text-navy-900/60">{editMsg}</div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {result.params.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-14 text-center text-xs text-muted-foreground">
                    还没有材质参数。每个项目结项回填过磅后，对应设备参数会沉淀到这里。
                  </td>
                </tr>
              )}
            </Table>
            <div className="border-t border-navy-900/[0.06] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
              参数是估量计算的输入：构件 × 单重 × 材质占比 × 折减系数 = 净金属量。改参数会影响所有引用它的在估项目。
            </div>
          </Card>
        </div>
      )}

      {/* 证照与效期（KB-06/07/08） */}
      {tab === 'cert' && (
        <div className="space-y-3">
          {ov && ov.cert.expired > 0 && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-800">
              <b className="font-semibold">有 {ov.cert.expired} 张证照已过期</b>
              ：过期证照在投标侧会被硬拦截，不能用于定稿。{ov.cert.in30 > 0 && `另有 ${ov.cert.in30} 张 30 天内到期。`}
            </div>
          )}
          <Card
            title="证照与资质台账"
            right={
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">过期即失去投标资格，提前 90 天预警</span>
                <Button size="sm" variant="outline" onClick={() => setEntryKind('certificate')}>
                  <Plus className="mr-1 h-3 w-3" />
                  新增证照
                </Button>
              </div>
            }
          >
            <Table heads={['证照名称', '编号', '有效期至', '状态', '被引用', '操作']}>
              {certs.map((c) => (
                <tr key={c.id} className={c.status === 'archived' ? 'opacity-60' : 'hover:bg-[#FAF8F4]'}>
                  <td className="max-w-[320px] px-4 py-2.5">
                    <div className="line-clamp-2 text-[13px] font-semibold text-navy-900">{c.title}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-navy-900/60">{c.certNo ?? '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-navy-900/80">
                    {c.expiresAt ?? '未填'}
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {c.daysLeft == null ? '—' : c.daysLeft < 0 ? `已过期 ${-c.daysLeft} 天` : `剩 ${c.daysLeft} 天`}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${CERT_LEVEL[c.level].cls}`}>
                      {CERT_LEVEL[c.level].label}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-navy-900/75">{c.refCount}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <button
                      type="button"
                      className={`text-[11px] hover:underline ${c.status === 'archived' ? 'text-primary' : 'text-muted-foreground hover:text-destructive'}`}
                      onClick={() => void toggleArchive(c.id, c.status === 'archived' ? 'active' : 'archived')}
                    >
                      {c.status === 'archived' ? '恢复' : '归档'}
                    </button>
                  </td>
                </tr>
              ))}
              {certs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-14 text-center text-xs text-muted-foreground">
                    还没有登记证照。投标资格校验与标书生成都依赖这里的效期。
                  </td>
                </tr>
              )}
            </Table>
            <div className="border-t border-navy-900/[0.06] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
              有效性以<b className="font-medium text-navy-900/75">开标日</b>为准，不是投标截止日；开标日未披露时按截止日 +30 天保守判断。
              已归档证照（KB-10）不参与效期预警与投标校验，可随时恢复；归档不删除引用记录。
            </div>
          </Card>

          {ov && ov.recent.length > 0 && (
            <Card title="最近更新">
              <ul className="divide-y divide-navy-900/[0.05]">
                {ov.recent.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                    <AlertTriangle className="h-3.5 w-3.5 flex-none text-navy-900/30" />
                    <span className="min-w-0 flex-1 truncate text-navy-900/80">{r.title}</span>
                    <span className="flex-none tabular-nums text-[11px] text-muted-foreground">{r.updated_at.slice(0, 10)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {entryKind && (
        <KbEntrySheet
          kind={entryKind}
          open={!!entryKind}
          onOpenChange={(v) => {
            if (!v) setEntryKind(null);
          }}
          onDone={() => {
            void refresh();
            doSearch(q);
          }}
        />
      )}
    </ModulePageShell>
  );
}
