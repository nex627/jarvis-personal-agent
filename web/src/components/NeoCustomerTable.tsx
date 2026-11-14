import { MoreHorizontal } from 'lucide-react';
import type { CrmCustomer, OdooStage } from '../stores/business';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

export type CustomerAction = { label: string; run: () => void; danger?: boolean };

/**
 * 阶段列文案：**一律显示 Odoo 阶段的中文名**（新建/已评估/提案/赢得）。
 * `stage` / `lifecycle_stage` 是引擎内部派生的语义（线索/意向/方案/落地），
 * 只用于预警与计算，不给人看 —— 否则会出现「Odoo 里在提案、页面写方案」两套话术。
 */
export const odooStageLabel = (
  c: Pick<
    CrmCustomer,
    'stage_label' | 'odoo_stage_label' | 'odoo_stage_name' | 'stage' | 'lifecycle_stage'
  >,
) => c.stage_label || c.odoo_stage_label || c.odoo_stage_name || c.stage || c.lifecycle_stage || '未设置';

/** 归属副标题：公海 / 私海 / 归属不明（Odoo 有负责人但本系统认不出是谁） */
export const poolLabel = (c: Pick<CrmCustomer, 'pool' | 'owner_unmapped'>) => {
  if ((c.pool || 'private') === 'public') return '公海客户';
  if (c.owner_unmapped) return '归属不明';
  return '私海客户';
};

export function NeoCustomerTable({ customers, loading, publicView, onOpen, actions, busy, stages, onSetStage, canEdit }: {
  customers: CrmCustomer[]; loading: boolean; publicView: boolean;
  onOpen: (customer: CrmCustomer) => void; actions: (customer: CrmCustomer) => CustomerAction[]; busy: boolean;
  /** Odoo 阶段清单：用于行内「改阶段」菜单 */
  stages?: OdooStage[];
  onSetStage?: (customer: CrmCustomer, stageId: number) => void;
  canEdit?: (customer: CrmCustomer) => boolean;
}) {
  return <section className="nb-customers" aria-label="客户列表">
    <div className="nb-table-caption"><span>客户列表</span><small>{loading ? '正在同步…' : `当前显示 ${customers.length} 位客户`}</small></div>
    <div className="nb-table-scroll"><table>
      <thead><tr><th>客户 / 联系人</th><th>国家与地区</th><th>业务阶段</th><th>{publicView ? '来源' : '下次跟进'}</th><th>{publicView ? '入表时间' : '负责人'}</th><th><span className="sr-only">操作</span></th></tr></thead>
      <tbody>{customers.map((c) => <tr key={c.id}>
        <td><button className="nb-customer-name" onClick={() => onOpen(c)}>{c.name}</button><small>{c.contact_name || '未填写联系人'}{c.industry ? ` · ${c.industry}` : ''}</small></td>
        <td>{c.region || '未填写'}</td><td><span className="nb-stage">{odooStageLabel(c)}</span><small>{poolLabel(c)}</small></td>
        <td>{publicView ? c.source || '未记录' : c.next_follow_up_at?.slice(0, 10) || '未安排'}</td>
        <td>{publicView ? c.created_at ? new Date(c.created_at).toLocaleString('zh-CN', { hour12: false }) : '未记录' : c.owner_name || '未分配'}</td>
        <td><DropdownMenu><DropdownMenuTrigger asChild><button className="nb-button" aria-label={`${c.name}的操作`} disabled={busy}><MoreHorizontal size={17} /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {/* 改阶段：直接列 Odoo 阶段，点一下就切（不必开详情） */}
            {stages && stages.length > 0 && onSetStage && (!canEdit || canEdit(c)) && (
              <>
                <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">切换阶段</DropdownMenuLabel>
                {stages.map((st) => (
                  <DropdownMenuItem
                    key={st.id}
                    disabled={c.odoo_stage_id === st.id}
                    onSelect={() => onSetStage(c, st.id)}
                  >
                    <span className={c.odoo_stage_id === st.id ? 'font-medium' : undefined}>
                      {st.label}
                    </span>
                    {c.odoo_stage_id === st.id && <span className="ml-auto text-[10px] text-muted-foreground">当前</span>}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={() => onOpen(c)}>查看客户档案</DropdownMenuItem>{actions(c).map((action) => <DropdownMenuItem key={action.label} onSelect={action.run} className={action.danger ? 'text-destructive' : undefined}>{action.label}</DropdownMenuItem>)}</DropdownMenuContent>
        </DropdownMenu></td>
      </tr>)}</tbody>
    </table></div>
    {!customers.length && <p className="nb-empty">{loading ? '正在加载客户数据…' : '当前筛选条件下暂无客户'}</p>}
  </section>;
}
