// 独立应用智能体桥：复用平台智能体，走本应用后端 /api/agent/invoke（服务端带票据调 SDK）。
// 产出按 docs/208 §4.2 落为内容日历草稿（source_kind='agent'），不自动发布、不跳过人审。
import { createSocialPost } from '@/social/social-business';
import { toast } from 'sonner';
import { appPath } from '@/lib/appBase';

export async function invokeDigitalEmployee(
  _kind: string,
  input: string,
  _summon?: { title?: string; subtitle?: string },
): Promise<boolean> {
  try {
    const res = await fetch(appPath('/api/agent/invoke'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input }),
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) { window.location.href = appPath('/auth/start'); return false; }
      toast.error((data as { error?: string }).error || '智能体调用失败');
      return false;
    }
    // 产出文本：SDK 实测结构是 { output: { result: { text|message } } }（docs/208 §4.2）。
    // payload 是输入回显，不能当产出——否则草稿会存成用户自己刚写的话。
    const d = data as Record<string, unknown>;
    const text = extractOutputText(d);
    if (text.trim()) {
      await createSocialPost({
        content: text.slice(0, 6000),
        source_kind: 'agent',
        source_note: '智能体生成 · 待人工审核',
      });
      toast.success('已生成内容草稿，请在内容日历查看');
    } else {
      toast.success('已提交给宣传岗，请到 AI 工作台查看产出');
    }
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '智能体调用失败');
    return false;
  }
}


/** 从 SDK invoke 响应中提取产出文本；payload 是输入回显，一律不取。 */
function extractOutputText(d: Record<string, unknown>): string {
  const pick = (o: Record<string, unknown>): string => {
    for (const k of ['text', 'message', 'content']) {
      const v = o[k];
      if (typeof v === 'string' && v.trim()) return v;
    }
    return '';
  };
  const out = d.output;
  if (typeof out === 'string') return out;
  if (out && typeof out === 'object') {
    const o = out as Record<string, unknown>;
    const r = o.result;
    if (r && typeof r === 'object') { const t = pick(r as Record<string, unknown>); if (t) return t; }
    if (typeof r === 'string' && r.trim()) return r;
    const t = pick(o); if (t) return t;
  }
  return pick(d);
}
