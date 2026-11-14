// 手机端「本地数据」占位卡（T03 / D2）：
//   手机 UA 访问时，本地数据入口显示说明卡——数据在本机电脑的加密库中，
//   手机端一期不可查看（明示而非隐藏）；安装桌面客户端的成员可勾选下迁。
//   文案红线：零术语（Token/模型/密钥），客户视角。

import { useEffect, useState } from 'react';
import { HardDrive, Laptop, Loader2 } from 'lucide-react';

interface LocalVaultStatusResponse {
  forceLocalVault: boolean;
  forceLocalVaultUntil: string | null;
  devicePaired: boolean;
  vaultEnabled: boolean;
  clientVersion: string | null;
  personal?: boolean;
}

/** 手机 UA 判定（与主仓移动端路由口径一致的轻量探测） */
export function isMobileUa(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
}

export function LocalDataPlaceholder() {
  const [status, setStatus] = useState<LocalVaultStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/edge/local-vault/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((body: LocalVaultStatusResponse | null) => {
        if (!cancelled) setStatus(body);
      })
      .catch(() => { /* 网络失败按默认卡展示 */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10 text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (status?.personal) return null; // 个人版不展示

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
      <header className="mb-3 flex items-center gap-2">
        <HardDrive className="h-5 w-5 text-slate-400" />
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">本机资料库</h3>
      </header>
      <div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-800/60">
        <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
          <Laptop className="h-4 w-4 text-blue-500" />
          数据在您的工作电脑上（加密保存）
        </div>
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          按您组织的数据安全设置，客户资料、聊天记录等敏感数据保存在成员本人电脑的
          加密库里，手机上暂不提供查看。如需在手机上处理这些内容，请联系组织负责人
          调整设置，或在电脑端使用完整功能。
        </p>
        {status?.forceLocalVault && (
          <p className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
            您的组织已开启「数据本机保存」
            {status.forceLocalVaultUntil && `（${new Date(status.forceLocalVaultUntil).toLocaleDateString('zh-CN')} 起要求全部成员完成安装）`}
          </p>
        )}
        {status && !status.devicePaired && status.forceLocalVault && (
          <p className="mt-2 text-xs text-slate-400">
            还未检测到您电脑上的客户端——请先在电脑上安装并登录三施工作台。
          </p>
        )}
      </div>
    </section>
  );
}
