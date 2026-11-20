#!/usr/bin/env node
/**
 * 一键接入：在平台上架应用 → 配来源白名单 → 开启给组织 → 生成 .env
 *
 * 用法（最少三个参数）：
 *   node connect.mjs --platform https://erp.sanshiai.com/base-test \
 *                    --org sszz --username admin \
 *                    --slug reel --name 横竖屏视频工坊 \
 *                    --origin https://video.example.com --entry https://video.example.com/
 *
 * 可选：
 *   --exchange-key <k>   平台开了 BASE_EXCHANGE_KEY 时必填（生产必填）
 *   --enable-org <org>   要开启给哪家组织，默认同 --org
 *   --rotate             强制轮换密钥（旧密钥立即失效）
 *   --dry-run            只打印将要做什么，不写平台、不写文件
 *
 * 幂等：同一个 slug 重复跑只会更新资料，不会重复建应用。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeEnv } from './env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}

/** 收集可重复参数：--origin a --origin b */
function args(name) {
  const out = [];
  process.argv.forEach((v, i) => {
    if (v === `--${name}`) {
      const next = process.argv[i + 1];
      if (next && !next.startsWith('--')) out.push(next);
    }
  });
  return out;
}

const platform = String(arg('platform', process.env.PLATFORM_BASE)).replace(/\/+$/, '');
const org = arg('org', process.env.PLATFORM_ORG || 'sanshi');
const username = arg('username', process.env.PLATFORM_USERNAME || 'admin');
const exchangeKey = arg('exchange-key', process.env.BASE_EXCHANGE_KEY);
const slug = (arg('slug', 'reel') || '').toLowerCase();
const name = arg('name', '');
const entry = arg('entry');
const origins = args('origin');
const enableOrg = arg('enable-org', org);
const rotate = arg('rotate') === 'true';
const dryRun = arg('dry-run') === 'true';

// 同机部署时，.env 应该写进应用自己的目录，而不是工具目录。
// 默认还是写本目录（本地跑示例站的场景）。
const envOut = arg('env-out', '');
const publicUrl = arg('public-url', '');
const port = arg('port', '');

const fail = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };
const step = (msg) => console.log(`\n· ${msg}`);

if (!platform) fail('缺 --platform，例如 https://erp.sanshiai.com/base-test');
if (!slug) fail('缺 --slug，例如 reel');
if (!name) fail('缺 --name，例如 横竖屏视频工坊');
if (!origins.length) fail('缺 --origin，填视频站自己的裸域名，例如 https://video.example.com');

/** --env-out 可以是目录（写 <dir>/.env），也可以直接给 .env 文件路径 */
const envFile = !envOut
  ? path.join(HERE, '.env')
  : (envOut.endsWith('.env') ? path.resolve(envOut) : path.join(path.resolve(envOut), '.env'));

// 本地先自检一遍格式：与其被平台 400 打回来，不如在这里说清楚
for (const o of origins) {
  let u;
  try { u = new URL(o); } catch { fail(`--origin ${o} 不是合法地址`); }
  if (u.pathname !== '/' || u.search || u.hash) {
    fail(`--origin ${o} 带了路径/参数。白名单只收域名，例如 ${u.origin}`);
  }
}

/** 统一的平台调用：把 ok:false 的 code/reason 原样抛出来，别吞掉 */
async function api(method, p, { body, cookie } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (exchangeKey) headers['x-base-exchange-key'] = exchangeKey;
  const res = await fetch(platform + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 300) }; }
  if (!res.ok || data.ok === false) {
    const detail = data.code ? `${data.code} — ${data.reason || ''}` : (data.raw || `HTTP ${res.status}`);
    throw new Error(`${method} ${p} 失败：${detail}`);
  }
  return { data, res };
}

(async () => {
  // ── ① 拿一个管理员会话 ────────────────────────────────────────────
  // 平台的管理接口走 cookie，不认 Bearer。这里用「组织 + 用户名」换 base_sid，
  // 生产环境必须同时带 X-Base-Exchange-Key，否则平台会 401。
  step(`登录平台 ${platform}`);
  let cookie = '';
  {
    const res = await fetch(platform + '/admin/v1/session', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(exchangeKey ? { 'x-base-exchange-key': exchangeKey } : {}),
      },
      body: JSON.stringify({ org_id: org, username }),
    });
    const data = await res.json().catch(() => ({}));
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
    cookie = String(setCookie[0] || '').split(';')[0];
    if (!res.ok || !cookie) {
      const hint = data.code === 'bad_exchange_key'
        ? '平台开了 BASE_EXCHANGE_KEY，请加 --exchange-key'
        : (data.reason || '检查 --org / --username');
      fail(`登录失败：${data.code || res.status} — ${hint}`);
    }
  }
  console.log(`  ✓ 会话已建立（${org} / ${username}）`);

  if (dryRun) {
    console.log('\n[dry-run] 将执行：');
    console.log(`  1) 上架或更新 ${slug}，白名单 ${origins.join(', ')}`);
    console.log(`  2) 开启给组织 ${enableOrg}`);
    console.log('  3) 写 .env');
    return;
  }

  // ── ② 上架 / 更新 ────────────────────────────────────────────────
  step(`查应用 ${slug}`);
  const { data: list } = await api('GET', '/admin/v1/apps', { cookie });
  const existing = (list.items || []).find((a) => a.slug === slug);

  let appId = existing?.id;
  let secret = '';

  if (existing) {
    console.log(`  ✓ 已存在 ${appId}（状态 ${existing.status}），改为更新资料`);
    await api('PATCH', `/admin/v1/apps/${appId}`, {
      cookie,
      body: { name, entry_url: entry || existing.entry_url || '', origin_allow: origins },
    });
    console.log('  ✓ 名称 / 入口 / 白名单已更新（立即生效）');
  } else {
    step(`上架 ${slug}`);
    const { data } = await api('POST', '/admin/v1/apps', {
      cookie,
      body: { slug, name, entry_url: entry || '', origin_allow: origins },
    });
    appId = data.app.id;
    secret = data.app_secret;
    console.log(`  ✓ 已上架 ${appId}`);
    console.log('  ✓ 密钥已生成（只返回这一次，已写入 .env）');
  }

  // 密钥拿不到就轮换：库里只有哈希，没有「再看一眼」这回事。
  // 已经 .env 里有的旧密钥默认不动，免得把对方正在跑的联调打断。
  if (!secret) {
    const { parseEnv } = await import('./env.mjs');
    const fs = await import('node:fs');
    const cur = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
    if (!rotate && cur.APP_SECRET && cur.APP_ID === appId) {
      secret = cur.APP_SECRET;
      console.log('  · 沿用 .env 里的现有密钥');
    } else {
      step('轮换密钥');
      const { data } = await api('POST', `/admin/v1/apps/${appId}/secret`, { cookie });
      secret = data.app_secret;
      console.log('  ✓ 新密钥已生成（旧密钥立即失效 —— 对方在跑的话要同步换）');
    }
  }

  // ── ③ 开启给组织 ────────────────────────────────────────────────
  // 注册不自动开启（市场三条铁律③）。不开这一步，authorize 一律 app_not_enabled。
  step(`开启给组织 ${enableOrg}`);
  await api('POST', `/admin/v1/apps/${appId}/enables`, {
    cookie,
    body: { org_id: enableOrg, status: 'active', note: 'connect.mjs 一键接入' },
  });
  console.log(`  ✓ ${enableOrg} 已开启`);

  // ── ④ 写 .env ───────────────────────────────────────────────────
  // 重跑时不要把 PUBLIC_URL 打回 127.0.0.1：老值比默认值可信。
  const fs = await import('node:fs');
  const { parseEnv } = await import('./env.mjs');
  const prev = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  const resolvedPort = port || prev.PORT || '8899';
  const resolvedPublic = publicUrl || prev.PUBLIC_URL || `http://127.0.0.1:${resolvedPort}`;

  writeEnv(envFile, {
    PLATFORM_BASE: platform,
    APP_ID: appId,
    APP_SECRET: secret,
    APP_ORIGIN: new URL(origins[0]).origin,
    PUBLIC_URL: resolvedPublic,
    PORT: resolvedPort,
  });
  // 里面是密钥，别让同机器上别的用户读到
  try { fs.chmodSync(envFile, 0o600); } catch { /* Windows 上无权设置，忽略 */ }

  console.log(`
✓ 接入信息已写入 ${envFile}

  APP_ID       ${appId}
  APP_SECRET   已写入（不进日志、不进前端、不进 git）
  白名单       ${origins.map((o) => new URL(o).origin).join(', ')}
  已开启组织   ${enableOrg}
  PUBLIC_URL   ${resolvedPublic}

下一步：
  1. node selfcheck.mjs --org ${org} --username ${username}${exchangeKey ? ' --exchange-key <k>' : ''}   验证整条链
  2. 部署到服务器：bash deploy/publish.sh --slug ${slug} --dir <应用目录> --port ${resolvedPort} --domain <域名>
     （或一条命令：bash deploy/onboard.sh --slug ${slug} ...）
`);
})().catch((err) => fail(err.message));
