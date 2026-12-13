/**
 * 配方应用数据源（69 号 W1.5）。
 *
 * `/apps` 与 `/apps/erp` 用的是同一份数据：应用注册表（扫 recipes/*.json 自动登记）
 * 加上每个配方的底座来源（origin）。两页共用这个 hook，免得各拉一遍、上下架后
 * 一边刷新一边还显示旧状态。
 *
 * 归类口径（docs/218 §2.1，2026-11-28 修订）：**origin=odoo 的配方是「智能应用」的一个套装内应用**，
 * 不是与单品应用并列的另一类。列表上仍以「智能ERP」一个入口出现，模块在 ERP 内部出现。判断走 origin，
 * 不写死 app_key 名单——采购、库存、单据中心以后加进来不用改代码。
 */
import { useCallback, useEffect, useState } from 'react';

import { api } from '@/api/client';

export type RegistryApp = {
  app_key: string;
  title: string;
  icon: string | null;
  status: 'draft' | 'published' | 'offline';
  published_at: string | null;
  recipe_exists: boolean;
  recipe_changed: boolean;
  views: string[];
  description: string | null;
};

type RegistryResp = {
  ok: boolean;
  apps: RegistryApp[];
  stats: { draft: number; published: number; offline: number };
  canManage: boolean;
};

type RecipeOrigin = { origin: string | null };

/** origin=odoo → 属于智能ERP 的模块 */
export const isErpOrigin = (origin: string | null | undefined): boolean =>
  (origin || '').toLowerCase() === 'odoo';

export function useFactoryApps({ showAll = false, isAdmin = false } = {}) {
  const [rows, setRows] = useState<RegistryApp[]>([]);
  /** app_key → 底座来源。配方未加载出来时为空，此时一律当"非 ERP"处理，不凭空归类。 */
  const [origins, setOrigins] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [d, r] = await Promise.all([
        api.get<RegistryResp>(
          `/base-sdk/v1/app/factory/apps${showAll && isAdmin ? '?all=1' : ''}`,
        ),
        api.get<{ ok: boolean; recipes: Record<string, RecipeOrigin> }>(
          '/base-sdk/v1/app/factory/recipes',
        ),
      ]);
      setRows(d.apps || []);
      const map: Record<string, string | null> = {};
      for (const [key, meta] of Object.entries(r.recipes || {})) map[key] = meta.origin ?? null;
      setOrigins(map);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取配方应用失败');
    } finally {
      setLoading(false);
    }
  }, [showAll, isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 上架 / 下线。上架是人的动作：新配方进仓库只会是 draft，不自动对外。 */
  const toggle = useCallback(async (row: RegistryApp) => {
    setBusy(row.app_key);
    setError('');
    try {
      const action = row.status === 'published' ? 'offline' : 'publish';
      await api.post(
        `/base-sdk/v1/app/factory/apps/${encodeURIComponent(row.app_key)}/${action}`,
        {},
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy('');
    }
  }, [load]);

  return { rows, origins, loading, error, busy, reload: load, toggle };
}
