/**
 * 贾维斯 · 账本只读导出（docs/260 §5）
 *
 * 唯一职责：jarvis.db 三表 → 本地按月 Markdown 快照。
 * 硬性边界：
 *   - 只读库，不写库（源码零 db.run / db.exec 写调用）
 *   - 不做 import / 回流；导出物改了不生效
 *   - 失败显式报错 + 非零退出码，不生成半截文件
 *   - 只读连接 + WAL 一致性：宿主机直读挂载库，-shm/-wal 必须同目录可见
 *
 * 用法：node apps/jarvis/export-memory.mjs [输出目录]
 * 默认输出：D:/note/jarvis/memory
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(HERE, 'data', 'jarvis.db');
const OUT_DIR = process.argv[2] || 'D:/note/jarvis/memory';

const HEADER = [
  '# 贾维斯账本快照',
  '',
  `导出时间：${new Date().toISOString()}`,
  '来源：服务端 jarvis.db（records / goals / tasks）',
  '**本文件由服务端导出，手工修改不会生效。**',
  '',
  '---',
  '',
].join('\n');

function fail(msg) {
  console.error(`[export-memory] 失败：${msg}`);
  process.exit(1);
}

function day(ts) {
  if (!ts) return '未设日期';
  const n = Number(ts);
  if (!Number.isFinite(n)) return String(ts);
  return new Date(n).toISOString().slice(0, 10);
}

function money(n) {
  return n === null || n === undefined ? '' : ` ¥${Number(n).toFixed(2)}`;
}

const KIND_LABEL = {
  expense: '支出', income: '收入', fact: '事实', note: '随记',
  plant: '植物', plant_log: '养护', fitness: '健身',
};

try {
  if (!fs.existsSync(DB_PATH)) fail(`库不存在：${DB_PATH}`);
  // 只读打开；不建表、不 checkpoint、不写 WAL。
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  const records = db.prepare('SELECT id, kind, domain, content, amount, tags, created_at FROM records ORDER BY created_at DESC').all();
  const goals = db.prepare('SELECT id, title, status, domain, target_date, created_at FROM goals ORDER BY created_at DESC').all();
  const tasks = db.prepare('SELECT id, title, status, domain, due_at, created_at FROM tasks ORDER BY created_at DESC').all();
  db.close();

  const lines = [HEADER];
  const groups = [
    ['记录', records.length, records.map((r) => {
      const kind = KIND_LABEL[r.kind] || r.kind || '事实';
      const tags = r.tags ? ` ${String(r.tags).split(',').map((t) => `#${t.trim()}`).join(' ')}` : '';
      return `- \`${r.id}\` [${day(r.created_at)}] [${kind}/${r.domain}] ${r.content}${money(r.amount)}${tags}`;
    })],
    ['目标', goals.length, goals.map((g) => `- \`${g.id}\` [${g.status}] ${g.title}（截止 ${g.target_date || '未设期限'} / ${g.domain}）`)],
    ['待办', tasks.length, tasks.map((t) => `- \`${t.id}\` [${t.status}] ${t.title}（到期 ${t.due_at || '未设'} / ${t.domain}）`)],
  ];

  for (const [name, count, rows] of groups) {
    lines.push(`## ${name}（${count} 条）`, '');
    lines.push(...(rows.length ? rows : ['- 暂无']));
    lines.push('');
  }

  const content = lines.join('\n');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = path.join(OUT_DIR, `${new Date().toISOString().slice(0, 7)}.md`);
  const tmp = `${out}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, out); // 原子落盘，不产生半截文件

  console.log(`[export-memory] OK ${out}（records ${records.length} / goals ${goals.length} / tasks ${tasks.length}）`);
} catch (e) {
  fail(e?.message || String(e));
}
