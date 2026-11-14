// 智能体名册（团队页 / 员工详情页 / 召唤选择器共用）
//
// 单一数据源：GET /api/bot-groups/team-directory（后端 team-roster 编制 + 自建智能体）。
// 页面不再各自取数，也不再读前端写死的示例名册——多处看到的是同一个人。
//
// 2026-11-05 变更：分组口径由「staff / expert 身份」改为**外贸业务流程环节**。
// 原来那两类在模型、runtime_policy、工具、入会资格上完全一致，只有提示词深浅不同
// （专家是 835 字口径要点、员工是 ~2900 字岗位底稿），按身份分只会让人找不到入口。
// 用户找人是按「我要做哪一步」来找的，所以分组必须按业务环节。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  capabilityChips,
  fetchTeamDirectory,
  type DirectoryProcess,
  type ProcessGroup,
  type TeamDirectory,
  type TeamDirectoryItem,
} from '../services/team-directory';

export { capabilityChips };
export type { DirectoryProcess, ProcessGroup };

/** 名册条目（形状与接口条目一致，分组信息看 `process`）。 */
export type DirectoryEntry = TeamDirectoryItem;

/** 自建智能体不进编制，单独成组，所以 key 用 'custom'。 */
export type DirectoryTabKey = 'all' | DirectoryProcess;

/**
 * 分组顺序与兜底文案。
 *
 * label 以接口为准（后端 TEAM_PROCESSES），这里的 label 只在接口还没回来时
 * 顶一下，保证首屏不会出现空 tab。顺序必须与后端一致。
 */
export const DIRECTORY_TABS = [
  { key: 'all', label: '全部' },
  { key: 'marketing', label: '获客营销' },
  { key: 'sales', label: '销售报价' },
  { key: 'supply', label: '供应链采购' },
  { key: 'production', label: '生产品控' },
  { key: 'fulfillment', label: '履约单证' },
  { key: 'finance', label: '财务风控' },
  { key: 'service', label: '客户服务' },
  { key: 'platform', label: '内部支撑' },
  { key: 'custom', label: '自建智能体' },
] as const satisfies ReadonlyArray<{ key: DirectoryTabKey; label: string }>;

/**
 * 把后端名册摊平成页面用的条目数组（按业务环节顺序 → 自建智能体）。
 * 组内顺序沿用后端 `all` 的既有排序（编制 order）。
 */
export function toDirectoryEntries(
  directory: TeamDirectory | null,
): DirectoryEntry[] {
  if (!directory) return [];
  return [...directory.all, ...directory.selfBuilt];
}

/** 分组计数（真实名册；没有对应来源时就是 0，不硬凑分类）。 */
export function directoryTabCounts(
  directory: TeamDirectory | null,
): Record<DirectoryTabKey, number> {
  const counts = { all: 0 } as Record<DirectoryTabKey, number>;
  for (const tab of DIRECTORY_TABS) {
    if (tab.key === 'all') {
      counts.all = directory?.totals.all ?? 0;
    } else if (tab.key === 'custom') {
      counts.custom = directory?.totals.selfBuilt ?? 0;
    } else {
      counts[tab.key] = directory?.totals.byProcess?.[tab.key] ?? 0;
    }
  }
  return counts;
}

/**
 * 渲染用的 tab 列表：key/顺序固定在 DIRECTORY_TABS，
 * label 与提示语取接口 processGroups（避免前后端各写一份文案又跑偏）。
 */
export function buildDirectoryTabs(
  directory: TeamDirectory | null,
): Array<{ key: DirectoryTabKey; label: string; hint: string; count: number }> {
  const counts = directoryTabCounts(directory);
  const labelOf = new Map(
    (directory?.processGroups ?? []).map((g) => [g.key, g] as const),
  );
  return DIRECTORY_TABS.map((tab) => {
    const g = labelOf.get(tab.key as DirectoryProcess);
    return {
      key: tab.key,
      label: g?.label ?? tab.label,
      hint: g?.hint ?? '',
      count: counts[tab.key] ?? 0,
    };
  });
}

export interface TeamDirectoryState {
  directory: TeamDirectory | null;
  entries: DirectoryEntry[];
  processGroups: ProcessGroup[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * 拉名册（多处共用）。
 * 失败时返回可重试的 error，不静默退回写死的示例数据。
 */
export function useTeamDirectory(): TeamDirectoryState {
  const [directory, setDirectory] = useState<TeamDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDirectory(await fetchTeamDirectory());
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : '名册加载失败，请稍后重试。',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => toDirectoryEntries(directory), [directory]);
  const processGroups = useMemo(
    () => directory?.processGroups ?? [],
    [directory],
  );

  return {
    directory,
    entries,
    processGroups,
    loading,
    error,
    reload: () => void load(),
  };
}

/** 关键词过滤（名称/岗位/职责/标签，都不区分大小写）。 */
export function filterDirectoryEntries(
  entries: DirectoryEntry[],
  tab: DirectoryTabKey,
  keyword: string,
): DirectoryEntry[] {
  const kw = keyword.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (tab === 'all' || e.process === tab) &&
      (!kw ||
        [e.name, e.title, e.blurb, e.tags]
          .join(' ')
          .toLowerCase()
          .includes(kw)),
  );
}
