import { useState, useEffect } from 'react';
import { wsManager } from '../api/ws';

/**
 * 实时通道状态（docs/106 §十一 A）。
 *
 * - connected    通道正常，不提示
 * - reconnecting 断线但仍在普通重试区间（<3 次），只做轻提示
 * - unavailable  故障持续 6 秒仍未恢复，界面必须给出常驻提示 + 手动重试入口
 * - offline      浏览器明确离线
 */
export type ConnectionStatus =
  | 'connected'
  | 'reconnecting'
  | 'unavailable'
  | 'offline';

export function useConnectionStatus(): ConnectionStatus {
  const [wsConnected, setWsConnected] = useState(wsManager.isConnected());
  const [wsUnavailable, setWsUnavailable] = useState(wsManager.isUnavailable());
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    setWsConnected(wsManager.isConnected()); // 同步当前真实状态，防止错过 connected 事件
    setWsUnavailable(wsManager.isUnavailable());
    const unsubConn = wsManager.on('connected', () => {
      setWsConnected(true);
      setWsUnavailable(false);
    });
    const unsubDisc = wsManager.on('disconnected', () => {
      setWsConnected(false);
      // 断线本身不升级为 unavailable，一律等 3 次失败后由 'unavailable' 事件升级
    });
    const unsubUnavailable = wsManager.on('unavailable', () => {
      setWsUnavailable(true);
    });
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      unsubConn();
      unsubDisc();
      unsubUnavailable();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (!online) return 'offline';
  if (!wsConnected && wsUnavailable) return 'unavailable';
  if (!wsConnected) return 'reconnecting';
  return 'connected';
}
