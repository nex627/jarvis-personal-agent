// 设置页「数据与安全」区（T02 交付）
//   三态：not_initialized（引导启用）/ key_lost（恢复引导）/ ok（状态展示 + 导出）
//   纯网页环境：整区显示说明卡（数据在服务器，安装桌面端可启用本地加密）。

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Database, Download, Loader2, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { getSanshiEdge, unwrap, type EdgeVaultStatus } from '@/utils/sanshi-edge';
import { showToast } from '@/utils/toast';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / 1024 / 1024;
  if (mb < 1) return `${(bytes / 1024).toFixed(0)} KB`;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function DataSecuritySection() {
  const edge = getSanshiEdge();
  const [status, setStatus] = useState<EdgeVaultStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  // 首次启用流程的恢复码输入
  const [codeInput, setCodeInput] = useState('');
  const [initializing, setInitializing] = useState(false);

  const refresh = useCallback(async () => {
    if (!edge) return;
    setLoading(true);
    try {
      const s = unwrap(await edge.db.status());
      setStatus(s);
    } catch (err) {
      showToast('操作失败', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [edge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enableVault = useCallback(async () => {
    if (!edge) return;
    const code = codeInput.trim();
    if (!code) {
      showToast('操作失败', '请输入组织负责人提供给您的组织恢复码');
      return;
    }
    setInitializing(true);
    try {
      const result = unwrap(await edge.db.initLocalVault(code));
      if (result.ok) {
        showToast('完成', '本地加密库已启用');
        setCodeInput('');
        await refresh();
      } else if (result.needRecovery) {
        showToast('操作失败', '本机已有加密库但密钥不匹配，请走恢复流程（联系组织负责人签发恢复凭证）');
      }
    } catch (err) {
      showToast('操作失败', (err as Error).message);
    } finally {
      setInitializing(false);
    }
  }, [edge, codeInput, refresh]);

  const exportData = useCallback(async () => {
    if (!edge) return;
    if (!window.confirm('将以明文导出您本机的客户与联系人数据到本机文件。仅建议在需要备份/迁移时使用。继续？')) return;
    setExporting(true);
    try {
      const result = unwrap(await edge.db.exportPlain('EXPORT'));
      showToast('完成', `已导出 ${result.rows} 条记录：${result.path}`);
    } catch (err) {
      showToast('操作失败', (err as Error).message);
    } finally {
      setExporting(false);
    }
  }, [edge]);

  // ── 纯网页环境：说明卡 ──
  if (!edge) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
        <header className="mb-3 flex items-center gap-2">
          <Database className="h-5 w-5 text-slate-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">数据与安全</h3>
        </header>
        <p className="text-sm leading-relaxed text-slate-500 dark:text-slate-400">
          您当前使用网页版，业务数据保存在云端。安装三施工作台桌面客户端后，可在此启用
          「本地加密存储」：客户资料、聊天记录等敏感数据只保存在您自己的电脑上（加密），
          发送给 AI 前还会经过您确认。
        </p>
      </section>
    );
  }

  // ── 桌面端三态 ──
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
      <header className="mb-4 flex items-center gap-2">
        <Database className="h-5 w-5 text-slate-400" />
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">数据与安全</h3>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-slate-300" />}
      </header>

      {/* 未初始化：引导启用 */}
      {status?.health === 'not_initialized' && (
        <div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-800/60">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
            <ShieldAlert className="h-4 w-4 text-amber-500" />
            本地加密存储未启用
          </div>
          <p className="mb-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            启用后，客户资料与聊天记录将只保存在本机加密库中。请输入组织负责人提供给您的
            <b>组织恢复码</b>完成启用（找回数据时需要它，请妥善保管）。
          </p>
          <div className="flex gap-2">
            <input
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="组织恢复码（如 ABCD-EFGH-JKMN-PQRS-TUVW）"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              onClick={() => void enableVault()}
              disabled={initializing}
              className="shrink-0 rounded-lg bg-blue-500 px-4 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50"
            >
              {initializing ? <Loader2 className="h-4 w-4 animate-spin" /> : '启用'}
            </button>
          </div>
        </div>
      )}

      {/* 锁定：恢复引导 */}
      {status?.health === 'key_lost' && (
        <div className="rounded-lg bg-amber-50 p-4 dark:bg-amber-900/20">
          <div className="mb-1 flex items-center gap-2 text-sm font-medium text-amber-700 dark:text-amber-300">
            <ShieldAlert className="h-4 w-4" />
            本地库已锁定（本机密钥不可用）
          </div>
          <p className="text-xs leading-relaxed text-amber-700/90 dark:text-amber-300/80">
            常见原因：系统重装、更换电脑或密钥文件受损。请联系您的组织负责人在
            「组织管理 → 数据安全 → 恢复申请」签发恢复凭证，然后在本机输入
            恢复凭证号 + 组织恢复码完成解锁。
          </p>
        </div>
      )}

      {status?.health === 'corrupt' && (
        <div className="rounded-lg bg-red-50 p-4 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">
          本地库文件可能已损坏。请联系组织负责人走恢复流程，或重新启用本地库。
        </div>
      )}

      {/* 就绪：状态展示 */}
      {status?.health === 'ok' && (
        <>
          <div className="mb-4 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            本地加密存储已启用
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-slate-400">库文件</dt>
              <dd className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                已加密（{status.deviceKeySource === 'safeStorage' ? '系统级密钥保护' : '密钥文件保护'}）
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">占用空间</dt>
              <dd className="font-medium text-slate-700 dark:text-slate-200">{formatBytes(status.capacityBytes)}</dd>
            </div>
            {status.lastSyncAt && (
              <div>
                <dt className="text-xs text-slate-400">最近同步</dt>
                <dd className="font-medium text-slate-700 dark:text-slate-200">
                  {new Date(status.lastSyncAt).toLocaleString('zh-CN')}
                </dd>
              </div>
            )}
            {status.migration && status.migration.length > 0 && (
              <div>
                <dt className="text-xs text-slate-400">历史数据迁移</dt>
                <dd className="font-medium text-slate-700 dark:text-slate-200">
                  {status.migration.every((m) => m.done) ? '已完成' : '进行中'}
                </dd>
              </div>
            )}
          </dl>
          <div className="mt-4 flex gap-2">
            <button
              onClick={() => void exportData()}
              disabled={exporting}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              导出本机数据（明文备份）
            </button>
          </div>
          <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-400">
            <Lock className="h-3.5 w-3.5" />
            敏感信息只在发送给 AI 前经您确认；客户名/邮箱/电话的编号对应关系只存在本机
          </p>
        </>
      )}
    </section>
  );
}
