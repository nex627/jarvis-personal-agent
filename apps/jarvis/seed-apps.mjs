/**
 * AnyApp 验证 seed（docs/265）
 *
 * 读 apps-schemas/*.json → 建 app → 灌演示数据（幂等：已有行就跳过）。
 * 必须在容器内跑（宿主机直写挂载库会因 WAL 与容器不一致）。
 *
 * 用法：docker exec -w /app jarvis node seed-apps.mjs
 *       SEED_USER=u_8c379be4 docker exec -e SEED_USER=u_8c379be4 -w /app jarvis node seed-apps.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, insertAppRow, listAppRows } from './app-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'apps-schemas');
const ORG = process.env.SEED_ORG || 'sanshi';
const USER = process.env.SEED_USER || 'u_dev_admin';

const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
const schemas = {};
for (const f of files) {
  const s = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  schemas[s.id] = s;
  try {
    createApp(ORG, USER, s);
    console.log(`[app] ${s.id} · ${s.title}`);
  } catch (e) {
    console.log(`[app] ${s.id} 跳过：${e.code || ''} ${e.message}`);
  }
}

const has = (key, entity) => {
  try { return listAppRows(ORG, USER, key, { entity, limit: 1 }).length > 0; } catch { return false; }
};
const add = (key, entity, data) => insertAppRow(ORG, USER, key, { entity, data });

/* ── 养花 ── */
if (!has('gardening', 'plant')) {
  const plants = [
    { name: '绿萝阿吕', species: '绿萝', location: '客厅', acquired: '2026-09-12' },
    { name: '虎皮兰', species: '虎尾兰', location: '阳台', acquired: '2026-10-03' },
    { name: '多肉拼盘', species: '景天科', location: '办公室', acquired: '2026-11-20' },
  ];
  const ids = {};
  for (const p of plants) ids[p.name] = add('gardening', 'plant', p).id;
  add('gardening', 'care_log', { plant: ids['绿萝阿吕'], action: '浇水', at: '2026-12-01 08:20', note: '土干了才浇' });
  add('gardening', 'care_log', { plant: ids['绿萝阿吕'], action: '施肥', at: '2026-12-04 19:10', note: null });
  add('gardening', 'care_log', { plant: ids['虎皮兰'], action: '浇水', at: '2026-12-05 07:40', note: null });
  add('gardening', 'care_log', { plant: ids['多肉拼盘'], action: '换盆', at: '2026-12-06 15:00', note: '换了大一号盆' });
  console.log('[seed] gardening 3 盆 + 4 条记录');
}

/* ── 记账 ── */
if (!has('ledger', 'entry')) {
  const accounts = [
    { name: '招行储蓄卡', kind: '银行卡' },
    { name: '微信零钱', kind: '微信' },
  ];
  const acc = {};
  for (const a of accounts) acc[a.name] = add('ledger', 'account', a).id;
  add('ledger', 'entry', { title: '买菜', account: acc['微信零钱'], amount: 42.5, direction: '支出', at: '2026-12-05' });
  add('ledger', 'entry', { title: '地铁充值', account: acc['微信零钱'], amount: 100, direction: '支出', at: '2026-12-05' });
  add('ledger', 'entry', { title: '兼职收入', account: acc['招行储蓄卡'], amount: 1200, direction: '收入', at: '2026-12-04' });
  add('ledger', 'entry', { title: '咖啡', account: acc['微信零钱'], amount: 28, direction: '支出', at: '2026-12-06' });
  console.log('[seed] ledger 2 账户 + 4 条流水');
}

/* ── 跑步 ── */
if (!has('running', 'run')) {
  add('running', 'run', { day: '2026-12-02', distance: 5.2, duration: 31, route: '滨河绿道', feel: '轻松' });
  add('running', 'run', { day: '2026-12-04', distance: 3.1, duration: 22, route: '小区环路', feel: '正常' });
  add('running', 'run', { day: '2026-12-06', distance: 8.0, duration: 52, route: '奥体公园', feel: '吃力' });
  console.log('[seed] running 3 条');
}

/* ── 读书 ── */
if (!has('reading', 'book')) {
  add('reading', 'book', { title: '高效能人士的七个习惯', author: '柯维', status: '读完', pages: 368, labels: ['方法', '效率'] });
  add('reading', 'book', { title: '系统之美', author: '梅多斯', status: '在读', pages: 246, labels: ['系统'] });
  add('reading', 'book', { title: '穷查理宝典', author: '芒格', status: '想读', pages: 512, labels: ['投资', '思维'] });
  console.log('[seed] reading 3 本');
}

console.log(`[done] user=${USER} org=${ORG}`);
