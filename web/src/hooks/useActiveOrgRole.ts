/**
 * 「我在当前这个组里是什么角色」—— 前台管理入口的判据。
 *
 * 组织像群组之后，`user.role === 'admin'` 不再等于「能管组织」：
 * 那个人在引擎里可能是管理员，但在当前这个组里只是普通成员；
 * 反过来，一个普通用户在**自己建的组**里就是群主，该看得见管理入口。
 *
 * 所以判据必须落到「当前组 + 我的组内角色」上，而不是人的全局属性。
 * 服务端也是同一口径（currentUser 按 X-Base-Org 重算），这里只是把
 * 入口的可见性对齐过去，避免出现「菜单有、点进去 403」。
 */
import { useEffect, useState } from 'react';
import { getActiveOrg, setActiveOrg } from '@/api/activeOrg';
import { orgsApi } from '@/api/orgs';

export interface ActiveOrgState {
  loading: boolean;
  orgId: string | null;
  role: string | null;
  isAdmin: boolean;
  /** 当前账号一个组都不在 */
  noOrg: boolean;
}

export function useActiveOrgRole(): ActiveOrgState {
  const [state, setState] = useState<Omit<ActiveOrgState, 'isAdmin'>>({
    loading: true,
    orgId: null,
    role: null,
    noOrg: false,
  });

  useEffect(() => {
    let alive = true;
    void orgsApi
      .mine()
      .then((list) => {
        if (!alive) return;
        const wanted = getActiveOrg();
        const hit = list.find((o) => o.org_id === wanted) || list[0] || null;
        // 本地记的组已经不在（被解散/移出）时，回落到第一个可用组
        if (hit && hit.org_id !== wanted) setActiveOrg(hit.org_id);
        setState({
          loading: false,
          orgId: hit?.org_id ?? null,
          role: hit?.role ?? null,
          noOrg: list.length === 0,
        });
      })
      .catch(() => {
        if (alive) setState({ loading: false, orgId: null, role: null, noOrg: true });
      });
    return () => {
      alive = false;
    };
  }, []);

  return {
    ...state,
    isAdmin: state.role === 'owner' || state.role === 'admin',
  };
}
