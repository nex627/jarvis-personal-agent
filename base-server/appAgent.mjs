/**
 * 224：应用专属智能体（一个应用 = 一个岗位智能体 + 它自己的会话）
 *
 * 为什么需要这个文件：
 *   引擎有硬规则「home 工作区必须绑内置智能体」（src/db.ts assignWorkspaceAgentProfile），
 *   所以**不能**把某个账号的工作台直接换成「领英运营」。要让应用里真的是领英运营，
 *   只能给这个用户开一个**应用专属工作区**，绑在岗位智能体上，应用内对话走它。
 *
 * 配置：config/app-agents.json
 *   { "social-growth": { "role_id": "staff-linkedin", "workspace_name": "社媒运营" } }
 *   · role_id 是引擎岗位库的 id（src/bot-group-staff-library*.ts），不是显示名
 *   · 文件不存在 / 该应用没配 → 一切照旧，应用回落「用户工作台 + 内置智能体」
 *
 * 258：应用专属「自定义档案」
 *   34 个岗位全是外贸职能，没有「个人助理」这种东西。所以 spec 也认 profile_id ——
 *   直接指向这个账号下的一条自定义智能体档案（如贾维斯），跳过岗位库。
 *   { "jarvis": { "profile_id": "<uuid>", "workspace_name": "贾维斯" } }
 *
 * 261：档案按引擎账号隔离（listAgentProfilesForUser），一个写死的 profile_id
 *   只对创建它的账号有效，别的账号读不到 → 回落 home。所以支持按底座 user_id 映射：
 *   { "jarvis": { "profiles": { "u_dev_admin": "<uuid>", "u_8c379be4": "<uuid>" } } }
 *   profiles[accountId] 优先；未命中回落顶层 profile_id（老格式兼容）；都没有才回落 home。
 *
 * 只读 + 一次幂等创建工作区；不改用户个人工作台，不新建智能体档案（档案由引擎自己落）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(root, 'config', 'app-agents.json');

let cache = { at: 0, data: {} };

/** 读配置（按 mtime 缓存，改文件不用重启）。 */
export function appAgentSpec(slug, accountId) {
  if (!slug) return null;
  try {
    const st = fs.statSync(FILE);
    const at = st.mtimeMs;
    if (cache.at !== at) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      cache = { at, data: raw && typeof raw === 'object' ? raw : {} };
    }
  } catch {
    return null;                       // 没配置文件 = 没配，不是错误
  }
  const hit = cache.data[slug];
  // docs/258：两种指定方式 —— role_id（引擎岗位库 34 个外贸岗）或 profile_id（自定义档案）。
  // docs/261：profile_id 可按底座 user_id 分账号映射（profiles 命中优先，顶层兜底）。
  // 都不给 = 该应用没配，回落 home。
  if (!hit || (!hit.role_id && !hit.profile_id && !hit.profiles)) return null;
  const exec = String(hit.execution_mode || '').trim();
  const mapped = accountId && hit.profiles && typeof hit.profiles === 'object'
    ? hit.profiles[String(accountId)]
    : null;
  const profileId = mapped ? String(mapped) : (hit.profile_id ? String(hit.profile_id) : null);
  return {
    roleId: hit.role_id ? String(hit.role_id) : null,
    profileId,
    workspaceName: String(hit.workspace_name || '').trim() || '应用会话',
    // 不配 = 走引擎默认（admin 且无 docker → host，其余 container）。
    // 没有 docker socket 的部署必须显式写 host，否则会话起不来（2026-11-28 测试服实测）。
    executionMode: exec === 'host' || exec === 'container' ? exec : null,
  };
}

const TTL_MS = 5 * 60 * 1000;
const memo = new Map();                // `${userId}|${slug}` → { at, val }

/**
 * 找到/建好这个应用该用的会话。
 * @returns {Promise<null | {jid, folder, profileId, name, avatar, created}>}
 *          null = 该应用没配智能体（调用方回落 home）
 */
export async function resolveAppAgent({ eng, slug, appName, userId }) {
  // docs/261：userId 是底座 user_id（u_* / 票据 tok.user_id），用它选这个账号的专属档案。
  const spec = appAgentSpec(slug, userId);
  if (!spec) return null;

  const key = `${userId || ''}|${slug}`;
  const hitMemo = memo.get(key);
  if (hitMemo && Date.now() - hitMemo.at < TTL_MS) return hitMemo.val;

  const profile = await readProfile({ eng, spec });
  if (!profile) return null;             // 没这个档案/岗位 → 回落，不猜
  return await useProfile({ eng, spec, key, appName, profile });
}

/** ① 取档案信息。两条路：profile_id（自定义档案）、role_id（岗位库名册）。 */
async function readProfile({ eng, spec }) {
  if (spec.profileId) {
    // docs/258：直接查这个账号的智能体清单，命中即用。不属于此账号/已归档 → null。
    const listRes = await eng('/api/agent-profiles');
    const list = (listRes.ok && Array.isArray(listRes.data?.profiles)) ? listRes.data.profiles : [];
    const p = list.find((x) => x && x.id === spec.profileId);
    if (!p) return null;
    return {
      id: p.id,
      name: p.name,
      avatar_emoji: p.avatar_emoji,
      avatar_color: p.avatar_color,
      avatar_url: p.avatar_url,
    };
  }
  // 名册接口顺带把 38 个岗位档案幂等落库（ensureStaffRoleProfiles 只挂在这里）。
  const td = await eng('/api/bot-groups/team-directory');
  const roster = (td.ok && Array.isArray(td.data?.all)) ? td.data.all : [];
  const role = roster.find((e) => e && e.role_id === spec.roleId);
  if (!role || !role.profile_id) return null;   // 岗位库没这个 id（配置写错）→ 回落
  return {
    id: role.profile_id,
    name: role.name,
    avatar_emoji: role.avatar_emoji,
    avatar_color: role.avatar_color,
    avatar_url: role.avatar_url,
  };
}

/** ②③ 复用：按档案找会话，没有就开一个（幂等）。 */
async function useProfile({ eng, spec, key, appName, profile }) {
  // ② 已有绑好这个智能体的会话就直接用（按 profile 认，不按名字认 —— 名字可改）
  const groupsRes = await eng('/api/groups');
  const groups = (groupsRes.ok && groupsRes.data && groupsRes.data.groups) || {};
  const hit = Object.entries(groups).find(
    ([jid, g]) => jid.startsWith('web:') && g && g.agent_profile_id === profile.id,
  );
  if (hit) {
    const val = {
      jid: hit[0],
      folder: hit[1].folder || null,
      profileId: profile.id,
      name: profile.name,
      avatar: {
        emoji: profile.avatar_emoji || hit[1].agent_profile_avatar_emoji || null,
        color: profile.avatar_color || hit[1].agent_profile_avatar_color || null,
        url: profile.avatar_url || hit[1].agent_profile_avatar_url || null,
      },
      created: false,
    };
    memo.set(key, { at: Date.now(), val });
    return val;
  }

  // ③ 没有就开一个（幂等失败不影响对话：返回 null，调用方回落 home）
  const created = await eng('/api/groups', {
    method: 'POST',
    body: JSON.stringify({
      name: spec.workspaceName || appName || '应用会话',
      agent_profile_id: profile.id,
      ...(spec.executionMode ? { execution_mode: spec.executionMode } : {}),
    }),
  });
  if (!created.ok || !created.data?.jid) return null;
  const val = {
    jid: created.data.jid,
    folder: created.data.group?.folder || null,
    profileId: profile.id,
    name: profile.name,
    avatar: {
      emoji: profile.avatar_emoji || null,
      color: profile.avatar_color || null,
      url: profile.avatar_url || null,
    },
    created: true,
  };
  memo.set(key, { at: Date.now(), val });
  return val;
}
