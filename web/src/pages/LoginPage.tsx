import { tenantBrandName } from '@/config/tenant';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '../stores/auth';
import { LogoLoading } from '../components/common/LogoLoading';
import { api } from '../api/client';
import { extractErrorMessage } from '../utils/error';
import { APP_BASE, withBasePath } from '../utils/url';

interface RegisterStatus {
  allowRegistration: boolean;
  requireInviteCode: boolean;
}

type Tab = 'login' | 'register';

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(
    searchParams.get('tab') === 'register' ? 'register' : 'login',
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const login = useAuthStore((state) => state.login);
  const register = useAuthStore((state) => state.register);
  const initialized = useAuthStore((state) => state.initialized);
  const authenticated = useAuthStore((state) => state.authenticated);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const checkStatus = useAuthStore((state) => state.checkStatus);
  const appearance = useAuthStore((state) => state.appearance);
  const fetchAppearance = useAuthStore((state) => state.fetchAppearance);

  const appName = appearance?.appName.trim() || tenantBrandName();
  const brandIconSrc = appearance?.brandIconUrl
    ? withBasePath(appearance.brandIconUrl)
    : '/icons/icon-192.png';

  // Login fields
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register fields
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regInviteCode, setRegInviteCode] = useState('');

  useEffect(() => {
    if (initialized === null) {
      checkStatus();
    } else if (initialized === false) {
      navigate('/setup', { replace: true });
    }
  }, [initialized, checkStatus, navigate]);

  useEffect(() => {
    void fetchAppearance();
  }, [fetchAppearance]);

  // 已登录用户手输 /login 时直接进工作台（不再显示登录表单）。
  // 先做一次会话确认：checkAuth() 会复用 index.html 在解析阶段预发的
  // /api/auth/me（未登录时是 401），因此不会额外多一个 RTT。
  const [authChecked, setAuthChecked] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await checkAuth();
      } catch {
        /* 认证探测失败按未登录处理，交给下面的渲染分支 */
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [checkAuth]);

  // 目标与 handleLogin 的分支完全一致，避免与登录成功后的跳转互相打架：
  // 同一目标 + replace，因此既不冲突也不会形成循环。
  // docs/241 B1：外部应用（jarvis）经 /sdk/v1/authorize 跳登录时带 next，
  // 登完必须回跳到 next 继续授权，否则会落在 /chat。安全强跳分支优先。
  useEffect(() => {
    if (!authenticated) return;
    const state = useAuthStore.getState();
    if (state.user?.role === 'admin' && state.setupStatus?.needsSetup) {
      navigate('/setup/providers', { replace: true });
      return;
    }
    if (state.user?.must_change_password) {
      navigate('/settings', { replace: true });
      return;
    }
    const rawNext = searchParams.get('next');
    const base = APP_BASE === '/' ? '/' : APP_BASE.replace(/\/+$/, '');
    // next 由底座服务端生成（含 base 前缀），只接受本应用前缀下的相对路径；
    // 拒绝协议相对 URL（//evil.com）与绝对 URL，防开放重定向。
    const safeNext =
      rawNext &&
      rawNext.startsWith('/') &&
      !rawNext.startsWith('//') &&
      (base === '/' || rawNext === base || rawNext.startsWith(base + '/'))
        ? rawNext
        : null;
    if (safeNext) {
      window.location.href = safeNext;
      return;
    }
    navigate('/chat', { replace: true });
  }, [authenticated, navigate, searchParams, APP_BASE]);

  useEffect(() => {
    document.title = appName;
  }, [appName]);

  const [regStatus, setRegStatus] = useState<RegisterStatus>({
    allowRegistration: true,
    requireInviteCode: true,
  });

  useEffect(() => {
    api
      .get<RegisterStatus>('/api/auth/register/status')
      .then((data) => setRegStatus(data))
      .catch(() => {
        setRegStatus({ allowRegistration: true, requireInviteCode: true });
      });
  }, []);

  const switchTab = (t: Tab) => {
    setTab(t);
    setError('');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await login(loginUsername, loginPassword);
      const state = useAuthStore.getState();
      if (state.user?.role === 'admin' && state.setupStatus?.needsSetup) {
        navigate('/setup/providers');
        return;
      }
      const mustChange = useAuthStore.getState().user?.must_change_password;
      navigate(mustChange ? '/settings' : '/chat');
    } catch (err) {
      setError(extractErrorMessage(err) || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!/^[a-zA-Z0-9_]{3,32}$/.test(regUsername)) {
      setError('用户名须为 3-32 位字母、数字或下划线');
      return;
    }
    if (regPassword.length < 8) {
      setError('密码长度不能少于 8 位');
      return;
    }
    if (regPassword.length > 128) {
      setError('密码长度不能超过 128 位');
      return;
    }

    setLoading(true);
    try {
      const payload: {
        username: string;
        password: string;
        display_name?: string;
        invite_code?: string;
      } = {
        username: regUsername,
        password: regPassword,
        display_name: regDisplayName || undefined,
      };
      if (regStatus.requireInviteCode || regInviteCode.trim()) {
        payload.invite_code = regInviteCode;
      }
      await register(payload);
      const state = useAuthStore.getState();
      if (state.user?.role === 'admin' && state.setupStatus?.needsSetup) {
        navigate('/setup/providers');
        return;
      }
      const mustChange = useAuthStore.getState().user?.must_change_password;
      navigate(mustChange ? '/settings' : '/setup/channels');
    } catch (err) {
      setError(extractErrorMessage(err) || '注册失败');
    } finally {
      setLoading(false);
    }
  };

  // 会话状态未确认前不渲染表单：已登录用户因此看不到登录表单（直接跳工作台），
  // 未登录用户等待的正是 index.html 已预发的 /api/auth/me，几乎无额外等待。
  if (initialized !== true || !authChecked || authenticated) {
    return <LogoLoading full />;
  }

  return (
    <div className="landing-page overflow-hidden relative">
      {/* 顶部导航 */}
      <nav className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between py-2.5" style={{paddingLeft:'40px',paddingRight:'24px'}}>
        <img src="/icons/logo-horizontal.png" alt="sanshi AI"
             style={{height:'56px',width:'auto',objectFit:'contain',display:'block'}} />
        {/* 交付版：GitHub 外链默认隐藏，可经 window.__PRODUCT_URL__ 注入产品官网 */}
        {typeof window !== 'undefined' && (window as any).__PRODUCT_URL__ ? (
          <a href={(window as any).__PRODUCT_URL__} target="_blank" rel="noopener noreferrer"
             className="px-4 py-2 rounded-full border border-[#e3ddcf] text-[#6d7686] hover:border-[#c9bda4] hover:bg-[#f5efe2] hover:text-[#1e3a5f] transition-all text-sm">
            官网
          </a>
        ) : null}
      </nav>

      {/* 光斑叠加层：极淡 navy + bronze 暖光，保持象牙白纸感 */}
      <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute w-[520px] h-[520px] rounded-full blur-[130px] opacity-[0.55]"
             style={{background:'radial-gradient(circle, rgba(30,58,95,0.12), transparent 70%)', top:'6%', left:'4%'}} />
        <div className="absolute w-[420px] h-[420px] rounded-full blur-[110px] opacity-[0.45]"
             style={{background:'radial-gradient(circle, rgba(161,116,58,0.10), transparent 70%)', top:'44%', left:'36%'}} />
        <div className="absolute w-[460px] h-[460px] rounded-full blur-[120px] opacity-[0.5]"
             style={{background:'radial-gradient(circle, rgba(44,77,120,0.10), transparent 70%)', bottom:'8%', right:'6%'}} />
      </div>

      {/* 网格底纹（浅色） */}
      <div className="absolute inset-0 z-0 pointer-events-none opacity-[0.06]"
           style={{backgroundImage:'linear-gradient(rgba(30,58,95,0.4) 1px, transparent 1px), linear-gradient(90deg, rgba(30,58,95,0.4) 1px, transparent 1px)', backgroundSize:'60px 60px'}} />

      {/* 主布局 */}
      <div className="relative z-10 flex min-h-screen flex-col lg:flex-row items-center justify-center gap-12 px-6 py-20">

        {/* 左侧 Hero 区 */}
        <div className="flex-1 max-w-xl lg:block hidden">
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full mb-8 landing-badge">
            <span className="text-xs text-[#a1743a]">◆</span>
            <span className="text-xs text-[#4a5566]">为外贸团队而生的数字员工</span>
          </div>

          <h1 className="text-5xl font-bold leading-tight mb-4">
            <span style={{color:'#1c2b3a'}}>把询盘到收汇</span><br/>
            <span className="landing-gradient-text">交给数字员工</span>
          </h1>

          <p className="text-lg text-[#6d7686] mb-8 max-w-lg text-pretty">
            覆盖客户、报价、订单、单证、邮件的全链路外贸工作台。私有化部署，客户数据自持，团队共用同一套账本。
          </p>

          {/* 三个 Pill 标签：业务卖点（navy / bronze 单一品牌色系） */}
          <div className="flex flex-wrap gap-3 mb-12">
            <span className="pill-navy">● 客户与询盘</span>
            <span className="pill-bronze">● 报价与订单</span>
            <span className="pill-navy-soft">● 邮件与单证</span>
          </div>

          {/* 三层同心圆动画环 */}
          <div className="relative w-32 h-32 mx-auto lg:mx-0">
            <div className="absolute inset-0 rounded-full border-2 border-[#1e3a5f]/20 animate-spin" style={{animationDuration:'8s'}} />
            <div className="absolute inset-2 rounded-full border-2 border-[#a1743a]/20 animate-spin" style={{animationDuration:'6s', animationDirection:'reverse'}} />
            <div className="absolute inset-4 rounded-full border-2 border-[#2c4d78]/20 animate-spin" style={{animationDuration:'4s'}} />
            <div className="absolute inset-0 flex items-center justify-center">
              <img src={brandIconSrc} alt={appName} className="w-12 h-12" />
            </div>
          </div>
        </div>

        {/* 右侧登录卡片 */}
        <div className="w-full max-w-md">
          <div className="landing-card">
            {/* 顶部品牌细条：navy → bronze */}
            <div className="h-1" style={{background:'linear-gradient(90deg, #1e3a5f 0%, #2c4d78 52%, #a1743a 100%)'}} />

            <div className="p-8">
              {/* Logo */}
              <div className="flex justify-center mb-2">
                <img src={brandIconSrc} alt={appName} className="w-16 h-16" />
              </div>
              <p className="text-center text-sm text-muted-foreground mb-4">
                登录以继续使用 {appName}
              </p>

              {/* Tab 切换器：登录 | 注册 */}
              <div className="flex justify-center mb-8">
                <div className="tab-switcher">
                  <button onClick={() => switchTab('login')}
                    className={`px-6 py-2 rounded-full text-sm font-medium transition-all ${tab === 'login' ? 'bg-[#1e3a5f] text-[#faf8f2] shadow-[0_2px_8px_rgba(30,58,95,0.22)]' : 'text-[#6d7686] hover:text-[#1e3a5f]'}`}>
                    登录
                  </button>
                  <button onClick={() => switchTab('register')}
                    className={`px-6 py-2 rounded-full text-sm font-medium transition-all ${tab === 'register' ? 'bg-[#1e3a5f] text-[#faf8f2] shadow-[0_2px_8px_rgba(30,58,95,0.22)]' : 'text-[#6d7686] hover:text-[#1e3a5f]'}`}>
                    注册
                  </button>
                </div>
              </div>

              {error && (
                <div role="alert" className="mb-4 p-3 rounded-xl bg-[#f6e6e0] text-[#b3402a] text-sm text-center">
                  {error}
                </div>
              )}

              {/* ── Login Form ── */}
              {tab === 'login' && (
                <>
                  <form onSubmit={handleLogin}>
                    <div className="mb-4">
                      <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-login-user">用户名</label>
                      <input
                        id="sl-login-user"
                        className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm"
                        type="text"
                        value={loginUsername}
                        onChange={(e) => setLoginUsername(e.target.value)}
                        placeholder="请输入用户名"
                        required
                        autoFocus
                        autoComplete="username"
                      />
                    </div>

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-login-pass">密码</label>
                      <input
                        id="sl-login-pass"
                        className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm"
                        type="password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="请输入密码"
                        required
                        autoComplete="current-password"
                      />
                    </div>

                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl font-medium text-[#faf8f2] transition-all bg-[#1e3a5f] hover:bg-[#16293f] disabled:opacity-70 shadow-[0_4px_14px_rgba(30,58,95,0.24)]">
                      {loading && <Loader2 className="size-4 animate-spin inline" />}
                      {loading ? ' 登录中...' : '登 录'}
                    </button>
                  </form>

                  {regStatus.allowRegistration && (
                    <p className="text-center text-sm text-[#6d7686] mt-4">
                      {regStatus.requireInviteCode ? '有邀请码？' : '还没有账户？'}
                      <button type="button" onClick={() => switchTab('register')} className="ml-1 text-[#1e3a5f] font-medium hover:text-[#a1743a] hover:underline">
                        去注册
                      </button>
                    </p>
                  )}
                </>
              )}

              {/* ── Register Form ── */}
              {tab === 'register' && (
                <>
                  <form onSubmit={handleRegister}>
                    {regStatus.requireInviteCode && (
                      <div className="mb-4">
                        <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-reg-invite">邀请码</label>
                        <input
                          id="sl-reg-invite"
                          className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm font-mono"
                          type="text"
                          value={regInviteCode}
                          onChange={(e) => setRegInviteCode(e.target.value)}
                          placeholder="请输入邀请码"
                          required
                          autoFocus
                        />
                      </div>
                    )}

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-reg-user">用户名</label>
                      <input
                        id="sl-reg-user"
                        className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm"
                        type="text"
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value)}
                        placeholder="3-32 位字母、数字或下划线"
                        required
                        autoFocus={!regStatus.requireInviteCode}
                      />
                    </div>

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-reg-display">
                        显示名称 <span className="font-normal text-[#9aa0a8]">(可选)</span>
                      </label>
                      <input
                        id="sl-reg-display"
                        className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm"
                        type="text"
                        value={regDisplayName}
                        onChange={(e) => setRegDisplayName(e.target.value)}
                        placeholder="留空则使用用户名"
                      />
                    </div>

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-[#1c2b3a]/80 mb-1" htmlFor="sl-reg-pass">密码</label>
                      <input
                        id="sl-reg-pass"
                        className="w-full px-4 py-3 rounded-xl bg-white border border-[#e3ddcf] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/15 outline-none transition-all text-sm"
                        type="password"
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="至少 8 位"
                        required
                      />
                    </div>

                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl font-medium text-[#faf8f2] transition-all bg-[#1e3a5f] hover:bg-[#16293f] disabled:opacity-70 shadow-[0_4px_14px_rgba(30,58,95,0.24)]">
                      {loading && <Loader2 className="size-4 animate-spin inline" />}
                      {loading ? ' 注册中...' : '注 册'}
                    </button>
                  </form>

                  <p className="text-center text-sm text-[#6d7686] mt-4">
                    已有账户？
                    <button type="button" onClick={() => switchTab('login')} className="ml-1 text-[#1e3a5f] font-medium hover:text-[#a1743a] hover:underline">
                      去登录
                    </button>
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <footer className="relative z-10 text-center py-6 text-sm text-[#9aa0a8]">
        &copy; 2026 sanshi AI &middot; 私有化部署的外贸 AI 工作台
      </footer>
    </div>
  );
}
