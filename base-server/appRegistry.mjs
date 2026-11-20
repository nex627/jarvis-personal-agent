/**
 * 应用注册表（docs/weave/69 号 W1.5 · 72 号 §2.7 A2）
 *
 * 一句话：把 recipes/*.json 变成"工作台里能看到、能点进去"的应用条目。
 *
 * 设计取舍：
 *   1. **启动时自动登记**：扫 recipes/，没登记的按 draft 插入。加一个配方文件 → 重启即可见，
 *      但不会自动上架（上架是人的动作，避免有人往仓库里丢个文件就对外可见）。
 *   2. **只更新标题/图标/指纹，绝不改 status**：配方改动不该悄悄把下线的应用重新上架。
 *   3. **recipe_hash**：配方变了但状态还是 published 时，前端提示"配方已更新，建议复查"。
 *   4. **不拦直连 URL**：draft 应用直接访问 /app/f/xxx 仍可打开 —— 拦 URL 属于权限（66 号），
 *      在这里拦会把"内部试用"和"对外可用"搅在一起。W3 落地时统一在 subject 里判。
 *
 * 表结构见 sql/m12-app-registry.sql（IF NOT EXISTS，可重复执行；W2 的迁移执行器接管后仍有效）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, now, one, all, run } from './db.mjs';
import { listRecipes } from './factory.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DDL = path.join(ROOT, 'sql/m12-app-registry.sql');

let schemaReady = false;
export function ensureSchema() {
  if (schemaReady) return;
  db.exec(fs.readFileSync(DDL, 'utf8'));
  schemaReady = true;
}

export function recipeHash(recipe) {
  return crypto.createHash('sha1').update(JSON.stringify(recipe)).digest('hex').slice(0, 12);
}

/**
 * 扫配方并登记。返回 { added, updated, total }。
 * 不删行：配方被移除后注册行保留，人工可下架（保留历史，也避免"文件一删入口就消失"的惊悚）。
 */
export function syncRegistry() {
  ensureSchema();
  const recipes = listRecipes();
  let added = 0, updated = 0;
  for (const [key, recipe] of Object.entries(recipes)) {
    const hash = recipeHash(recipe);
    const title = recipe?.meta?.title || key;
    const icon = recipe?.meta?.icon || null;
    const row = one('SELECT app_key, title, icon FROM app_registry WHERE app_key = ?', key);
    if (!row) {
      run(
        `INSERT INTO app_registry (app_key, title, icon, recipe_hash, status, sort_order, updated_at)
         VALUES (?, ?, ?, ?, 'draft', 100, ?)`,
        key, title, icon, hash, now(),
      );
      added++;
    } else if (row.title !== title || row.icon !== icon) {
      // 只同步展示信息；recipe_hash 是「上架时的复查基线」，只在 publish 时更新。
      // 若这里也改 hash，recipe_changed 永远算不出来（配方一改就被自己抹平了）。
      run(
        'UPDATE app_registry SET title = ?, icon = ?, updated_at = ? WHERE app_key = ?',
        title, icon, now(), key,
      );
      updated++;
    }
  }
  return { added, updated, total: Object.keys(recipes).length };
}

/** 列表。默认只给已上架；includeUnpublished 给管理员用 */
export function listApps({ includeUnpublished = false } = {}) {
  ensureSchema();
  const rows = includeUnpublished
    ? all('SELECT * FROM app_registry ORDER BY sort_order, app_key')
    : all("SELECT * FROM app_registry WHERE status = 'published' ORDER BY sort_order, app_key");
  const recipes = listRecipes();
  return rows.map((r) => {
    const recipe = recipes[r.app_key];
    const currentHash = recipe ? recipeHash(recipe) : null;
    return {
      app_key: r.app_key,
      title: r.title,
      icon: r.icon,
      status: r.status,
      sort_order: r.sort_order,
      published_at: r.published_at,
      updated_at: r.updated_at,
      /** 配方还在不在（文件被删了但注册行还在 = stale） */
      recipe_exists: Boolean(recipe),
      /** 配方改过（已上架但指纹不一致）= 建议复查 */
      recipe_changed: Boolean(recipe) && r.status === 'published' && currentHash !== r.recipe_hash,
      views: recipe ? Object.keys(recipe.views || {}) : [],
      description: recipe?.meta?.description || null,
    };
  });
}

export function getApp(appKey) {
  ensureSchema();
  return one('SELECT * FROM app_registry WHERE app_key = ?', appKey) || null;
}

const VALID = new Set(['draft', 'published', 'offline']);

/** 上架 / 下架。只有管理员能调（路由层判角色，这里再挡一次非法状态） */
export function setStatus(appKey, status, actor = {}) {
  ensureSchema();
  if (!VALID.has(status)) return { error: 'BAD_STATUS' };
  const row = getApp(appKey);
  if (!row) return { error: 'NO_APP' };
  const publishedAt = status === 'published' ? (row.published_at || now()) : row.published_at;
  // 上架时把当前配方指纹记为「已复查基线」，之后配方再改才会被标 recipe_changed
  const recipe = listRecipes()[appKey];
  const baselineHash = status === 'published' && recipe ? recipeHash(recipe) : row.recipe_hash;
  run(
    'UPDATE app_registry SET status = ?, published_at = ?, published_by = ?, recipe_hash = ?, updated_at = ? WHERE app_key = ?',
    status, publishedAt, status === 'published' ? (actor.user_id || null) : row.published_by, baselineHash, now(), appKey,
  );
  return { ok: true, app: getApp(appKey) };
}

/** 粗粒度统计，给 /health 与验收脚本用 */
export function registryStats() {
  ensureSchema();
  const rows = all('SELECT status, COUNT(*) AS n FROM app_registry GROUP BY status');
  const out = { draft: 0, published: 0, offline: 0 };
  for (const r of rows) out[r.status] = Number(r.n);
  return out;
}
