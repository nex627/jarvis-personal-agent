/**
 * 客户列表 `/crm/customers`（docs/137 第三轮 + docs/145 §2.0 #3，对齐原型 customerListPage）
 *
 * 原型：三视图（我的客户 / 团队客户 / 回收站）+ 阶段 / 意向 / 等级筛选 + 13 列表格 + 批量操作。
 * 列口径（2026-11-23 老牛定「先占位」）：原型 13 列**一列不裁**，模型没字段的用 `—` 占位，
 * 有真值的照填：
 *   - 等级 / AI 评分 / 微信：CrmCustomer 无此字段 → `—`；
 *   - 邮箱：有 `email` 真值（Odoo email_from 回落），填真实值；微信仍 `—`；
 *   - 最近跟进 / 下次：模型只有 `next_follow_up_at`（下次），最近跟进那一行 `—`；
 *   - 其余（客户 / 阶段 / 意向·概率 / 来源 / 国家地区 / 负责人 / 预算·加权）真实值。
 * 「导入」现有系统未实现 → 顶栏占位；「批量转移」管理员可用（真实调 assign），
 * 「批量打标签」现有接口只能逐条改，先占位提示。
 *
 * 搜索框在顶栏（原型的 topbar），本页只消费 store 里的关键词，不再重复摆一个输入框。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Plus, RefreshCw, Search as SearchIcon, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import type { CrmCustomer, OdooStage } from '@/stores/business';
import { useCrmTopbarStore } from '@/stores/crm-topbar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { CustomerAction } from '@/components/NeoCustomerTable';
import { odooStageLabel } from '@/components/NeoCustomerTable';
import { parseBudgetWan, fmtWan } from '@/utils/finance';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MoreHorizontal } from 'lucide-react';
import { EmptyHint, PageBody, Panel, TABLE, TD, TH, TR } from './crm-ui';

export type CustomerListView = 'mine' | 'team' | 'recycle';

export interface CrmCustomerListPageProps {
  customers: CrmCustomer[];
  loading: boolean;
  /** 当前数据是否来自回收站查询 */
  trashed: boolean;
  isAdmin: boolean;
  myId?: string;
  stages: OdooStage[];
  mineCount: number;
  teamCount: number;
  recycleCount: number | null;
  /** URL 带来的初始阶段筛选（工作台点阶段漏斗 → /crm/customers?stage=提案） */
  initialStage?: string;
  onOpen: (c: CrmCustomer) => void;
  actionsFor: (c: CrmCustomer) => CustomerAction[];
  onCreate: () => void;
  onImport: () => void;
  onExport: () => void;
  /** 切换回收站：true=加载已删除客户，false=回到正常列表 */
  onTrashChange: (trashed: boolean) => void;
  onRestore: (c: CrmCustomer) => void;
  onBulkTransfer: (ids: string[]) => void;
  onSwitchCustoms: () => void;
}

const isPrivate = (c: CrmCustomer) => (c.pool || 'private') !== 'public';

const INTENT_OPTIONS = ['高', '中', '低'];

function viewTabClass(active: boolean) {
  return [
    'flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    active
      ? 'bg-accent font-semibold text-accent-foreground'
      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
  ].join(' ');
}

export function CrmCustomerListPage({
  customers,
  loading,
  trashed,
  isAdmin,
  myId,
  stages,
  mineCount,
  teamCount,
  recycleCount,
  initialStage,
  onOpen,
  actionsFor,
  onCreate,
  onImport,
  onExport,
  onTrashChange,
  onRestore,
  onBulkTransfer,
  onSwitchCustoms,
}: CrmCustomerListPageProps) {
  const search = useCrmTopbarStore((s) => s.search);
  // 默认落「我的客户」；管理员／平台账号名下没有客户时直接给「团队客户」，不让人先看到一屏空表
  const [view, setView] = useState<CustomerListView>(
    trashed ? 'recycle' : mineCount === 0 && teamCount > 0 ? 'team' : 'mine',
  );
  const [stageFilter, setStageFilter] = useState('all');
  const [intentFilter, setIntentFilter] = useState('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // 从工作台点阶段漏斗进来时，URL 上带着 ?stage=xxx
  useEffect(() => {
    if (initialStage) {
      setStageFilter(initialStage);
      setView('team');
    }
  }, [initialStage]);

  // 数据晚到：名下确实没有客户、但团队有客户时，别把用户按在一屏空表上
  useEffect(() => {
    if (!trashed && mineCount === 0 && teamCount > 0) {
      setView((v) => (v === 'mine' ? 'team' : v));
    }
  }, [mineCount, teamCount, trashed]);

  // 外部切换回收站后，视图跟着走（避免"在回收站 tab 但看的是私海数据"）
  useEffect(() => {
    if (trashed) setView('recycle');
    else setView((v) => (v === 'recycle' ? 'mine' : v));
  }, [trashed]);

  const switchView = (next: CustomerListView) => {
    setSelected(new Set());
    if (next === 'recycle') {
      setView('recycle');
      if (!trashed) onTrashChange(true);
      return;
    }
    setView(next);
    if (trashed) onTrashChange(false);
  };

  const q = search.trim().toLowerCase();

  const rows = useMemo(() => {
    if (view === 'recycle') {
      if (!q) return customers;
      return customers.filter((c) =>
        [c.name, c.contact_name, c.industry, c.region, c.owner_name]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      );
    }
    return customers.filter((c) => {
      if (!isPrivate(c)) return false;
      if (view === 'mine' && c.owner_user_id !== myId) return false;
      if (stageFilter !== 'all' && odooStageLabel(c) !== stageFilter) return false;
      if (intentFilter !== 'all' && (c.intent_level || '') !== intentFilter) return false;
      if (!q) return true;
      return [c.name, c.contact_name, c.email, c.region, c.industry, c.source, c.owner_name]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [customers, view, myId, q, stageFilter, intentFilter]);

  const stageLabels = useMemo(
    () => (stages.length ? stages.map((s) => s.label) : []),
    [stages],
  );

  const allChecked = rows.length > 0 && rows.every((c) => selected.has(c.id));
  const toggleAll = () => {
    if (allChecked) setSelected(new Set());
    else setSelected(new Set(rows.map((c) => c.id)));
  };
  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const recycle = view === 'recycle';

  return (
    <PageBody>
      <Panel
        title={recycle ? '客户回收站' : '客户列表'}
        subtitle={
          recycle
            ? '已删除的客户先放这里，恢复后回到团队客户列表；超过保留期的记录由后台清理。'
            : '一个客户一条主记录，从列表进入客户 360，不用在多个模块之间拼信息。'
        }
        action={
          <div className="flex items-center gap-1">
            <button type="button" onClick={onSwitchCustoms} className="text-xs font-medium text-muted-foreground hover:text-foreground">
              海关线索
            </button>
          </div>
        }
      >
        {/* 视图 + 筛选 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
          <div className="flex items-center gap-1">
            <button type="button" className={viewTabClass(view === 'mine')} onClick={() => switchView('mine')}>
              我的客户
              <span className="rounded-full bg-background/60 px-1.5 text-xs tabular-nums">{mineCount}</span>
            </button>
            <button type="button" className={viewTabClass(view === 'team')} onClick={() => switchView('team')}>
              团队客户
              <span className="rounded-full bg-background/60 px-1.5 text-xs tabular-nums">{teamCount}</span>
            </button>
            <button type="button" className={viewTabClass(view === 'recycle')} onClick={() => switchView('recycle')}>
              回收站
              {recycleCount != null && (
                <span className="rounded-full bg-background/60 px-1.5 text-xs tabular-nums">{recycleCount}</span>
              )}
            </button>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!recycle && (
              <>
                <label className="sr-only" htmlFor="crm-stage-filter">阶段</label>
                <select
                  id="crm-stage-filter"
                  value={stageFilter}
                  onChange={(e) => setStageFilter(e.target.value)}
                  className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
                >
                  <option value="all">全部阶段</option>
                  {stageLabels.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>

                <label className="sr-only" htmlFor="crm-intent-filter">意向</label>
                <select
                  id="crm-intent-filter"
                  value={intentFilter}
                  onChange={(e) => setIntentFilter(e.target.value)}
                  className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
                >
                  <option value="all">全部意向</option>
                  {INTENT_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}意向</option>
                  ))}
                </select>

                <label className="sr-only" htmlFor="crm-level-filter">等级</label>
                <select
                  id="crm-level-filter"
                  value="all"
                  onChange={(e) => {
                    if (e.target.value !== 'all') toast.info('客户等级字段未接入，暂无法按等级筛选');
                  }}
                  className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
                >
                  <option value="all">全部等级</option>
                  <option value="A">A 级</option>
                  <option value="B">B 级</option>
                  <option value="C">C 级</option>
                </select>

                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => {
                    setStageFilter('all');
                    setIntentFilter('all');
                    useCrmTopbarStore.getState().setSearch('');
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  重置
                </Button>
              </>
            )}
            {recycle && (
              <Button variant="outline" size="sm" className="h-8" onClick={() => switchView('team')}>
                返回客户列表
              </Button>
            )}
          </div>
        </div>

        {/* 批量操作条：只在有选中项时出现，避免常驻一排死按钮 */}
        {selected.size > 0 && !recycle && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-secondary px-5 py-2.5">
            <span className="text-[13px] font-medium text-foreground">
              已选 {selected.size} 位客户
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => {
                if (!isAdmin) {
                  toast.info('批量转移仅管理员可用');
                  return;
                }
                onBulkTransfer(Array.from(selected));
              }}
            >
              批量转移
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => toast.info('批量打标签：现有接口只能逐条改标签，后续版本提供批量入口')}
            >
              批量打标签
            </Button>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
          </div>
        )}

        {/* 表格 */}
        {rows.length === 0 ? (
          <EmptyHint
            title={
              loading
                ? '正在加载客户…'
                : recycle
                  ? '回收站是空的'
                  : q || stageFilter !== 'all' || intentFilter !== 'all'
                    ? '没有匹配的客户'
                    : '还没有客户档案'
            }
            hint={
              loading
                ? undefined
                : recycle
                  ? '从客户 360 删除的客户会先进入这里，30 天内可恢复。'
                  : q || stageFilter !== 'all' || intentFilter !== 'all'
                    ? '换个关键词，或把筛选条件重置。'
                    : '先建第一条客户，之后的报价、订单、跟进都挂在这条主记录上。'
            }
            action={
              !loading && !recycle && !q && stageFilter === 'all' && intentFilter === 'all' ? (
                <Button size="sm" className="gap-1.5" onClick={onCreate}>
                  <Plus className="size-4" />
                  新建客户
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead className="bg-secondary">
                <tr>
                  {!recycle && isAdmin && (
                    <th className={`${TH} w-10`}>
                      <Checkbox checked={allChecked} onCheckedChange={toggleAll} aria-label="全选客户" />
                    </th>
                  )}
                  <th className={TH}>客户</th>
                  <th className={TH}>等级</th>
                  <th className={TH}>阶段</th>
                  {!recycle && <th className={TH}>意向 / 概率</th>}
                  {!recycle && <th className={TH}>AI 评分</th>}
                  <th className={TH}>来源</th>
                  {!recycle && <th className={TH}>邮箱 / 微信</th>}
                  <th className={TH}>国家 / 地区</th>
                  <th className={TH}>{recycle ? '原负责人' : '负责人'}</th>
                  {!recycle && <th className={TH}>最近跟进 / 下次</th>}
                  {!recycle && <th className={TH}>商机金额 / 加权</th>}
                  <th className={`${TH} text-right`}>{recycle ? '删除 / 操作' : '操作'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const won = !!c.odoo_is_won;
                  const weighted = parseBudgetWan(c.budget_estimate) * ((c.deal_probability ?? 0) / 100);
                  const overdue =
                    !!c.next_follow_up_at &&
                    new Date(c.next_follow_up_at) < new Date() &&
                    !won;
                  return (
                    <tr
                      key={c.id}
                      className={`${TR} cursor-pointer`}
                      onClick={() => onOpen(c)}
                    >
                      {!recycle && isAdmin && (
                        <td className={TD} onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selected.has(c.id)}
                            onCheckedChange={() => toggleOne(c.id)}
                            aria-label={`选择 ${c.name}`}
                          />
                        </td>
                      )}
                      <td className={TD}>
                        {/* 【docs/142 P1】客户名直接进 360 整页；行其它位置仍开抽屉（存量动线不动） */}
                        <Link
                          to={`/crm/customers/${encodeURIComponent(c.id)}`}
                          onClick={(e) => e.stopPropagation()}
                          className="block max-w-[220px] truncate font-medium text-foreground hover:text-brand-600 hover:underline"
                        >
                          {c.name}
                        </Link>
                        <span className="mt-0.5 block max-w-[220px] truncate text-xs text-muted-foreground">
                          {c.id} · {c.industry || '行业未填'}
                        </span>
                      </td>
                      {/* 等级：原型 A/B/C，模型无字段 → 占位 */}
                      <td className={TD}><span className="text-muted-foreground">—</span></td>
                      <td className={TD}>
                        <span className="inline-flex rounded-full bg-secondary px-2 py-0.5 text-xs text-foreground">
                          {odooStageLabel(c)}
                        </span>
                      </td>
                      {!recycle && (
                        <td className={TD}>
                          <span className="inline-flex rounded-full bg-secondary px-2 py-0.5 text-xs text-foreground">
                            {c.intent_level ? `${c.intent_level}意向` : '未评估'}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            成交概率 {c.deal_probability ?? '—'}%
                          </span>
                        </td>
                      )}
                      {/* AI 评分：原型有分值 + 更新时间，模型无字段 → 占位 */}
                      {!recycle && (
                        <td className={TD}>
                          <span className="text-muted-foreground">—</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">—</span>
                        </td>
                      )}
                      <td className={TD}>
                        <span className="block max-w-[140px] truncate">{c.source || '未记录'}</span>
                      </td>
                      {/* 邮箱 / 微信：email 有真值，微信模型无字段 → 占位 */}
                      {!recycle && (
                        <td className={TD}>
                          <span className="block max-w-[180px] truncate text-xs">{c.email || '—'}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">微信 —</span>
                        </td>
                      )}
                      <td className={TD}>
                        <span className="block max-w-[120px] truncate">{c.region || '未填写'}</span>
                      </td>
                      <td className={TD}>
                        <span className="block max-w-[100px] truncate">
                          {c.owner_name || (c.pool === 'public' ? '公海' : '未分配')}
                        </span>
                      </td>
                      {/* 最近跟进 / 下次：模型只有 next_follow_up_at（下次），最近跟进那行占位 */}
                      {!recycle && (
                        <td className={TD}>
                          <span className="block text-muted-foreground">最近 —</span>
                          <span className={overdue ? 'mt-0.5 block text-xs font-medium text-destructive' : 'mt-0.5 block text-xs text-muted-foreground'}>
                            下次 {c.next_follow_up_at ? c.next_follow_up_at.slice(0, 10) : '未安排'}
                            {overdue ? ' · 已逾期' : ''}
                          </span>
                        </td>
                      )}
                      {!recycle && (
                        <td className={TD}>
                          <span className="block tabular-nums">{c.budget_estimate || '—'}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                            加权 {fmtWan(weighted)}
                          </span>
                        </td>
                      )}
                      <td className={`${TD} text-right`}>
                        {recycle ? (
                          <div className="flex items-center justify-end gap-2">
                            <span className="text-xs text-muted-foreground">
                              {c.deleted_at ? c.deleted_at.slice(0, 10) : '—'}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 gap-1"
                              onClick={(e) => {
                                e.stopPropagation();
                                onRestore(c);
                              }}
                            >
                              <RefreshCw className="size-3" />
                              恢复
                            </Button>
                          </div>
                        ) : (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                aria-label={`${c.name}的操作`}
                                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <MoreHorizontal className="size-4" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                              <DropdownMenuItem onSelect={() => onOpen(c)}>查看客户 360</DropdownMenuItem>
                              {actionsFor(c).map((a) => (
                                <DropdownMenuItem
                                  key={a.label}
                                  onSelect={a.run}
                                  className={a.danger ? 'text-destructive' : undefined}
                                >
                                  {a.label}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 表脚：说明当前口径，不写"最近同步：刚刚"这种假话 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
          <span>
            {recycle
              ? `回收站 ${rows.length} 位客户`
              : `当前显示 ${rows.length} 位 · 我的 ${mineCount} 位 / 团队 ${teamCount} 位`}
          </span>
          <span className="flex items-center gap-3">
            {!recycle && (
              <>
                <button type="button" onClick={onExport} className="inline-flex items-center gap-1 hover:text-foreground">
                  <Download className="size-3.5" />
                  导出当前数据
                </button>
                <button type="button" onClick={onImport} className="inline-flex items-center gap-1 hover:text-foreground">
                  <Upload className="size-3.5" />
                  导入
                </button>
              </>
            )}
            {recycle && (
              <span className="inline-flex items-center gap-1">
                <Trash2 className="size-3.5" />
                恢复后回到团队客户列表
              </span>
            )}
          </span>
        </div>
      </Panel>

      {/* 搜索提示：关键词来自顶栏，这里只说明"搜的是什么"，避免用户以为页内还有搜索框 */}
      {search.trim() && (
        <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
          <SearchIcon className="size-3.5" />
          正在按「{search.trim()}」过滤 · 清空顶栏搜索框即可恢复
        </p>
      )}
    </PageBody>
  );
}
