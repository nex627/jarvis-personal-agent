import { create } from 'zustand';
import { api } from '../api/client';
import type { GroupInfo } from '../types';
import { normalizeGroupInteractionMode } from '../lib/interaction-mode';

export type { GroupInfo };

interface GroupsState {
  groups: Record<string, GroupInfo>;
  adminHostOnlyMode: boolean;
  loading: boolean;
  error: string | null;
  runnerStates: Record<string, 'idle' | 'running'>;
  loadGroups: () => Promise<void>;
  setRunnerState: (chatJid: string, state: 'idle' | 'running') => void;
  /**
   * 用「服务端权威快照」整体替换 running 集合（2026-11-05 修 D1）。
   *
   * 为什么必须有这个：`setRunnerState` 只会在收到 `runner_state:idle` 时删 key，
   * 而 WS 断线/漏事件/页面挂后台时那条 idle 收不到 —— 于是行内转圈永久留着，
   * 服务端其实早已 idle（本地库 `agents.status` 全为 idle 可证）。
   * 这里改成「不在这份快照里的一律清掉」，一次收口，不依赖逐条 idle。
   */
  syncRunnerStates: (runningJids: readonly string[]) => void;
}

export const useGroupsStore = create<GroupsState>((set) => ({
  groups: {},
  adminHostOnlyMode: false,
  loading: false,
  error: null,
  runnerStates: {},

  loadGroups: async () => {
    set({ loading: true });
    try {
      const data = await api.get<{
        groups: Record<string, GroupInfo>;
        admin_host_only_mode?: boolean;
      }>('/api/groups');
      const groups = Object.fromEntries(
        Object.entries(data.groups).map(([jid, group]) => [
          jid,
          normalizeGroupInteractionMode(group),
        ]),
      );
      set({
        groups,
        adminHostOnlyMode: data.admin_host_only_mode === true,
        loading: false,
        error: null,
      });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  setRunnerState: (chatJid: string, state: 'idle' | 'running') => {
    set((s) => {
      if (state === 'idle') {
        const { [chatJid]: _, ...rest } = s.runnerStates;
        return { runnerStates: rest };
      }
      return { runnerStates: { ...s.runnerStates, [chatJid]: state } };
    });
  },

  syncRunnerStates: (runningJids) => {
    const next: Record<string, 'idle' | 'running'> = {};
    for (const jid of runningJids) {
      if (jid) next[jid] = 'running';
    }
    set((s) => {
      // 集合完全相同就不写，避免每次快照都触发一次全局重渲染
      const prevKeys = Object.keys(s.runnerStates);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => s.runnerStates[k] === 'running')
      ) {
        return s;
      }
      return { runnerStates: next };
    });
  },
}));
