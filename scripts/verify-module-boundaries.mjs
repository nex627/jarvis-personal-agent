/**
 * 模块边界门禁（docs/204 §5.2）
 *
 * 拦四类越界：
 *   1. 前端模块互相 import
 *   2. 前端模块 import @/pages/*（页面层是待迁区）
 *   3. 前端模块 import 其他业务域的 components（共享层白名单除外）
 *   4. 后端 apps/<a> import apps/<b>
 * 另查：每个模块有 index.ts；App.tsx 的 lazy 不再指向三个应用的旧 pages/ 路径。
 *
 * 用法：node scripts/verify-module-boundaries.mjs [--selftest]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const WEB_MODULES = resolve(ROOT, 'web/src/modules');
const APPS = resolve(ROOT, 'src/apps');
const APP_TSX = resolve(ROOT, 'web/src/App.tsx');

// 共享层：与 docs/201 §18.3、docs/204 §4.1 一致。
const SHARED_COMPONENT_DOMAINS = new Set(['ui', 'common', 'layout', 'credits']);
// docs/204 §4.2 例外 2：被 growth / ContentDetailPage 复用，暂留共享层。
const SHARED_COMPONENT_FILES = new Set([
  '@/components/website/shared',
  '@/components/website/types',
]);
const MIGRATED_PAGES = ['EmailBusinessPage', 'SocialBusinessPage', 'SocialPostDetailPage', 'WebsitePage'];

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` — ${note}` : ''}`);
};

/** 返回违规原因，合法返回 null。纯函数，便于自检。 */
function violation(spec, owner) {
  // 1. 模块互引（含 @/modules/x 与相对路径 ../../modules/x）
  const mMod = /(?:@\/|\.\.\/)*modules\/([a-z0-9-]+)/.exec(spec);
  if (mMod && mMod[1] !== owner) return `模块互引：${owner} -> ${mMod[1]}`;

  // 2. 反向依赖页面层
  if (/(?:@\/|\.\.\/)*pages\//.test(spec)) return `反向依赖 pages：${spec}`;

  // 3. 跨域组件
  const mComp = /^@\/components\/([a-z0-9-]+)(\/[^'"]*)?/.exec(spec);
  if (mComp && !SHARED_COMPONENT_DOMAINS.has(mComp[1])) {
    if (!SHARED_COMPONENT_FILES.has(spec)) return `跨域组件：${spec}`;
  }

  // 4. 后端 app 互引
  const mApp = /(?:@\/|\.\.\/)*apps\/([a-z0-9-]+)/.exec(spec);
  if (mApp && mApp[1] !== owner) return `app 互引：${owner} -> ${mApp[1]}`;
  return null;
}

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/** 同时抓静态 import 与动态 import() 的模块字符串。 */
function importsOf(source) {
  const specs = [];
  for (const m of source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) specs.push(m[1]);
  return specs;
}

function scanModules(dir, kind) {
  let bad = 0;
  for (const file of walk(dir)) {
    const owner = relative(dir, file).split(/[\\/]/)[0];
    const src = readFileSync(file, 'utf8');
    for (const spec of importsOf(src)) {
      const why = violation(spec, owner);
      if (why) {
        bad++;
        check(`${kind} 边界：${relative(ROOT, file)}`, false, why);
      }
    }
  }
  return bad;
}

if (process.argv.includes('--selftest')) {
  const cases = [
    ['@/modules/social', 'mail', true],
    ['@/modules/mail', 'mail', false],
    ['@/pages/CrmPage', 'mail', true],
    ['@/components/finance/FinanceDashboard', 'mail', true],
    ['@/components/ui/button', 'mail', false],
    ['@/components/website/shared', 'website', false],
    ['../../apps/social/routes.js', 'mail', true],
    ['../../services/business/shared.js', 'social', false],
  ];
  for (const [spec, owner, shouldFail] of cases) {
    const got = violation(spec, owner) !== null;
    check(`自检 ${owner} <- ${spec}`, got === shouldFail, `期望${shouldFail ? '拦截' : '放行'}`);
  }
} else {
  check('前端模块入口 index.ts 齐全', ['knowledge', 'mail', 'social', 'website'].every((m) =>
    existsSync(join(WEB_MODULES, m, 'index.ts'))));
  check('后端 app 入口 index.ts 齐全', ['mail', 'social', 'website'].every((m) =>
    existsSync(join(APPS, m, 'index.ts'))));

  const badWeb = scanModules(WEB_MODULES, '前端');
  const badApi = scanModules(APPS, '后端');
  check('模块 import 边界', badWeb === 0 && badApi === 0,
    badWeb + badApi ? `${badWeb + badApi} 处越界` : '');

  const appSrc = existsSync(APP_TSX) ? readFileSync(APP_TSX, 'utf8') : '';
  const stale = MIGRATED_PAGES.filter((n) => appSrc.includes(`import('./pages/${n}')`));
  check('App.tsx lazy 已改指 modules/', stale.length === 0, stale.join(', '));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
