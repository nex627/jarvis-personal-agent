// GEO 监测页签：AI 引擎引用情况的抽样台账。
//
// 前提必须说清楚：GEO 没有公开 API，这里记录的是人工抽查样本，
// 引用率是样本口径，不是全量监测。宁可标「样本」，也不假装有全量数据。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '../../api/client';
import {
  EmptyHint,
  MetricCard,
  Panel,
  Pill,
  STAGE_LABELS,
  TableScroll,
  apiErrorMessage,
  citationMentioned,
  citationCompetitors,
  citationNote,
  citationPromptText,
  citationTime,
  citationUrl,
  formatDateTime,
  formatInt,
  formatPercent,
} from './shared';
import type { GeoCitation, GeoEngineStat, GeoPrompt } from './types';

const BASE = '/api/business/website';

/** GEO 页签入参。 */
export interface GeoTabProps {
  /** 抽查记录变化后刷新概览 KPI。 */
  onChanged: () => Promise<void>;
}

/** 常用 AI 引擎。 */
const ENGINES: Array<{ value: string; label: string }> = [
  { value: 'chatgpt', label: 'ChatGPT' },
  { value: 'perplexity', label: 'Perplexity' },
  { value: 'google_ai_overview', label: 'Google AI Overview' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'copilot', label: 'Copilot' },
  { value: 'other', label: '其他' },
];

/** 引擎中文名。 */
function engineLabel(engine: string | null | undefined): string {
  if (!engine) return '未记引擎';
  const found = ENGINES.find((item) => item.value === engine);
  return found ? found.label : engine;
}

/** 记录抽查草稿。 */
interface CitationDraft {
  promptId: string;
  engine: string;
  mentioned: boolean;
  url: string;
  competitors: string;
  note: string;
}

const EMPTY_CITATION_DRAFT: CitationDraft = {
  promptId: '',
  engine: 'chatgpt',
  mentioned: false,
  url: '',
  competitors: '',
  note: '',
};

export function GeoTab({ onChanged }: GeoTabProps) {
  const [prompts, setPrompts] = useState<GeoPrompt[]>([]);
  const [engines, setEngines] = useState<GeoEngineStat[]>([]);
  const [citations, setCitations] = useState<GeoCitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordDraft, setRecordDraft] = useState<CitationDraft>(EMPTY_CITATION_DRAFT);
  const [recording, setRecording] = useState(false);

  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [promptStage, setPromptStage] = useState('');
  const [promptMarket, setPromptMarket] = useState('');
  const [savingPrompt, setSavingPrompt] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<GeoPrompt | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [promptData, citationData] = await Promise.all([
        api.get<{ prompts: GeoPrompt[]; engines: GeoEngineStat[] }>(`${BASE}/geo/prompts`),
        api
          .get<{ citations: GeoCitation[] }>(`${BASE}/geo/citations`)
          .catch(() => ({ citations: [] })),
      ]);
      setPrompts(promptData.prompts ?? []);
      setEngines(promptData.engines ?? []);
      setCitations(citationData.citations ?? []);
    } catch (err) {
      setError(apiErrorMessage(err, 'GEO 监测数据加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 汇总口径：优先用后端按引擎聚合的数字，缺失时用问题行求和。 */
  const totals = useMemo(() => {
    const checks = engines.length
      ? engines.reduce((sum, item) => sum + (item.checks ?? 0), 0)
      : prompts.reduce((sum, item) => sum + (item.checks ?? 0), 0);
    const cited = engines.length
      ? engines.reduce((sum, item) => sum + (item.citations ?? 0), 0)
      : prompts.reduce((sum, item) => sum + (item.citations ?? 0), 0);
    return {
      checks,
      cited,
      rate: checks > 0 ? (cited / checks) * 100 : null,
    };
  }, [engines, prompts]);

  const sortedCitations = useMemo(
    () =>
      [...citations]
        .sort((a, b) => {
          const left = citationTime(a);
          const right = citationTime(b);
          return (right ? new Date(right).getTime() : 0) - (left ? new Date(left).getTime() : 0);
        })
        .slice(0, 10),
    [citations],
  );

  const promptById = useMemo(() => {
    const map = new Map<string, GeoPrompt>();
    prompts.forEach((prompt) => map.set(prompt.id, prompt));
    return map;
  }, [prompts]);

  /** 抽查记录的问题原文：后端没回 prompt 时用 prompt_id 在问题库里补。 */
  const promptTextFor = (citation: GeoCitation): string => {
    const direct = citationPromptText(citation);
    if (direct !== '未记录问题') return direct;
    if (citation.prompt_id) {
      const found = promptById.get(citation.prompt_id);
      if (found) return found.prompt;
    }
    return direct;
  };

  const openRecord = (prompt: GeoPrompt) => {
    setRecordDraft({ ...EMPTY_CITATION_DRAFT, promptId: prompt.id });
    setRecordOpen(true);
  };

  const submitRecord = async () => {
    if (!recordDraft.promptId) {
      toast.error('请选择要记录的问题');
      return;
    }
    setRecording(true);
    try {
      // 契约主字段：brand_mentioned(0/1) / cited_url / competitors(string[]) / notes。
      // 后端虽然也认 mentioned/url/note 别名，但主字段才是长期契约。
      const competitors = recordDraft.competitors
        .split(/[,，;；\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
      await api.post(`${BASE}/geo/citations`, {
        prompt_id: recordDraft.promptId,
        engine: recordDraft.engine,
        brand_mentioned: recordDraft.mentioned ? 1 : 0,
        cited_url: recordDraft.url.trim() || null,
        competitors,
        notes: recordDraft.note.trim() || null,
      });
      toast.success(recordDraft.mentioned ? '已记录：本次被引用' : '已记录：本次未被引用');
      setRecordOpen(false);
      setRecordDraft(EMPTY_CITATION_DRAFT);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '记录抽查失败'));
    } finally {
      setRecording(false);
    }
  };

  const submitPrompt = async () => {
    if (!promptText.trim()) {
      toast.error('请填写要监测的问题');
      return;
    }
    setSavingPrompt(true);
    try {
      await api.post(`${BASE}/geo/prompts`, {
        prompt: promptText.trim(),
        stage: promptStage.trim() || undefined,
        market: promptMarket.trim() || undefined,
      });
      toast.success('问题已加入 GEO 问题库');
      setPromptOpen(false);
      setPromptText('');
      setPromptStage('');
      setPromptMarket('');
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '新增问题失败'));
    } finally {
      setSavingPrompt(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`${BASE}/geo/prompts/${deleteTarget.id}`);
      toast.success('问题已从监测库删除');
      setDeleteTarget(null);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground">
          抽样记录，不是全量监测：每次在 AI 引擎里问一遍，回来记一条。
        </p>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw className="size-3.5" />
            刷新
          </Button>
          <Button size="sm" variant="outline" onClick={() => setPromptOpen(true)}>
            <Plus className="size-3.5" />
            新增问题
          </Button>
          <Button
            size="sm"
            disabled={prompts.length === 0}
            onClick={() => {
              const first = prompts[0];
              if (first) openRecord(first);
            }}
          >
            <Upload className="size-3.5" />
            记录抽查
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <p>{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载 GEO 抽查记录…
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricCard
              label="抽查总次数"
              icon={<Upload className="size-3.5" />}
              value={formatInt(totals.checks)}
              hint={`覆盖 ${formatInt(prompts.length)} 个问题`}
            />
            <MetricCard
              label="引用率（样本）"
              icon={<Bot className="size-3.5" />}
              value={formatPercent(totals.rate)}
              hint={`被引用 ${formatInt(totals.cited)} 次 / 抽查 ${formatInt(totals.checks)} 次`}
              tone={totals.rate !== null && totals.rate > 0 ? 'good' : 'default'}
            />
            <MetricCard
              label="监测问题数"
              icon={<Bot className="size-3.5" />}
              value={formatInt(prompts.length)}
              hint="覆盖选型、认证、交期、对比等买家问题"
            />
          </div>

          <div className="space-y-3">
            <Panel title="按引擎" icon={<Bot className="size-4" />} bodyClassName="px-0 py-0" className="xl:max-w-2xl">
              {engines.length === 0 ? (
                <div className="p-4">
                  <EmptyHint text="还没有分引擎数据" hint="记录一次抽查后自动按引擎聚合。" />
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="px-4 py-2 font-medium">引擎</th>
                      <th className="px-2 py-2 text-right font-medium">抽查</th>
                      <th className="px-2 py-2 text-right font-medium">引用</th>
                      <th className="px-4 py-2 text-right font-medium">引用率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {engines.map((item) => (
                      <tr key={item.engine} className="border-b last:border-0">
                        <td className="px-4 py-2">{engineLabel(item.engine)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {formatInt(item.checks)}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {formatInt(item.citations)}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">
                          {formatPercent(item.rate)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>

            <Panel
              title="问题库"
              icon={<Bot className="size-4" />}
              bodyClassName="px-0 py-0"
              action={
                <span className="text-[11px] text-muted-foreground">
                  共 {formatInt(prompts.length)} 个
                </span>
              }
            >
              {prompts.length === 0 ? (
                <div className="p-4">
                  <EmptyHint
                    text="还没有监测问题"
                    hint="把买家会问 AI 的问题加进来（选型、认证、MOQ、交期、对比）。"
                  />
                </div>
              ) : (
                <TableScroll>
                  <table className="w-full min-w-[1000px] text-xs">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="px-4 py-2 font-medium">问题</th>
                        <th className="whitespace-nowrap px-2 py-2 font-medium">阶段</th>
                        <th className="whitespace-nowrap px-2 py-2 font-medium">市场</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">抽查</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">被引用</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">引用率</th>
                        <th className="whitespace-nowrap px-2 py-2 font-medium">最近抽查</th>
                        <th className="whitespace-nowrap px-4 py-2 text-right font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {prompts.map((prompt) => (
                        <tr key={prompt.id} className="border-b last:border-0 hover:bg-muted/30">
                          <td className="max-w-[280px] px-4 py-2">
                            <p className="truncate" title={prompt.prompt}>
                              {prompt.prompt}
                            </p>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                            {STAGE_LABELS[prompt.stage ?? ''] ?? prompt.stage ?? '—'}
                          </td>
                          <td className="px-2 py-2 text-muted-foreground">
                            {prompt.market || '—'}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums">
                            {formatInt(prompt.checks)}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums">
                            {formatInt(prompt.citations)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                            <Pill
                              className="whitespace-nowrap"
                              tone={
                                prompt.rate !== null && prompt.rate > 0 ? 'good' : 'muted'
                              }
                            >
                              {formatPercent(prompt.rate)}
                            </Pill>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                            {formatDateTime(prompt.last_checked_at)}
                          </td>
                          <td className="px-4 py-2">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => openRecord(prompt)}
                              >
                                <Upload className="size-3" />
                                记录抽查
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                className="text-muted-foreground hover:text-red-600"
                                aria-label="删除问题"
                                onClick={() => setDeleteTarget(prompt)}
                              >
                                <Trash2 className="size-3" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              )}
            </Panel>
          </div>

          <Panel title="最近抽查（倒序 10 条）" icon={<Upload className="size-4" />}>
            {sortedCitations.length === 0 ? (
              <EmptyHint
                text="还没有抽查记录"
                hint="去 ChatGPT 或 Perplexity 问一遍问题库里的问题，回来点「记录抽查」。"
              />
            ) : (
              <ul className="divide-y">
                {sortedCitations.map((citation, index) => {
                  const url = citationUrl(citation);
                  const competitors = citationCompetitors(citation);
                  const note = citationNote(citation);
                  return (
                    <li key={citation.id ?? `${index}`} className="py-2">
                      <div className="flex items-center gap-2">
                        <Pill tone={citationMentioned(citation) ? 'good' : 'muted'}>
                          {citationMentioned(citation) ? '已引用' : '未引用'}
                        </Pill>
                        <span className="min-w-0 flex-1 truncate text-xs">
                          {promptTextFor(citation)}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {engineLabel(citation.engine)} · {formatDateTime(citationTime(citation))}
                        </span>
                      </div>
                      {(url || competitors || note) && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-1 text-[10px] text-muted-foreground">
                          {url && (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex items-center gap-1 text-primary hover:underline"
                            >
                              <ExternalLink className="size-2.5" />
                              引用页面
                            </a>
                          )}
                          {competitors && <span>出现竞品：{competitors}</span>}
                          {note && <span>{note}</span>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </>
      )}

      <p className="rounded-lg border border-dashed px-3 py-2 text-[11px] leading-4 text-muted-foreground">
        口径说明：GEO（生成式引擎优化）没有公开 API，也无法全量抓取 AI 回答。
        本页数据来自人工抽样：同一问题在不同引擎、不同时间问的结果会变，
        引用率只代表样本比例，请按趋势看，不要当绝对值。
      </p>

      {/* 记录抽查 */}
      <Dialog
        open={recordOpen}
        onOpenChange={(open) => {
          setRecordOpen(open);
          if (!open) setRecordDraft(EMPTY_CITATION_DRAFT);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>记录一次抽查</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="geo-prompt">
                问题
              </label>
              <select
                id="geo-prompt"
                className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                value={recordDraft.promptId}
                onChange={(event) =>
                  setRecordDraft((prev) => ({ ...prev, promptId: event.target.value }))
                }
              >
                <option value="">请选择问题</option>
                {prompts.map((prompt) => (
                  <option key={prompt.id} value={prompt.id}>
                    {prompt.prompt}
                  </option>
                ))}
              </select>
              {recordDraft.promptId && promptById.get(recordDraft.promptId) && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  已抽查 {formatInt(promptById.get(recordDraft.promptId)?.checks)} 次 · 被引用{' '}
                  {formatInt(promptById.get(recordDraft.promptId)?.citations)} 次
                </p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="geo-engine">
                引擎
              </label>
              <select
                id="geo-engine"
                className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                value={recordDraft.engine}
                onChange={(event) =>
                  setRecordDraft((prev) => ({ ...prev, engine: event.target.value }))
                }
              >
                {ENGINES.map((engine) => (
                  <option key={engine.value} value={engine.value}>
                    {engine.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between rounded-lg border px-3 py-2">
              <div>
                <p className="text-xs font-medium">回答里提到了我们的品牌/站点</p>
                <p className="text-[11px] text-muted-foreground">
                  只看是否出现品牌名或域名，不看排名位置。
                </p>
              </div>
              <Switch
                checked={recordDraft.mentioned}
                onCheckedChange={(checked) =>
                  setRecordDraft((prev) => ({ ...prev, mentioned: checked }))
                }
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="geo-url">
                引用页面 URL（可选）
              </label>
              <Input
                id="geo-url"
                placeholder="https://www.example.com/products/slip-on-flange"
                value={recordDraft.url}
                onChange={(event) =>
                  setRecordDraft((prev) => ({ ...prev, url: event.target.value }))
                }
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="geo-competitors">
                出现的竞品（逗号分隔，可选）
              </label>
              <Input
                id="geo-competitors"
                placeholder="如 ABC Steel, XYZ Flange"
                value={recordDraft.competitors}
                onChange={(event) =>
                  setRecordDraft((prev) => ({ ...prev, competitors: event.target.value }))
                }
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="geo-note">
                证据 / 备注（可选）
              </label>
              <Textarea
                id="geo-note"
                rows={3}
                placeholder="如：回答引用了我们的 FAQ 页，但没提品牌名"
                value={recordDraft.note}
                onChange={(event) =>
                  setRecordDraft((prev) => ({ ...prev, note: event.target.value }))
                }
              />
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRecordOpen(false)}>
              取消
            </Button>
            <Button disabled={recording || !recordDraft.promptId} onClick={() => void submitRecord()}>
              {recording && <Loader2 className="size-3.5 animate-spin" />}
              保存记录
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 新增问题 */}
      <Dialog open={promptOpen} onOpenChange={setPromptOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>新增监测问题</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="new-prompt">
                问题（买家会怎么问 AI）
              </label>
              <Textarea
                id="new-prompt"
                rows={3}
                placeholder="如 how to choose a reliable flange manufacturer in China"
                value={promptText}
                onChange={(event) => setPromptText(event.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="new-stage">
                  采购阶段
                </label>
                <Input
                  id="new-stage"
                  placeholder="如 选型 / 比价 / 验厂"
                  value={promptStage}
                  onChange={(event) => setPromptStage(event.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="new-market">
                  市场
                </label>
                <Input
                  id="new-market"
                  placeholder="如 US / DE"
                  value={promptMarket}
                  onChange={(event) => setPromptMarket(event.target.value)}
                />
              </div>
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPromptOpen(false)}>
              取消
            </Button>
            <Button disabled={savingPrompt} onClick={() => void submitPrompt()}>
              {savingPrompt && <Loader2 className="size-3.5 animate-spin" />}
              加入问题库
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删除问题 */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除监测问题</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            将删除「{deleteTarget?.prompt}」及其抽查记录，历史引用率会随之变化。此操作不可撤销。
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void submitDelete()}>
              {deleting && <Loader2 className="size-3.5 animate-spin" />}
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
