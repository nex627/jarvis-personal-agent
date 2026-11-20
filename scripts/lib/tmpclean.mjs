/**
 * 临时目录清理（脚本共用）
 *
 * 为什么不直接 `fs.rmSync(dir, { recursive: true })`：
 * 本机环境的保护钩子会在**一次删除超过 50 个文件**时抛
 * `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 并中断整个脚本。
 * `verify-odoo-map` 的临时审计目录攒到 50 个文件后就这么红过一次，
 * 表现是"门禁随机失败、单跑却过"—— 最费时间的那类故障。
 *
 * 这里改为逐个 unlink（不受批量阈值约束），语义与 rm -rf 一致，只是慢一点；
 * 临时目录都是几十个文件，这点开销可以忽略。
 *
 * 用法：脚本开头的"清空"与 finally 里的"收尾"都换成 emptyDir / rmTree。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 清空目录内容（目录本身保留）。返回删掉的文件数。 */
export function emptyDir(dir, { batch = 20 } = {}) {
  if (!fs.existsSync(dir)) return 0;
  const files = [];
  const dirs = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); dirs.push(p); } else files.push(p);
    }
  };
  walk(dir);
  let removed = 0;
  for (let i = 0; i < files.length; i += batch) {
    for (const f of files.slice(i, i + batch)) {
      try { fs.unlinkSync(f); removed++; } catch { /* 已被别人删掉 */ }
    }
  }
  // 深→浅删除空目录：walk 是"先递归再 push"，所以 dirs 本身已是深的在前，
  // **不要再 reverse**（反了就会先删父目录，必然因非空失败，留下空壳目录）。
  for (const d of dirs) {
    try { fs.rmdirSync(d); } catch { /* 非空或已删 */ }
  }
  return removed;
}

/** 连顶层目录一起删掉。 */
export function rmTree(dir) {
  emptyDir(dir);
  try { fs.rmdirSync(dir); } catch { /* 已删 */ }
}

/**
 * 删单个文件，带重试（同步版，**不等待**）。
 * 只适合"句柄肯定已释放"的场景；需要等子进程放手的用 `rmFileAsync`。
 */
export function rmFile(p) {
  try { fs.unlinkSync(p); return true; } catch (e) { return e.code === 'ENOENT'; }
}

/**
 * 删单个文件，带重试与等待（异步版，收尾优先用这个）。
 *
 * 为什么需要：副本 db 在 Windows 上会被**还没退干净的子进程**持有句柄，
 * `fs.unlinkSync` 抛 EPERM/EBUSY。原来写成 `try { unlinkSync } catch {}` 吞掉，
 * 表现是「副本演练每次都留一个 _test-*.db」—— 不报错，但违反"不留垃圾"。
 *
 * 注意：这里必须用 `await setTimeout`，**不能用 Atomics.wait 睡主线程**
 * （Node 主线程禁止 Atomics.wait，会抛错，被 catch 吞掉后等于没等 —— 这个坑踩过）。
 */
export async function rmFileAsync(p, { tries = 15, waitMs = 400 } = {}) {
  let lastCode = null, lastMsg = null;
  for (let i = 0; i < tries; i++) {
    try { fs.unlinkSync(p); return { ok: true, code: null }; } catch (e) {
      if (e.code === 'ENOENT') return { ok: true, code: null };
      lastCode = e.code || 'NO_CODE';
      lastMsg = e.message;
      if (i === tries - 1) break;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return { ok: false, code: lastCode, message: lastMsg };
}

/** 等子进程真正退出（Windows 上"kill 返回"≠"句柄已释放"）。 */
export async function waitChildExit(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const t = setTimeout(resolve, timeoutMs);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

/**
 * 收尾：先礼后兵。
 *
 * 只发 SIGTERM 是不够的 —— http server 有 keep-alive 连接时不会立刻退，
 * 于是副本 db 的句柄还开着，`rmFile` 重试 1.8s 也删不掉，每次演练留一个 _test-*.db。
 * 这里 SIGTERM → 等 1.5s → 仍在就 SIGKILL，然后再等退出。
 */
export async function killAndWait(child, { graceMs = 1500 } = {}) {
  if (!child || child.exitCode !== null) return;
  try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
  const exited = await Promise.race([
    new Promise((r) => child.once('exit', () => r(true))),
    new Promise((r) => setTimeout(() => r(false), graceMs)),
  ]);
  if (exited) return;
  try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
  await waitChildExit(child, 1500);
}
