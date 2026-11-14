/**
 * 侧栏「ERP 后台」按钮 —— 一键跳 Odoo 后台（免密）。
 *
 * 交互：点击 → 请求 /api/erp/odoo-sso/ticket 领票（60s 有效）→ window.open 新窗口。
 * 为什么领票而不是直接开 URL：Odoo 侧必须验签才知道「你是谁」，裸开只会得到密码页。
 *
 * 对外形态（外贸版）：
 *   nginx 把 https://waimao.sanshiai.com/erp/ 反代到 127.0.0.1:8069，
 *   并把 Host 改写成库名 erp_waimao（Odoo 靠 Host 选库）。
 *   引擎签的票据挂在 /api/erp/odoo-sso/ticket，签出的 URL 由服务端拼好。
 */
import { useState } from 'react';
import { Factory, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { apiFetch } from '@/api/client';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface TicketResponse {
  url: string;
  login: string;
  next: string;
  expiresIn: number;
  /** 浏览器可直接访问的 Odoo 基址 */
  publicBase?: string;
}

/**
 * 兜底地址：票据拿不到时直接开 ERP 后台登录页（入口必须始终可达）。
 *
 * 🔴 用 `/erp/web` 而不是 `/erp/odoo`（2026-11-04 D7）：
 *   - 两者都能进后台，但 `/erp/odoo` 会把 "odoo" 这个词暴露在地址栏里；
 *   - `/erp/web` 是 Odoo 19 的后台入口，`web` 是通用词，不构成品牌泄漏。
 */
const FALLBACK_BACKEND = '/erp/web';

export function OdooBackendButton() {
  const [loading, setLoading] = useState(false);

  const openBackend = async () => {
    if (loading) return;
    setLoading(true);
    // 先开空窗口：必须紧跟用户手势，否则 await 之后再 open 会被当弹窗拦截。
    const win = window.open('', '_blank');
    try {
      const data = await apiFetch<TicketResponse>('/api/erp/odoo-sso/ticket');
      const target = data?.url || FALLBACK_BACKEND;
      if (win) win.location.replace(target);
      else window.location.href = target;
    } catch {
      // 免密票据不可用（引擎未部署 / 验签插件缺失）⇒ 降级到后台登录页。
      // 落 `/erp/web`（Odoo 19 后台入口），不落 `/erp/`（那是 website 首页，用户会以为进错了）。
      let fallback = FALLBACK_BACKEND;
      try {
        const status = await apiFetch<{ publicBase?: string }>(
          '/api/erp/odoo-sso/status',
        );
        if (status?.publicBase) {
          fallback = `${status.publicBase.replace(/\/+$/, '')}/web`;
        }
      } catch {
        /* 探活也失败：保持相对路径兜底 */
      }
      if (win) win.location.replace(fallback);
      else window.location.href = fallback;
      toast.info('已打开 ERP 后台，请使用 ERP 账号登录');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={openBackend}
          disabled={loading}
          data-testid="odoo-backend-btn"
          aria-label="ERP 后台"
          className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-brand-600 hover:bg-accent transition-colors cursor-pointer disabled:opacity-60 flex-shrink-0"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Factory className="w-4 h-4" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">ERP 后台（免密进入）</TooltipContent>
    </Tooltip>
  );
}
