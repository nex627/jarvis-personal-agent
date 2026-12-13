import { useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { appPath } from '@/lib/appBase';

/**
 * 对话页（docs/214）：嵌入平台工作台的对话区，不再自研消息渲染。
 *
 * 为什么嵌而不是重写：平台的对话区是 1.8 万行、跑了几十轮迭代的成品
 * （流式、markdown/代码高亮、虚拟滚动、输入法、工具卡片、断线重连）。
 * 自研一套必然重复踩这些坑，所以这里只做一层「壳」：
 * 由应用后端给出**同 host** 的平台地址，浏览器里 iframe 直接加载。
 *
 * 关键约束：iframe 的 host 必须与当前页面一致。
 * 平台登录态是 host 级 cookie，localhost 与 127.0.0.1 互不相认。
 */
export default function ChatEmbed() {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(appPath('/api/embed/chat'), { credentials: 'same-origin' })
      .then(async (r) => {
        if (r.status === 401) {
          window.location.href = appPath('/auth/start');
          return null;
        }
        return r.json();
      })
      .then((d) => {
        if (!alive || !d) return;
        if (d.url) setUrl(d.url);
        else setError(d.error || '拿不到对话地址');
      })
      .catch(() => {
        if (alive) setError('拿不到对话地址');
      });
    return () => {
      alive = false;
    };
  }, []);

  if (error) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#FAF9F6] px-6">
        <div className="max-w-[420px] rounded-xl border border-navy-900/[0.08] bg-white p-6">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-bronze-600" strokeWidth={1.75} />
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-navy-900">对话没能打开</p>
              <p className="mt-1 text-[13px] leading-[1.7] text-muted-foreground">
                {error}。可以刷新重试，或改用简易版先发一条。
              </p>
              <div className="mt-3 flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="text-[13px] font-semibold text-bronze-600 hover:underline"
                >
                  重试
                </button>
                <a href={appPath('/chat?mode=simple')} className="text-[13px] font-semibold text-foreground/70 hover:underline">
                  简易版
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full bg-white">
      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#FAF9F6]">
          <p className="motion-safe:animate-pulse text-[13px] text-muted-foreground" role="status" aria-live="polite">
            正在载入对话…
          </p>
        </div>
      )}
      {url && (
        <iframe
          title="对话"
          src={url}
          className="h-full w-full border-0"
          onLoad={() => setReady(true)}
        />
      )}
    </div>
  );
}
