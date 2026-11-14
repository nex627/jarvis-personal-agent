// 召唤意图（跨页传参）：数字员工页点「召唤」→ 落到聊天输入框的 chip
//
// 为什么用 store 而不是路由 state / query：
//   - 「召唤」发生在 /digital-staff，落点是 /chat 的输入框，两页之间没有共同父组件；
//   - 路由 state 会随刷新丢失、也不方便「已有一条未消费」的处理；
//   - store 是「一次性意图队列（长度 1）」：request 写入、MessageInput 挂载时 consume 取走，
//     取走即清空，避免用户回退后再进聊天又被老意图劫持。
import { create } from 'zustand';
import type { SummonSelection } from '@/components/chat/SummonPicker';

interface SummonIntentState {
  /** 待消费的召唤意图；null = 没有 */
  intent: SummonSelection | null;
  /** 写入意图（后召唤的覆盖前面的） */
  request: (intent: SummonSelection) => void;
  /** 取出并清空；没有则返回 null */
  consume: () => SummonSelection | null;
}

export const useSummonIntentStore = create<SummonIntentState>((set, get) => ({
  intent: null,
  request: (intent) => set({ intent }),
  consume: () => {
    const current = get().intent;
    if (current) set({ intent: null });
    return current;
  },
}));
