// 「请标书专家解析」按钮（2026-12-15 打通）
//
// 接的是海江自己的 /hj-api/expert/ask —— 内部走 bridge-login → 引擎 /api/messages
// → staff-bid 智能体 → 它会自己调 bid.* 工具（实测能搜到真实招标公告）。
//
// 边界（必须说清）：
// · 智能体是对话型的：给它一段文字/一份文件，它返回文字结论；
// · 它不会自动把结果写进数据库，也不会自动填进下面的评分点表；
// · 所以这里是「把专家的答复展示出来」，而不是「自动解析出评分点」。
import { useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { withBasePath } from '@/utils/url';

export default function ExpertAsk({
  prompt,
  label = '请标书专家解析',
  disabled,
  projectId,
}: {
  prompt: string;
  label?: string;
  disabled?: boolean;
  /** 传了就把该项目已上传的文档同步到专家工作区，专家才能读到文件 */
  projectId?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const ask = async () => {
    setBusy(true);
    setErr(null);
    setReply(null);
    try {
      const r = await fetch(withBasePath('/hj-api/expert/ask'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: prompt, projectId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setReply(String(d.reply || ''));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3">
      <Button size="sm" variant="outline" onClick={() => void ask()} disabled={busy || disabled}>
        {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1 h-3.5 w-3.5" />}
        {busy ? '专家思考中…（可能要 30-60 秒）' : label}
      </Button>

      {err && (
        <div className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-800">
          调用失败：{err}
        </div>
      )}

      {reply && (
        <div className="mt-3 rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4] px-3.5 py-3">
          <div className="mb-1.5 text-[11px] font-medium text-navy-900/70">标书专家答复</div>
          <div className="whitespace-pre-wrap text-[12px] leading-relaxed text-navy-900/85">{reply}</div>
          <div className="mt-2 border-t border-navy-900/[0.06] pt-2 text-[11px] leading-relaxed text-navy-900/45">
            这是智能体的文字答复，尚未写回下方评分点表；需要人工确认后再录入。
          </div>
        </div>
      )}
    </div>
  );
}
