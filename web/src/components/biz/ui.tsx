/**
 * 业务经营各板块共用的小组件（docs/137 第三轮 CRM 起，第四轮抽出，docs/139 财务复用）
 *
 * 目录从 `components/crm/crm-ui.tsx` 迁到这里：客户与商机、财务、订单、采购都用同一套，
 * 不再按板块各写一份卡片/表格样式（这是"全站一条视觉中线"的前提）。
 *
 * 只做「版式」不做「业务」：页面主体一律是 `Panel`（一块面板 + 标题栏 + 内容区），
 * 指标一律是 `Stat`（独立卡片，不是被 1px 线切开的横带），表格用同一套表头/单元格 class。
 *
 * 规范依据 docs/ui/UI-SPEC.md（Semi Design 口径）：
 *   - §6 卡片：背景 `--card`、圆角 `--radius-lg`(12px)、内边距 16/20、`--shadow-card` 分层；
 *   - §1.1 唯一强调色：图标芯片一律 `--accent` 浅底 + `--accent-foreground` 图标，
 *     **不按指标类型换颜色**（那是"模块色"，纯装饰）。唯一例外是状态语义 `--destructive`；
 *   - §1.3 卡片分层靠阴影 + 底色差，不靠重描边（所以边框压到 `border/70`，阴影补上）；
 *   - §3 圆角阶梯：卡片 12 / 芯片与次卡 8 / 控件 6，不出现阶梯外取值；
 *   - 字号六阶 12 / 13 / 14 / 16 / 20，间距 4px 刻度。
 */
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

/** 表头单元格 */
export const TH =
  'whitespace-nowrap px-4 py-2.5 text-left text-xs font-medium text-muted-foreground';

/** 表体单元格（行高由 py 撑到 44px 以上） */
export const TD = 'px-4 py-3 text-sm text-foreground align-middle';

/** 表体行：斑马纹 + 中性悬停（§6：不用强调色浅底、不画 td 网格线） */
export const TR =
  'border-b border-border/60 last:border-b-0 even:bg-secondary/40 hover:bg-secondary';

/** 表格容器：横向可滚 + 行悬停中性底 */
export const TABLE = 'w-full border-collapse text-left';

/** 卡片外壳：12px 圆角 + 阴影分层（四页所有"一块内容"都用它，保证阴影/圆角一致） */
export const CARD = 'rounded-xl border border-border/70 bg-card shadow-card';

/**
 * 指标色板（原型 `.kpi-icon.blue/green/purple/amber/red` 的同构）
 *
 * 用户明确要求「工作台 icon、客户来源条、团队动态圆点要有颜色」（2026-11-22），
 * 所以这里放开第二色相的限制，但**只放开这 5 档、只用于"身份/分类"**：
 *   - 颜色必须来自主题 token（`--brand-*` / `--success*` / `--warning*` / `--error*`），
 *     不写 #hex，换主题时整套跟着换；
 *   - 同一屏幕里同一档颜色只表示同一件事，不做纯装饰的随机分色；
 *   - 状态（超时/逾期/停滞）固定用 `red`，不参与轮转。
 */
export type StatTone = 'bronze' | 'navy' | 'green' | 'amber' | 'red';

/** 图标芯片：浅底 + 深色图标（浅底太浅会读作禁用态，见 UI-SPEC §1.4） */
const TONE_CHIP: Record<StatTone, string> = {
  bronze: 'bg-accent text-accent-foreground',
  navy: 'bg-brand-100 text-brand-600',
  green: 'bg-success-bg text-success',
  // ⚠️ 不要用 bg-bronze-100：neo 皮肤把它重定向成 var(--accent)，
  // 结果 amber 与 bronze 两档底色完全一样（2026-11-22 增长总览实测发现，
  // 第 3、4 张 KPI 卡图标无法区分）。warning-bg 才是语义正确的"提醒"底色。
  amber: 'bg-warning-bg text-warning',
  red: 'bg-error-bg text-error',
};

/** 数据条 / 圆点的实色（bronze 用浅一档的青铜，避免和 amber 的 `--warning` 撞色） */
const TONE_SOLID: Record<StatTone, string> = {
  bronze: 'bg-bronze-400',
  navy: 'bg-brand-500',
  green: 'bg-success',
  amber: 'bg-warning',
  red: 'bg-error',
};

/** 给列表按序取色：同屏不重复直到用完一轮（原型来源条/动态圆点的做法） */
export const TONE_CYCLE: StatTone[] = ['navy', 'green', 'bronze', 'red'];

export const toneSolid = (tone: StatTone) => TONE_SOLID[tone];

export function Panel({
  title,
  subtitle,
  action,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={[CARD, 'overflow-hidden', className ?? ''].join(' ')}>
      {(title || action) && (
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-foreground">{title}</h2>}
            {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * 指标卡（原型 `.kpi-card` 的同构：图标芯片 + 标签一行，数值一行，脚注一行）。
 *
 * 为什么不复用 §8.1 的"横带"：那条规则针对的是**页头状态带**（`v2-metrics`），
 * 而工作台是"一排经营指标"，原型明确用独立卡片；卡片化在这里不是装饰，
 * 每张卡都是一个可点的入口（点公海进公海、点超时进逾期筛选）。
 */
export function Stat({
  icon: Icon,
  label,
  value,
  meta,
  tone = 'bronze',
  onClick,
  ariaLabel,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  meta?: ReactNode;
  /** 色板：默认 bronze；`red` 同时把数值染成状态色（超时/逾期这类"要处理的事"） */
  tone?: StatTone;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const danger = tone === 'red';
  const body = (
    <>
      <span className="flex w-full min-w-0 items-center gap-2">
        <span
          className={[
            'grid size-7 shrink-0 place-items-center rounded-lg',
            TONE_CHIP[tone],
          ].join(' ')}
        >
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="truncate text-[13px] text-muted-foreground">{label}</span>
      </span>
      <span
        className={[
          'mt-2 block text-xl font-semibold leading-none tracking-tight tabular-nums',
          danger ? 'text-destructive' : 'text-foreground',
        ].join(' ')}
      >
        {value}
      </span>
      {meta && (
        <span className="mt-1.5 block truncate text-xs text-muted-foreground">{meta}</span>
      )}
    </>
  );

  const base = [CARD, 'flex flex-col p-4 text-left'].join(' ');
  if (!onClick) return <div className={base}>{body}</div>;

  return (
    <button
      type="button"
      aria-label={ariaLabel ?? label}
      onClick={onClick}
      className={[
        base,
        'transition-[transform,box-shadow,border-color] duration-150',
        'hover:-translate-y-0.5 hover:border-input hover:shadow-md',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      ].join(' ')}
    >
      {body}
    </button>
  );
}

/**
 * 指标网格：默认两列（移动端），桌面四列 —— 8 张卡自然排成"四列两行"。
 * `cols` 给「5 格一行」这类原型版式用（客户 360 的 `stat-strip five`），
 * 只影响桌面断点，移动端始终两列。
 */
export function StatGrid({
  children,
  cols = 4,
}: {
  children: ReactNode;
  cols?: 2 | 3 | 4 | 5;
}) {
  const desktop =
    cols === 5
      ? 'md:grid-cols-5'
      : cols === 3
        ? 'md:grid-cols-3'
        : cols === 2
          ? 'md:grid-cols-2'
          : 'md:grid-cols-4';
  return <div className={`grid grid-cols-2 gap-3 ${desktop}`}>{children}</div>;
}

/** 占比条（原型 `.bar-row`）：标签 + 值在上，5–6px 圆头条在下 */
export function BarRow({
  label,
  value,
  pct,
  tone = 'navy',
}: {
  label: string;
  value: ReactNode;
  pct: number;
  tone?: StatTone;
}) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] text-foreground">{label}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{value}</span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        {/* 0 就不画：留 2% 的"最小可见宽度"会让空桶看起来有钱（财务页实测过的误导） */}
        <div
          className={['h-full rounded-full', TONE_SOLID[tone]].join(' ')}
          style={{ width: pct > 0 ? `${Math.min(Math.max(pct, 2), 100)}%` : 0 }}
        />
      </div>
    </li>
  );
}

/** 金额口径：万元为主，≥1 亿转亿；0 显示破折号（避免"0 万"占位噪声） */
export function fmtWanShort(n: number) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}亿`;
  return `${Math.round(n).toLocaleString('zh-CN')}万`;
}

/** 空态：一句话说清"为什么空"和"下一步做什么"（§8.6 内容完整度） */
export function EmptyHint({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="px-5 py-12 text-center">
      <p className="text-sm text-foreground">{title}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}

/**
 * 页面内容容器：全站唯一的页面宽度口径。
 *
 * 【2026-11-23 统一】改前这里写的是 `px-5 py-5 lg:px-7` + `mx-auto max-w-7xl`，
 * 结果是本组件内的页面内容宽 1280（1920 视口实测），而 ERP 板块（`ErpPage` 根节点
 * `p-4 space-y-4`，内边距由 neo 的 `.nb-module-content` 给 24px）内容宽 1670。
 * 同一套后台里两套宽度，切板块时内容左右边缘会横向跳 390px。
 *
 * 现在统一为 ERP 的口径：**不设最大宽度**（随视口铺满）+ 左右 16 / 桌面 24 的边距。
 * 与 `PageShell` 的正文壳（`px-4 pt-6 lg:px-6`）保持同一条边缘线。
 * 若将来要收窄，只改这一处 + `PageShell.contentWidthCls`，不要再逐页写 `max-w-*`。
 */
export function PageBody({
  children,
  maxWidth = 'full',
}: {
  children: ReactNode;
  /**
   * 只有「单列表单 / 长文」这类内容才传 `wide`（1280 居中）：
   * 输入框被拉到 1600+ 宽会让人读不到行尾。列表、详情、看板一律用默认 `full`。
   */
  maxWidth?: 'full' | 'wide';
}) {
  return (
    <div className="px-4 py-5 lg:px-6">
      <div
        className={
          maxWidth === 'wide'
            ? 'mx-auto flex max-w-7xl flex-col gap-4'
            : 'flex flex-col gap-4'
        }
      >
        {children}
      </div>
    </div>
  );
}
