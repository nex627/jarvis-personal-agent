/**
 * 221 S5：工作台「工具调试」开关（docs/221 §3.5）。
 *
 * 选择存 sessionStorage（一个真相），ChatView 发消息时读它注入上下文。
 *
 * 2026-11-29：改成 **开发者开关** —— 默认对所有人隐藏，只有 URL 带 `?debug=1` 才出现
 * （`?debug=0` 退出）。原因：普通成员一进对话就看到「工具调试」和一排应用名，既不懂也容易误点。
 * URL 的解析在 `utils/toolDebugFlag.ts`，由 main.tsx 在 React 挂载前执行 ——
 * 这里只读标记，不再碰 location（路由会重写掉 query）。
 */
import { useEffect, useState } from 'react';
import { Wrench, X } from 'lucide-react';
import { isToolDebugOn, turnOffToolDebug, TOOL_DEBUG_APP_KEY } from '@/utils/toolDebugFlag';

type MyApp = { slug: string; name: string };

/** ChatView 读取当前调试应用；非调试模式或无 storage 时返回空串。 */
export function currentToolApp(): string {
  try {
    if (!isToolDebugOn()) return '';
    return sessionStorage.getItem(TOOL_DEBUG_APP_KEY) || '';
  } catch { return ''; }
}

function setToolApp(slug: string) {
  try {
    if (slug) sessionStorage.setItem(TOOL_DEBUG_APP_KEY, slug);
    else sessionStorage.removeItem(TOOL_DEBUG_APP_KEY);
  } catch { /* 隐私模式下忽略 */ }
}

export function ToolDebugBar() {
  const [on, setOn] = useState(() => isToolDebugOn());
  const [apps, setApps] = useState<MyApp[]>([]);
  const [active, setActive] = useState(() => currentToolApp());

  useEffect(() => {
    if (!on) return;
    let alive = true;
    fetch('/base-sdk/v1/my/apps', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => { if (alive) setApps(Array.isArray(d.items) ? d.items : []); })
      .catch(() => { if (alive) setApps([]); });
    return () => { alive = false; };
  }, [on]);

  if (!on) return null;
  if (!apps.length && !active) return null;

  const choose = (slug: string) => {
    setToolApp(slug);
    setActive(slug);
    // 「关闭」= 退出调试模式（不是只取消选中）：否则标记留在 sessionStorage 里，
    // 横幅就再没有入口能关掉，只能关标签页。
    if (!slug) {
      turnOffToolDebug();
      setOn(false);
    }
  };

  return (
    <div
      data-testid="tool-debug-bar"
      className="flex items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-[12px] text-muted-foreground"
    >
      <Wrench className="size-3.5" />
      <span className="font-semibold">工具调试</span>
      {apps.map((app) => (
        <button
          key={app.slug}
          type="button"
          data-tool-slug={app.slug}
          onClick={() => choose(active === app.slug ? '' : app.slug)}
          className={`rounded-md border px-2 py-0.5 transition-colors ${
            active === app.slug
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border bg-background hover:bg-accent'
          }`}
        >
          {app.name}
        </button>
      ))}
      {active && (
        <button
          type="button"
          data-testid="tool-debug-off"
          onClick={() => choose('')}
          className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-accent"
        >
          <X className="size-3" /> 关闭
        </button>
      )}
    </div>
  );
}
