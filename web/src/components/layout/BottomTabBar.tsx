import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Home, MessageCircle, Building2, UserRound, Plus } from 'lucide-react';
import { useScrollDirection } from '../../hooks/useScrollDirection';
import { lightTap } from '../../hooks/useHaptic';

/**
 * 移动端底部 DOCK（2026-09 手机专属设计）：
 *  首页 · 对话 · ＋（发起对话，中央）· 客户 · 我的
 * 电脑版 14 个菜单收纳进「首页宫格 / 我的」两处，底部只保留高频 5 位。
 */
export function BottomTabBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const scrollDir = useScrollDirection();
  const isCompact = scrollDir === 'down';

  const isActive = (path: string) =>
    path === '/'
      ? location.pathname === '/'
      : location.pathname.startsWith(path);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-[env(safe-area-inset-bottom)]">
      <div
        className={`pointer-events-auto flex items-center gap-1 rounded-2xl border border-border bg-background/95 px-2 shadow-lg backdrop-blur-xl transition-all duration-200 ${
          isCompact ? 'translate-y-2 opacity-0' : ''
        }`}
        style={{ marginBottom: 'max(0px, calc(env(safe-area-inset-bottom) + 8px))' }}
      >
        <NavLink
          to="/"
          replace
          aria-label="首页"
          onClick={() => lightTap()}
          className={`flex items-center justify-center w-14 h-12 gap-0.5 flex-col ${isActive('/') ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <Home className="w-5 h-5" />
          <span className="text-[9.5px] leading-none mt-0.5">首页</span>
        </NavLink>
        <NavLink
          to="/chat"
          replace
          aria-label="对话"
          onClick={() => lightTap()}
          className={`flex items-center justify-center w-14 h-12 gap-0.5 flex-col ${isActive('/chat') ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <MessageCircle className="w-5 h-5" />
          <span className="text-[9.5px] leading-none mt-0.5">对话</span>
        </NavLink>

        {/* 中央：发起对话（与旧 ✉️ 快捷位一致） */}
        <button
          type="button"
          aria-label="发起对话"
          onClick={() => {
            lightTap();
            navigate('/chat');
          }}
          className="grid place-items-center w-12 h-12 rounded-full bg-primary text-primary-foreground shadow-md -translate-y-1 active:scale-95 transition-transform cursor-pointer"
        >
          <Plus className="w-5 h-5" />
        </button>

        <NavLink
          to="/crm"
          replace
          aria-label="客户"
          onClick={() => lightTap()}
          className={`flex items-center justify-center w-14 h-12 gap-0.5 flex-col ${isActive('/crm') ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <Building2 className="w-5 h-5" />
          <span className="text-[9.5px] leading-none mt-0.5">客户</span>
        </NavLink>
        <NavLink
          to="/me"
          replace
          aria-label="我的"
          onClick={() => lightTap()}
          className={`flex items-center justify-center w-14 h-12 gap-0.5 flex-col ${isActive('/me') ? 'text-primary' : 'text-muted-foreground'}`}
        >
          <UserRound className="w-5 h-5" />
          <span className="text-[9.5px] leading-none mt-0.5">我的</span>
        </NavLink>
      </div>
    </div>
  );
}
