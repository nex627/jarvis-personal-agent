// 分区锚点条：滚到哪个分区点亮哪个，点击锚点平滑定位。
//
// 2026-11-26 列表页改版（docs/194 §4）：环节从「筛选」改成「分区 + 锚点条」，
// neo 版与经典版共用这一份交互，避免两边行为漂移。
import { useEffect, useRef, useState } from 'react';

export interface SectionSpy {
  /** 当前高亮的分区 key，初始为 'all' */
  activeKey: string;
  /** 点击锚点：'all' 回到顶部，其余滚到该分区 */
  jumpTo: (key: string) => void;
  /** 绑到分区的 ref：`ref={bind(key)}` */
  bind: (key: string) => (el: HTMLElement | null) => void;
}

/**
 * 找最近的可滚动祖先。
 *
 * 这个应用的页面主体不是 window 在滚，而是布局里那层 `main`（flex-1 + overflow-auto）；
 * 只调 `window.scrollTo` 不会有任何反应——「全部」按钮点了不回顶就是这么来的。
 */
function findScrollParent(el: HTMLElement | undefined): HTMLElement | null {
  let node: HTMLElement | null = el ?? null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * @param keys 分区 key 列表（顺序变化会让 observer 重建）
 * @param topOffset 吸顶锚点条的高度，用于计算高亮切换的触发线
 */
export function useSectionSpy(keys: string[], topOffset = 72): SectionSpy {
  const nodes = useRef(new Map<string, HTMLElement>());
  const [activeKey, setActiveKey] = useState('all');
  const keySignature = keys.join('|');

  useEffect(() => {
    // happy-dom / 老浏览器没有 IntersectionObserver：退化成不高亮，但点击仍然可用
    if (typeof IntersectionObserver === 'undefined') return;
    const els = [...nodes.current.values()];
    if (els.length === 0) return;
    // root 用真实滚动容器而不是 viewport：内容滚在 main 里，按 viewport 算高亮会偏
    const root = findScrollParent(els[0]);
    const io = new IntersectionObserver(
      (records) => {
        const hit = records
          .filter((r) => r.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        const key = hit?.target.getAttribute('data-section');
        if (key) setActiveKey(key);
      },
      { root, rootMargin: `-${topOffset}px 0px -68% 0px`, threshold: 0 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
    // keySignature 覆盖 keys 的内容变化；分区数量不变但顺序变了也重建
  }, [keySignature, topOffset]);

  const jumpTo = (key: string) => {
    setActiveKey(key);
    if (key === 'all') {
      const scroller = findScrollParent(nodes.current.values().next().value);
      if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    nodes.current.get(key)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const bind = (key: string) => (el: HTMLElement | null) => {
    if (el) nodes.current.set(key, el);
    else nodes.current.delete(key);
  };

  return { activeKey, jumpTo, bind };
}
