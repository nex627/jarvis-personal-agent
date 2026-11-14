import { useEffect, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useConsoleAuth } from '@/stores/consoleAuth';

/**
 * 后台路由守卫。与前台 `AuthGuard` 完全无关：
 *   · 前台未登录 → /login（happyclaw 登录页）
 *   · 后台未登录 → /console/login（本页）
 * 两边各问各的接口，谁也不认识谁的 cookie。
 */
export function ConsoleGuard({ children }: { children: React.ReactNode }) {
  const { account, initialized, checking, check } = useConsoleAuth();
  const location = useLocation();
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void check();
  }, [check]);

  if (!initialized || checking) {
    return (
      <div
        className="console-theme flex min-h-screen items-center justify-center bg-[#060c14] text-sm text-slate-400"
        role="status"
        aria-live="polite"
      >
        <span className="motion-safe:animate-pulse">正在校验后台会话…</span>
      </div>
    );
  }

  if (!account) {
    return <Navigate to="/console/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}
