import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import {
  useConnectionStatus,
  type ConnectionStatus,
} from '../../hooks/useConnectionStatus';

/** 对话页自己会渲染常驻提示条（ChatView），这里就不要再弹一份，否则两个提示互相遮挡 */
const CHAT_ROUTE = /^\/(chat|chat-classic)(\/|$)/;

/**
 * ConnectionBanner — toast-based, renders no DOM.
 *
 * 只负责「轻量、会消失」的提示；对话页顶部的常驻提示条由 ChatView 自己渲染
 * （unavailable 是持续状态，靠 toast 会被划走看不见）。
 *
 * 判据是「进入某个状态」而不是「状态变了又变」：冷启动就连不上时
 * 初始值本身是 reconnecting，老写法 prev === status 一条都不弹 —— 那正是
 * docs/106 记录的事故形态。
 */
export function ConnectionBanner() {
  const status = useConnectionStatus();
  const { pathname } = useLocation();
  const prevStatus = useRef<ConnectionStatus>(status);
  const currentToast = useRef<{ id: string | number; kind: ConnectionStatus } | null>(
    null,
  );

  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = status;

    const replaceToast = (kind: ConnectionStatus, build: () => string | number) => {
      if (currentToast.current?.kind === kind) return; // 同一状态不重复弹
      if (currentToast.current) toast.dismiss(currentToast.current.id);
      currentToast.current = { id: build(), kind };
    };

    if (status === 'offline') {
      replaceToast('offline', () =>
        toast.error('网络已断开', { duration: Infinity }),
      );
    } else if (status === 'unavailable') {
      if (CHAT_ROUTE.test(pathname)) {
        // 对话页顶部已有常驻条 + 重试按钮，再弹一份只会互相遮挡
        if (currentToast.current) {
          toast.dismiss(currentToast.current.id);
          currentToast.current = null;
        }
        return;
      }
      // 非对话页没有常驻条，用 toast 兜底；不带 action 是避免和对话页的按钮重复
      replaceToast('unavailable', () =>
        toast.error('实时通道未连接', {
          description: '回复过程可能不显示；打开对话页可在顶部手动重试。',
          duration: 8000,
        }),
      );
    } else if (status === 'reconnecting') {
      replaceToast('reconnecting', () =>
        toast.loading('连接中断，正在重连...', { duration: Infinity }),
      );
    } else if (status === 'connected') {
      if (currentToast.current) {
        toast.dismiss(currentToast.current.id);
        currentToast.current = null;
      }
      if (prev === 'offline' || prev === 'reconnecting' || prev === 'unavailable') {
        toast.success('已恢复连接', { duration: 2000 });
      }
    }
  }, [status, pathname]);

  useEffect(() => {
    return () => {
      if (currentToast.current) {
        toast.dismiss(currentToast.current.id);
        currentToast.current = null;
      }
    };
  }, []);

  return null;
}
