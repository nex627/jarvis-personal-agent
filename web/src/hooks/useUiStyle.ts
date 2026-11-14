import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * 新旧 UI 风格偏好 —— 独立于 useTheme（深浅色/配色方案），
 * 只负责“经典版 / 新版（浅银灰玻璃质感）”整体视觉层的切换。
 *
 * 实现方式与 useTheme 完全一致（useSyncExternalStore + localStorage +
 * document.documentElement 属性），偏好持久化、刷新/重登后仍保留。
 *
 * 作用域：在 <html> 上设置 data-ui-style="neo"。所有新版专属样式都写成
 * `[data-ui-style="neo"] ...` 选择器（见 styles/globals.css）。因为 Radix
 * 的 Portal（Dialog/Sheet/Popover/DropdownMenu/Tooltip/Toast）最终都挂载在
 * <body> 下，而 <body> 是 <html> 的子节点，所以属性放在 <html> 上时，
 * CSS 后代选择器天然覆盖所有 Portal 内容，无需额外同步代码。
 *
 * 不在 <html> 上设置时（经典版）不添加任何属性/class，对经典版 CSS
 * 零侵入——经典版样式在类型系统层面完全不可能被新版规则命中。
 *
 * 2026-10 neo 设为唯一界面（用户要求）：默认值改为 neo——只有 localStorage
 * 里显式存过 'classic' 的老用户才保持 classic，其余（含全新用户）一律 neo。
 * 切换入口已从 UI 移除，但 setUiStyle/toggleUiStyle 保留（内部与测试仍可用）。
 */

export type UiStyle = 'classic' | 'neo';

const UI_STYLE_KEY = 'happyclaw-ui-style';
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((cb) => cb());
}

function readUiStyle(): UiStyle {
  // neo 唯一界面：默认 neo；仅当显式存过 'classic' 才回 classic。
  if (typeof window === 'undefined') return 'neo';
  return window.localStorage.getItem(UI_STYLE_KEY) === 'classic' ? 'classic' : 'neo';
}

export function applyUiStyle(style: UiStyle) {
  if (typeof document === 'undefined') return;
  if (style === 'neo') {
    document.documentElement.setAttribute('data-ui-style', 'neo');
  } else {
    document.documentElement.removeAttribute('data-ui-style');
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useUiStyle() {
  const uiStyle = useSyncExternalStore(subscribe, readUiStyle, () => 'neo' as UiStyle);

  useEffect(() => {
    applyUiStyle(uiStyle);
  }, [uiStyle]);

  const setUiStyle = useCallback((style: UiStyle) => {
    if (style === 'classic') window.localStorage.removeItem(UI_STYLE_KEY);
    else window.localStorage.setItem(UI_STYLE_KEY, style);
    applyUiStyle(style);
    notify();
  }, []);

  const toggleUiStyle = useCallback(() => {
    setUiStyle(uiStyle === 'neo' ? 'classic' : 'neo');
  }, [uiStyle, setUiStyle]);

  return { uiStyle, setUiStyle, toggleUiStyle };
}
