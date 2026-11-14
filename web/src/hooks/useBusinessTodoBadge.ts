// 站内待办红点：订单中心（采购申请）专用的未读计数。
//
// 为什么单独一个 hook、不并进 business store：
//   business store 的 `openTodoCount` 是「待办中心」的任务口径（人人可建待办），
//   这里统计的是 `business_todos`——采购申请这类**系统派发**的待办，两者不能混算，
//   否则「待办中心 3 条」和「订单中心 0 条」会互相打脸。
//
// 轮询 60s：待办是低频事件（订单确认才产生），实时性要求不高，
// 打开页面时立刻拉一次，之后靠定时器兜住后台产生的新待办。

import { useEffect, useState } from 'react';
import { loadBusinessTodoUnread } from '../services/trade-order-demo';

const POLL_MS = 60_000;

export function useBusinessTodoBadge(enabled = true): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const tick = async () => {
      try {
        const n = await loadBusinessTodoUnread();
        if (alive) setCount(n);
      } catch {
        // 接口不可用（未登录 / 离线）时不显示红点，不打断导航
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [enabled]);

  return count;
}
