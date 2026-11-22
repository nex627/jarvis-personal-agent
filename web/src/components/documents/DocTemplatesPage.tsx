/**
 * 模板与规则（`/documents/templates`，原型 `docTemplatesPage`）
 *
 * 原型的「模板库」和「单证规则」是两张独立的表（`document_templates` / `document_rules`），
 * 我们**没有这两张表**，但有两张语义重合的现有表，直接复用而不另建：
 *
 *   模板库   ← `trade_document_types`（`/documents/types`）
 *             它定义每类单证的代码、签发方、必填字段、有效期——这就是"模板"的实际内容。
 *   单证规则 ← `trade_document_checklists`（`/documents/checklists`）
 *             它定义「贸易术语 × 目的国 → 必备单证」，正是齐套引擎在用的那份规则。
 *
 * 这么做的好处：**页面上看到的规则就是引擎实际执行的规则**，不会出现"规则页写着要 CO、
 * 引擎却没校验 CO"的情况。代价是有两列对不上原型：
 *
 *   - 模板库的「适用范围」→ 改显示「签发方」（数据里有 `issuer_kind`，没有"适用范围"）
 *   - 规则库的「付款方式」→ 我们的规则没有这一维（只有术语 × 目的国），显示「—」并说明
 *
 * 两处都在表下写明了。宁可列头改得诚实，也不要为了对齐原型塞假列。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  FileStack,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CARD, EmptyHint, PageBody, Stat, StatGrid, TABLE, TD, TH, TR } from '@/components/biz/ui';
import {
  listChecklists,
  listDocumentTypes,
  type DocumentType,
} from '@/services/documents-api';
import { DocViewTabs } from './DocViewTabs';

type Tab = 'templates' | 'rules' | 'versions';

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'templates', label: '模板库' },
  { key: 'rules', label: '单证规则' },
  { key: 'versions', label: '变更记录' },
];

/**
 * 签发方：`issuer_kind` 的实际取值只有这四种（实测 `/documents/types` 的 10 条字典：
 * us / forwarder / authority / third_party）。兜底显示原值，不猜。
 */
const ISSUER_LABEL: Record<string, string> = {
  us: '我方自制',
  forwarder: '货代出具',
  authority: '官方机构',
  third_party: '第三方',
};

interface ChecklistRow {
  id: string;
  name: string;
  trade_term: string | null;
  dest_country: string | null;
  required: string[];
  active: number;
}

export function DocTemplatesPage() {
  const navigate = useNavigate();
  const [types, setTypes] = useState<DocumentType[]>([]);
  const [rules, setRules] = useState<ChecklistRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('templates');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [typesRes, rulesRes] = await Promise.all([
        listDocumentTypes(),
        listChecklists().catch(() => null),
      ]);
      setTypes(typesRes.types ?? []);
      setRules((rulesRes?.checklists ?? []) as unknown as ChecklistRow[]);
    } catch (err) {
      toast.error(`模板加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const typeName = useMemo(() => {
    const map = new Map(types.map((t) => [t.code, t.name]));
    return (code: string) => map.get(code) ?? code;
  }, [types]);

  const activeCount = types.filter((t) => t.active).length;
  const inactiveCount = types.length - activeCount;

  return (
    <PageBody>
      <DocViewTabs value="templates" />

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            TEMPLATES & RULES
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-foreground">模板与规则</h1>
          <p className="mt-1 text-[11px] text-muted-foreground">
            模板决定一份单证长什么样（代码 / 签发方 / 必填字段），规则决定一张订单到底需要哪些单证。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-[11px]"
            onClick={() => navigate('/documents')}
          >
            <ArrowLeft className="mr-1 size-3" /> 返回单证包
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void load()}>
            <RefreshCw className={['mr-1 size-3', loading ? 'animate-spin' : ''].join(' ')} /> 刷新
          </Button>
        </div>
      </header>

      <StatGrid>
        <Stat
          icon={FileStack}
          label="启用模板"
          value={loading ? '—' : activeCount}
          meta={`共 ${types.length} 类单证`}
          tone="bronze"
        />
        <Stat
          icon={Layers}
          label="单证规则"
          value={loading ? '—' : rules.length}
          meta="按贸易术语 × 目的国"
          tone="navy"
        />
        <Stat
          icon={Sparkles}
          label="本月自动生成"
          value="—"
          meta="缺生成流水表"
          tone="amber"
        />
        <Stat
          icon={TriangleAlert}
          label="停用模板"
          value={loading ? '—' : inactiveCount}
          meta={inactiveCount ? '停用后不参与齐套校验' : '全部启用'}
          tone={inactiveCount ? 'red' : 'green'}
        />
      </StatGrid>

      <div className="flex flex-wrap items-center gap-1 border-b border-border/60">
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={active ? 'page' : undefined}
              className={[
                '-mb-px border-b-2 px-3 py-2 text-[13px] font-medium transition-colors',
                active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              {t.label}
              {t.key === 'templates' && types.length > 0 && (
                <span className="ml-1 text-[10px] tabular-nums text-muted-foreground">{types.length}</span>
              )}
              {t.key === 'rules' && rules.length > 0 && (
                <span className="ml-1 text-[10px] tabular-nums text-muted-foreground">{rules.length}</span>
              )}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className={[CARD, 'flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground'].join(' ')}>
          <Loader2 className="size-4 animate-spin" /> 正在读取模板与规则…
        </div>
      ) : tab === 'templates' ? (
        <TemplatesTab types={types} onPreview={(t) => toast.info(`${t.name}：字段结构 ${t.required_fields.join(' / ') || '—'}`)} />
      ) : tab === 'rules' ? (
        <RulesTab rules={rules} typeName={typeName} />
      ) : (
        <div className={[CARD, 'overflow-hidden'].join(' ')}>
          <EmptyHint
            title="变更记录未接入"
            hint="模板与规则目前直接读单证类型表与清单表，没有独立的变更日志表。改动留痕需要新增 document_template_logs（docs/142 §4 契约）。"
          />
        </div>
      )}
    </PageBody>
  );
}

function TemplatesTab({
  types,
  onPreview,
}: {
  types: DocumentType[];
  onPreview: (t: DocumentType) => void;
}) {
  if (types.length === 0) {
    return (
      <div className={[CARD, 'overflow-hidden'].join(' ')}>
        <EmptyHint
          title="单证类型表为空"
          hint="单证类型是齐套校验的字典基础。为空时，任何订单都无法判定必备单证。"
        />
      </div>
    );
  }

  return (
    <section className={[CARD, 'overflow-hidden'].join(' ')}>
      <div className="overflow-x-auto">
        <table className={TABLE}>
          <thead>
            <tr className="border-b border-border/60">
              <th className={TH}>模板</th>
              <th className={TH}>代码</th>
              <th className={TH}>版本</th>
              <th className={TH}>必填字段</th>
              <th className={TH}>签发方</th>
              <th className={TH}>有效期</th>
              <th className={TH}>最近更新</th>
              <th className={TH}>状态</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.code} className={TR}>
                <td className={TD}>
                  <span className="block text-[13px] font-medium text-foreground">{t.name}</span>
                  {/* 副行不再放 required_fields 的英文键名（doc_no / buyer…）：对业务是噪音，
                      字段数看右侧「必填字段」列。要看具体字段点行尾「字段结构」 */}
                </td>
                <td className={[TD, 'text-[12px] text-muted-foreground'].join(' ')}>{t.code}</td>
                <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>—</td>
                <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                  {t.required_fields.length}
                </td>
                <td className={[TD, 'text-[13px]'].join(' ')}>
                  {ISSUER_LABEL[t.issuer_kind] ?? t.issuer_kind}
                </td>
                <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                  {t.validity_days ? `${t.validity_days} 天` : '长期'}
                </td>
                <td className={[TD, 'text-[13px]'].join(' ')}>—</td>
                <td className={TD}>
                  <span
                    className={[
                      'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                      t.active ? 'bg-success-bg text-success' : 'bg-secondary text-muted-foreground',
                    ].join(' ')}
                  >
                    {t.active ? '启用' : '停用'}
                  </span>
                </td>
                <td className={[TD, 'text-right'].join(' ')}>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => onPreview(t)}
                  >
                    字段结构
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
        本表读的是单证类型字典（齐套引擎实际使用的字段定义）。「版本 / 最近更新」需要变更日志表才有值，
        当前显示「—」；模板编辑与新建需要写接口，暂未开放。
      </p>
    </section>
  );
}

function RulesTab({
  rules,
  typeName,
}: {
  rules: ChecklistRow[];
  typeName: (code: string) => string;
}) {
  if (rules.length === 0) {
    return (
      <div className={[CARD, 'overflow-hidden'].join(' ')}>
        <EmptyHint
          title="规则库为空"
          hint="没有规则时，齐套校验会回落到「必须有 CI / PL / BL」，可能漏掉目的国要求的产地证等单证。"
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <section className={[CARD, 'overflow-hidden'].join(' ')}>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <thead>
              <tr className="border-b border-border/60">
                <th className={TH}>市场</th>
                <th className={TH}>贸易条款</th>
                <th className={TH}>付款方式</th>
                <th className={TH}>必备单证</th>
                <th className={TH}>说明</th>
                <th className={TH} />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const isCountryRule = r.dest_country && r.dest_country !== '*';
                const isAnyTerm = r.trade_term === '*';
                return (
                  <tr key={r.id} className={TR}>
                    <td className={TD}>
                      <span className="block text-[13px] font-medium text-foreground">
                        {r.dest_country || '通用（不限国家）'}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">{r.name}</span>
                    </td>
                    <td className={[TD, 'text-[13px]'].join(' ')}>
                      {isAnyTerm ? '不限条款' : (r.trade_term ?? '不限条款')}
                    </td>
                    <td className={[TD, 'text-[13px] text-muted-foreground'].join(' ')}>
                      —
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-1">
                        {r.required.map((code) => (
                          <span
                            key={code}
                            className="rounded bg-success-bg px-1.5 py-0.5 text-[10px] font-medium text-success"
                          >
                            {typeName(code)}
                          </span>
                        ))}
                        {r.required.length === 0 && (
                          <span className="text-[11px] text-muted-foreground">清单为空</span>
                        )}
                      </div>
                    </td>
                    <td className={[TD, 'text-[11px] text-muted-foreground'].join(' ')}>
                      {isCountryRule
                        ? `目的国追加：只要目的国是 ${r.dest_country}，就在术语清单上叠加这几份`
                        : isAnyTerm
                          ? '对任意贸易条款生效'
                          : `按 ${r.trade_term} 术语的通用清单`}
                    </td>
                    <td className={[TD, 'text-right'].join(' ')}>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px]"
                        onClick={() => toast.info('规则编辑待接入：需要清单表写接口与变更留痕')}
                      >
                        编辑
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
          规则按「贸易术语精确匹配 → 通用清单 → 目的国追加」依次叠加，最后去重。
          本系统的规则只有「术语 × 目的国」两个维度，<b className="text-foreground">没有「付款方式」维度</b>
          （原型有），所以该列统一显示「—」——不是缺数据，是模型里就没这一维。
        </p>
      </section>

      <div className="flex gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2.5">
        <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" />
        <p className="text-[11px] text-warning">
          目的国与原产地协定变化时规则要同步维护，否则会漏掉关键单证（例如欧盟的产地证）。
          当前规则库共 {rules.length} 条，修改需直接维护清单表。
        </p>
      </div>
    </div>
  );
}

export default DocTemplatesPage;
