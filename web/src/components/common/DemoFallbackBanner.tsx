// 样例数据回退的通栏提示（配合 services/demo-fallback.ts）
//
// 为什么必须有这条通栏：样例数据看起来和真实业务一模一样，一旦没有提示，
// 用户会把 486,000 美元当成自己的订单。所以只要本页有任意一个接口被换成样例，
// 顶部就必须出现这条琥珀色提示，并且提供「只看真实数据」的出口。
//
// 只在本页命中时显示：命中记录按 location.pathname 分组，换页不会串味。

import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { FlaskConical, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  demoFallbackLabelsFor,
  setDemoFallbackEnabled,
  subscribeDemoFallback,
} from '@/services/demo-fallback';

export function DemoFallbackBanner() {
  const location = useLocation();
  const [labels, setLabels] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const sync = () => setLabels(demoFallbackLabelsFor(location.pathname));
    sync();
    return subscribeDemoFallback(sync);
  }, [location.pathname]);

  // 换页后重新给一次机会显示（用户关掉的是上一页的那条）
  useEffect(() => {
    setDismissed(false);
  }, [location.pathname]);

  if (!labels.length || dismissed) return null;

  const modules = labels.join('、');

  return (
    <div
      role="status"
      data-data-state="demo-fallback"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-300 bg-amber-100/90 px-4 py-2 text-xs text-amber-900 lg:px-6"
    >
      <FlaskConical className="size-4 shrink-0 text-amber-700" />
      <span className="font-semibold">样例数据</span>
      <span className="min-w-0 text-amber-900/85">
        本地库中「{modules}」暂无数据，当前展示的是内置样例，不代表真实业务。
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Button
          size="sm"
          variant="outline"
          className="h-7 border-amber-400 bg-white/80 text-[11px] text-amber-800 hover:bg-white"
          onClick={() => {
            setDemoFallbackEnabled(false);
            window.location.reload();
          }}
        >
          只看真实数据
        </Button>
        <button
          type="button"
          aria-label="关闭提示"
          className="rounded p-1 text-amber-800/70 hover:bg-amber-200/60 hover:text-amber-900"
          onClick={() => setDismissed(true)}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
