/**
 * 后台登录页（/console/login）—— **不是**客户端的登录页。
 *
 * 前台 /login 是用户端：happyclaw 账号，登录后进 AI 工作台，跟自己的智能体
 * （产品老牛之类）说话。后台这一页服务的是另一拨人：三施的平台运营、以及客户
 * 组织的管理员，进来做开户、分权、积分、派活这些管理动作。
 *
 * 两套账号、两个 cookie、两个登录口，互不兑换。视觉上也刻意分成两套：
 * 前台象牙白暖光，后台深靛蓝冷色 —— 让人一眼知道自己在哪一边。
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2, LockKeyhole } from 'lucide-react';

import { useConsoleAuth } from '@/stores/consoleAuth';

export default function ConsoleLoginPage() {
  const { account, check, login, initialized } = useConsoleAuth();
  const navigate = useNavigate();
  const asked = useRef(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void check();
  }, [check]);

  useEffect(() => {
    document.title = '三施智能 · 管理后台';
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(username.trim(), password);
      navigate('/console', { replace: true });
    } catch (err) {
      setError((err as { message?: string })?.message || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  // 已经有后台会话：直接进概览
  if (initialized && account) return <Navigate to="/console" replace />;

  return (
    <div className="console-theme relative min-h-screen overflow-hidden bg-[#060c14] text-slate-200">
      {/* 冷色光斑 + 网格：与前台那套象牙白/暖光完全区分 */}
      <div className="pointer-events-none absolute inset-0">
        <div
          className="absolute -left-24 -top-24 size-[520px] rounded-full blur-[140px]"
          style={{ background: 'radial-gradient(circle, rgba(34,211,238,0.20), transparent 70%)' }}
        />
        <div
          className="absolute -bottom-32 right-0 size-[520px] rounded-full blur-[150px]"
          style={{ background: 'radial-gradient(circle, rgba(56,96,168,0.20), transparent 70%)' }}
        />
        <div
          className="absolute inset-0 opacity-[0.05]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(148,163,184,0.6) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.6) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
          }}
        />
      </div>

      <div className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col justify-center gap-12 px-6 py-14 lg:flex-row lg:items-center">
        {/* 左：这是什么地方 */}
        <div className="flex-1 lg:max-w-lg">
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5">
            <span className="size-1.5 rounded-full bg-[#22d3ee]" />
            <span className="text-[11px] tracking-wide text-slate-400">
              平台运营端 · 独立账号体系
            </span>
          </div>

          <h1 className="text-[32px] font-semibold leading-tight text-white sm:text-[38px]">
            三施智能
            <span className="block text-slate-400">管理后台</span>
          </h1>

          <p className="mt-5 max-w-md text-[14px] leading-relaxed text-slate-400">
            这里管的是<strong className="font-medium text-slate-200">平台本身</strong>
            ：给客户开组织、停用组织、管后台运营账号、切视角巡检各组织的用量。
          </p>
          <p className="mt-3 max-w-md text-[13px] leading-relaxed text-slate-500">
            组织管理员不在这个口子 —— 他就是客户自己那家公司的负责人，从用户端
            （<Link to="/login" className="text-slate-300 underline underline-offset-2">客户端登录</Link>）
            进去，在左侧「组织管理」里管本组织的人和额度。后台账号看不到用户聊天，
            用户账号也进不来这里。
          </p>

          <div className="mt-8 grid grid-cols-2 gap-3 text-[12px]">
            <div className="rounded-lg border border-white/[0.07] bg-white/[0.03] p-3">
              <div className="text-slate-500">谁用这里</div>
              <div className="mt-1 text-slate-200">三施自己的平台运营</div>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-white/[0.03] p-3">
              <div className="text-slate-500">能做什么</div>
              <div className="mt-1 text-slate-200">开户 / 停用 / 后台账号 / 巡检</div>
            </div>
          </div>
        </div>

        {/* 右：登录卡 */}
        <div className="w-full max-w-[400px]">
          <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#0d1722]/92 shadow-[0_24px_80px_-32px_rgba(0,0,0,0.9)] backdrop-blur">
            <div className="h-1 bg-gradient-to-r from-[#0891b2] via-[#22d3ee] to-[#3f6fb0]" />
            <div className="p-7">
              <div className="mb-6 flex items-center gap-2 text-[13px] text-slate-300">
                <LockKeyhole className="size-4 text-[#22d3ee]" />
                后台账号登录
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12px] text-red-300"
                >
                  {error}
                </div>
              )}

              <form onSubmit={submit} className="space-y-4">
                <div>
                  <label
                    htmlFor="console-username"
                    className="mb-1.5 block text-[12px] text-slate-400"
                  >
                    后台账号
                  </label>
                  <input
                    id="console-username"
                    type="text"
                    required
                    autoFocus
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="例如 admin"
                    className="w-full rounded-lg border border-white/10 bg-[#080f18] px-3 py-2.5 text-[13px] text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-[#22d3ee] focus:ring-2 focus:ring-[#0891b2]/30"
                  />
                </div>

                <div>
                  <label
                    htmlFor="console-password"
                    className="mb-1.5 block text-[12px] text-slate-400"
                  >
                    密码
                  </label>
                  <input
                    id="console-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入密码"
                    className="w-full rounded-lg border border-white/10 bg-[#080f18] px-3 py-2.5 text-[13px] text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-[#22d3ee] focus:ring-2 focus:ring-[#0891b2]/30"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0e7490] py-2.5 text-[13px] font-medium text-white transition hover:bg-[#0b5d73] disabled:opacity-60"
                >
                  {loading && <Loader2 className="size-4 animate-spin" />}
                  {loading ? '登录中…' : '进入管理后台'}
                </button>
              </form>

              <div className="mt-6 border-t border-white/[0.07] pt-4 text-[11px] leading-relaxed text-slate-500">
                初始账号由部署时创建（scripts/seed-console.mjs）。
                忘记密码请联系平台运营在「后台账号」里重置。
              </div>
            </div>
          </div>

          <Link
            to="/login"
            className="mt-4 flex items-center justify-center gap-1.5 text-[12px] text-slate-500 transition hover:text-slate-300"
          >
            <ArrowLeft className="size-3.5" />
            这里是客户端登录入口
          </Link>
        </div>
      </div>
    </div>
  );
}
