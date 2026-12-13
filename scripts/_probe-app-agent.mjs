/**
 * 临时探针：看应用专属智能体解析在哪一步断了（跑在测试服 /opt/sanshi-base-test 下）。
 *   cd /opt/sanshi-base-test && node scripts/_probe-app-agent.mjs
 */
import { loadLocalSecrets } from '../base-server/secrets.mjs';
loadLocalSecrets();

const ENGINE = new URL(process.env.ENGINE_URL);
const SECRET = String(process.env.BRIDGE_SECRET || '');

const login = await fetch(new URL('/api/auth/bridge-login', ENGINE), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ bridge_secret: SECRET, username: 'b_sszz_u_cbee5bbf', display_name: 'dev_buyer', role: 'member' }),
});
const setCookies = login.headers.getSetCookie?.() || [];
const cookie = setCookies.map((s) => s.split(';')[0]).find((s) => s.includes('='));
console.log('bridge:', login.status, cookie ? cookie.split('=')[0] : 'NO_COOKIE');

const eng = async (p, init = {}) => {
  const r = await fetch(new URL(p, ENGINE), {
    ...init,
    headers: { 'content-type': 'application/json', cookie, ...(init.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, data };
};

const bg = await eng('/api/bot-groups');
console.log('/api/bot-groups:', bg.status, JSON.stringify(bg.data).slice(0, 160));

const prof = await eng('/api/agent-profiles');
const list = prof.data?.profiles || [];
console.log('/api/agent-profiles:', prof.status, 'count=', list.length);
console.log('has staff-linkedin:', list.filter((p) => String(p.id).endsWith('::staff-linkedin')).map((p) => p.id + ' / ' + p.name));

const groups = await eng('/api/groups');
const g = groups.data?.groups || {};
console.log('/api/groups:', groups.status, Object.keys(g).length);
for (const [jid, v] of Object.entries(g)) {
  if (String(v.agent_profile_id || '').includes('staff-linkedin')) console.log('  HIT', jid, v.name, v.agent_profile_id);
}
