/**
 * 图片工坊 — 「智能应用」形态演示页（docs/weave/59 §十五）。
 *
 * 它演示的不是某个业务，而是"智能应用"这个**形态**本身：
 *   · 应用 = 代码，有**自己的界面**（全屏接管，不套底座全局侧栏）；
 *   · 左边 = 应用自己的导航：工作台 / 智能体 / 自动化；
 *   · 右边 = 应用自定义内容（图片墙 + 生成入口）。
 *
 * 三层调用关系（用户原话，必须可见可点）：
 *   工作台发起调用 → 智能体执行 → 智能层；自动化可定时调智能体 / 工作台。
 * 这里用前端状态演示调用留痕，不真发 LLM 请求（invoke 接入层已在 58 号真实验收）。
 *
 * 边界：纯演示态；图片用 CSS 占位块；不接图像模型 / Odoo；不碰组织数据。
 */
import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Image as ImageIcon,
  Loader2,
  Play,
  Sparkles,
  Timer,
  Wand2,
  Workflow,
} from 'lucide-react';

type Tab = 'workbench' | 'agents' | 'automation';

const NAV: { key: Tab; label: string; icon: typeof Workflow; desc: string }[] = [
  { key: 'workbench', label: '工作台', icon: Workflow, desc: '应用的自定义界面，人在这里发起调用' },
  { key: 'agents', label: '智能体', icon: Bot, desc: '真正执行调用的主体' },
  { key: 'automation', label: '自动化', icon: Timer, desc: '定时 / 触发式调用上面两者' },
];

// 图片墙占位：用渐变色块代替真实图片，避免接图像模型
const GALLERY = [
  { id: 1, title: '春日产品海报', tone: 'from-rose-400 to-orange-300', tag: '营销图' },
  { id: 2, title: '外贸展会主视觉', tone: 'from-sky-500 to-indigo-400', tag: '主视觉' },
  { id: 3, title: '社媒九宫格', tone: 'from-emerald-400 to-teal-300', tag: '社媒' },
  { id: 4, title: '独立站 banner', tone: 'from-violet-500 to-fuchsia-400', tag: '独立站' },
  { id: 5, title: '新品详情页配图', tone: 'from-amber-400 to-yellow-300', tag: '电商' },
  { id: 6, title: '品牌故事插画', tone: 'from-cyan-400 to-blue-400', tag: '品牌' },
];

const AGENTS = [
  { id: 'agent_sszz_image', name: '图片助理', role: '执行图片生成 / 编辑调用', status: '在线' },
  { id: 'agent_sszz_marketing', name: '营销助理', role: '把生成图接进邮件 / 社媒', status: '在线' },
];

const AUTOMATIONS = [
  { id: 1, name: '每日 09:00 生成当日营销图', trigger: '定时', target: '图片助理', enabled: true },
  { id: 2, name: '新品入库自动出详情页配图', trigger: '事件', target: '图片助理', enabled: true },
  { id: 3, name: '生成后自动同步社媒草稿', trigger: '串联', target: '营销助理', enabled: false },
];

export default function ImageAppPage() {
  const [tab, setTab] = useState<Tab>('workbench');
  const [prompt, setPrompt] = useState('');
  const [calling, setCalling] = useState(false);
  const [calls, setCalls] = useState<{ t: string; text: string }[]>([]);

  const active = useMemo(() => NAV.find((n) => n.key === tab)!, [tab]);

  // 工作台发起一次"调用"：留痕，演示 工作台→智能体→智能层
  const invoke = () => {
    const text = prompt.trim() || '一张蓝色科技风的展会主视觉';
    setCalling(true);
    window.setTimeout(() => {
      setCalls((prev) => [
        { t: new Date().toLocaleTimeString('zh-CN', { hour12: false }), text },
        ...prev,
      ]);
      setCalling(false);
      setPrompt('');
    }, 700);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      {/* ── 左边：应用自己的导航 ─────────────────────────────── */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-muted/20">
        <div className="flex items-center gap-2 border-b border-border px-4 py-4">
          <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ImageIcon className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">图片工坊</div>
            <div className="truncate text-[10px] text-muted-foreground">三施智造 · 智能应用</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV.map((n) => {
            const Icon = n.icon;
            const on = tab === n.key;
            return (
              <button
                key={n.key}
                onClick={() => setTab(n.key)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors ${
                  on ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                <Icon className="size-4 shrink-0" />
                <span className="font-medium">{n.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-border px-4 py-3 text-[10px] leading-relaxed text-muted-foreground">
          这是应用自己的界面
          <br />
          由应用代码自定义
        </div>
      </aside>

      {/* ── 右边：应用自定义界面 ─────────────────────────────── */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold">{active.label}</h1>
            <p className="text-xs text-muted-foreground">{active.desc}</p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-primary/30 bg-primary/5 px-3 py-1 text-[11px] text-primary">
            <Sparkles className="size-3.5" />
            智能应用层已接入
          </div>
        </header>

        <div className="flex-1 overflow-auto p-6">
          {tab === 'workbench' && (
            <Workbench prompt={prompt} setPrompt={setPrompt} invoke={invoke} calling={calling} calls={calls} />
          )}
          {tab === 'agents' && <Agents />}
          {tab === 'automation' && <Automation />}
        </div>
      </main>
    </div>
  );
}

/* ── 工作台：应用自定义主界面 + 一次调用 ─────────────────── */
function Workbench({
  prompt,
  setPrompt,
  invoke,
  calling,
  calls,
}: {
  prompt: string;
  setPrompt: (v: string) => void;
  invoke: () => void;
  calling: boolean;
  calls: { t: string; text: string }[];
}) {
  return (
    <div className="space-y-6">
      {/* 调用入口 */}
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="mb-3 flex items-center gap-2">
          <Wand2 className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">生成一张图片</h2>
        </div>
        <div className="flex gap-2">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !calling && invoke()}
            placeholder="描述你想要的图片，例如：蓝色科技风的展会主视觉"
            className="h-10 flex-1 rounded-lg border border-input bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-primary/30"
          />
          <button
            onClick={invoke}
            disabled={calling}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground disabled:opacity-60"
          >
            {calling ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {calling ? '调用中…' : '生成'}
          </button>
        </div>
        {/* 三层调用链：让人一眼看懂"调用是怎么走的" */}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span className="rounded-md bg-muted px-2 py-1">工作台发起</span>
          <ArrowRight className="size-3" />
          <span className="rounded-md bg-muted px-2 py-1">图片助理（智能体）</span>
          <ArrowRight className="size-3" />
          <span className="rounded-md bg-muted px-2 py-1">智能层</span>
          <ArrowRight className="size-3" />
          <span className="rounded-md bg-muted px-2 py-1">结果回到工作台</span>
        </div>
      </section>

      {/* 调用留痕 */}
      {calls.length > 0 && (
        <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
          <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-emerald-700 dark:text-emerald-400">
            <Check className="size-3.5" />
            最近一次调用（工作台 → 智能体 → 智能层）
          </div>
          <div className="text-[12px]">
            <span className="text-muted-foreground">{calls[0].t} · 输入：</span>
            {calls[0].text}
          </div>
        </section>
      )}

      {/* 图片墙 */}
      <section>
        <h2 className="mb-3 text-sm font-semibold">图片墙</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {GALLERY.map((g) => (
            <div key={g.id} className="overflow-hidden rounded-xl border border-border bg-card">
              <div className={`flex aspect-[4/3] items-center justify-center bg-gradient-to-br ${g.tone}`}>
                <ImageIcon className="size-8 text-white/70" />
              </div>
              <div className="flex items-center justify-between px-3 py-2">
                <span className="truncate text-[12px] font-medium">{g.title}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground">
                  {g.tag}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/* ── 智能体：谁在执行调用 ───────────────────────────────── */
function Agents() {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 text-[12px] leading-relaxed text-muted-foreground">
        工作台自己不干活——每一次"生成"都由下面的智能体执行，智能体再去调智能层。
        <span className="ml-1 inline-flex items-center gap-1 text-primary">
          工作台 <ArrowRight className="size-3" /> 智能体 <ArrowRight className="size-3" /> 智能层
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {AGENTS.map((a) => (
          <div key={a.id} className="rounded-xl border border-border bg-card p-4">
            <div className="mb-2 flex items-center gap-2">
              <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Bot className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold">{a.name}</div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">{a.id}</div>
              </div>
              <span className="ml-auto flex items-center gap-1 text-[10px] text-emerald-600">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                {a.status}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">{a.role}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── 自动化：定时 / 触发式调用 ─────────────────────────── */
function Automation() {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 text-[12px] leading-relaxed text-muted-foreground">
        没人点按钮时，自动化按定时或事件去调智能体（甚至串联多个智能体）——这就是"自动化 → 智能体 → 智能层"。
      </div>
      <div className="space-y-2">
        {AUTOMATIONS.map((a) => (
          <div key={a.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-4">
            <div className="flex size-9 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600">
              <Timer className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{a.name}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5">{a.trigger}</span>
                <ArrowRight className="size-3" />
                <span>{a.target}</span>
              </div>
            </div>
            <button
              className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] ${
                a.enabled ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'
              }`}
              title={a.enabled ? '已启用' : '已停用'}
            >
              {a.enabled ? <Play className="size-3" /> : <Timer className="size-3" />}
              {a.enabled ? '运行中' : '已停用'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
