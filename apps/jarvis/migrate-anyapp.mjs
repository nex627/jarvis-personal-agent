/**
 * AnyApp 迁移：旧 records 借表数据 → app_gardening_* 物理表（docs/265 §6）
 *
 * 幂等：目标实体已有行就跳过（加 --force 则先清空该 app 数据再迁）。
 * 不删 records 原行 —— 迁移期间 garden.html 仍可跑，两边并存。
 *
 * 用法：docker exec -w /app jarvis node migrate-anyapp.mjs
 *       docker exec -w /app jarvis node migrate-anyapp.mjs --force
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './data-store.mjs';
import { createApp, listAppRows, insertAppRow, listTables } from './app-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(fs.readFileSync(path.join(HERE, 'apps-schemas', 'gardening.json'), 'utf8'));
const ORG = process.env.SEED_ORG || 'sanshi';
const FORCE = process.argv.includes('--force');
const USERS = (process.env.MIGRATE_USERS || 'u_dev_admin,u_8c379be4').split(',').map((s) => s.trim()).filter(Boolean);

const ACTION = { plant_water: '浇水', plant_fertilize: '施肥', plant_log: '浇水' };
const iso = (ms) => {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function migrateUser(userId) {
  createApp(ORG, userId, SCHEMA); // 幂等：已建则只补 install

  const existingPlants = listAppRows(ORG, userId, 'gardening', { entity: 'plant', limit: 200 });

  if (existingPlants.length && !FORCE) {
    console.log(`[skip] ${userId} 已有 ${existingPlants.length} 盆，跳过（--force 可重迁）`);
    return;
  }
  if (FORCE) {
    for (const t of listTables('gardening')) {
      db.prepare(`DELETE FROM "${t}" WHERE org_id=? AND user_id=?`).run(ORG, userId);
    }
    console.log(`[clear] ${userId} 已清空 gardening 数据`);
  }

  const plants = db.prepare('SELECT id, content, created_at FROM records WHERE org_id=? AND user_id=? AND kind=? ORDER BY created_at')
    .all(ORG, userId, 'plant');

  const nameToRow = {};
  for (const p of plants) {
    const row = insertAppRow(ORG, userId, 'gardening', {
      entity: 'plant',
      data: { name: String(p.content || '').trim() || '未命名植物', species: null, location: null, acquired: iso(p.created_at).slice(0, 10) },
    });
    nameToRow[String(p.content || '').trim()] = row.id;
  }

  const logs = db.prepare(`SELECT id, kind, content, created_at FROM records
                           WHERE org_id=? AND user_id=? AND kind IN ('plant_water','plant_fertilize','plant_log')
                           ORDER BY created_at`).all(ORG, userId);

  let linked = 0;
  let orphan = 0;
  const fallback = Object.values(nameToRow)[0] || null;
  for (const l of logs) {
    const text = String(l.content || '');
    const hit = Object.keys(nameToRow).find((name) => name && text.includes(name));
    let plantId = hit ? nameToRow[hit] : fallback;
    if (!hit) orphan += 1;
    if (!plantId) continue;
    insertAppRow(ORG, userId, 'gardening', {
      entity: 'care_log',
      data: { plant: plantId, action: ACTION[l.kind] || '浇水', at: iso(l.created_at), note: hit ? null : text },
    });
    linked += 1;
  }

  console.log(`[migrate] ${userId} → ${plants.length} 盆 / ${linked} 条记录（其中 ${orphan} 条按兜底挂到第一盆）`);
}

for (const u of USERS) {
  try {
    migrateUser(u);
  } catch (e) {
    console.error(`[fail] ${u}:`, e.code || '', e.message);
  }
}
console.log('[done] 原 records 行未删除，garden.html 仍可用');
