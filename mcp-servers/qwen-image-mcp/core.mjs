/**
 * qwen-image 生图核心模块 — MCP 服务与批量脚本的共享实现。
 * 从 index.mjs 抽出：凭据、限流、模板、DashScope 调用、资产库落盘、
 * pending「待领取」标记。CLI 入口在 bin/batch.mjs，MCP 入口在 index.mjs。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ─── 配置 ────────────────────────────────────────────────
export const CREDS_PATH = process.env.QWEN_IMAGE_CREDS_PATH ||
  '/root/happyclaw/data/config/qwen-image/credentials.json';
export const ASSETS_ROOT = process.env.QWEN_IMAGE_ASSETS_ROOT ||
  '/root/happyclaw/data/groups/main/assets/qwen-image';
export const MODEL = 'qwen-image-3.0-pro';
export const TOTAL_TIMEOUT_MS = 120_000;
export const POLL_INTERVAL_MS = 2_000;
export const RATE_LIMIT_PER_MIN = Number(process.env.QWEN_IMAGE_RATE_LIMIT || 6);

// ─── 凭据（进程内缓存，永不打印）─────────────────────────
let credsCache = null;
let credsReadAt = 0;
export function readCreds() {
  if (credsCache && Date.now() - credsReadAt < 60_000) return credsCache;
  try {
    const raw = JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
    credsCache = {
      baseUrl: String(raw.baseUrl || '').replace(/\/+$/, ''),
      apiKey: String(raw.apiKey || ''),
      async: raw.async === true,
    };
  } catch {
    credsCache = { baseUrl: '', apiKey: '', async: false };
  }
  credsReadAt = Date.now();
  return credsCache;
}
export const isConfigured = () => Boolean(readCreds().apiKey);
export const isDemoMode = () => process.env.QWEN_IMAGE_DEMO === '1' || !isConfigured();

// ─── 限流（滑动窗口）────────────────────────────────────
const callTimestamps = [];
export function rateLimited() {
  const now = Date.now();
  while (callTimestamps.length && now - callTimestamps[0] >= 60_000) callTimestamps.shift();
  return callTimestamps.length >= RATE_LIMIT_PER_MIN;
}
export function recordCall() { callTimestamps.push(Date.now()); }

// ─── Prompt 模板 ────────────────────────────────────────
export const TEMPLATE_REAL_SECRETARY = [
  '高级职场秘书写实人像摄影：一位中国企业秘书/全局总调度智能体形象。',
  '主体：{AGENT_NAME}，正面胸像构图，人物占比大、五官清晰，目光沉稳直视镜头，得体从容的浅笑。',
  '着装：米白或藏蓝高级商务套裙/西装，剪裁考究，可搭配简约珍珠耳饰或细胸针，气质干练、可信赖、有总调度中枢的分量感。',
  '场景：暖色米白欧式工业风高管办公室，虚化背景，柔和自然窗光。',
  '画质：85mm 镜头，f/2.8 浅景深，真实皮肤与面料质感，企业高管助理标准照质感，无科幻发光元素，无文字。',
].join(' ');

/**
 * 部门差异化真人肖像描述（着装/表情/气质）。
 * 所有数字员工统一真人商务照片风格，仅按岗位微调职业气质。
 */
const DEPT_PORTRAIT_STYLE = {
  高管协同组: '深色高级商务西装配领带或丝巾，气质沉稳大气，自信微笑',
  财务部: '整洁职业装（挺括衬衫配西裤或及膝裙），可佩戴细框眼镜，神情严谨可靠、温和专注',
  市场部: '有时尚感的商务装（西装外套搭配亮色内搭），笑容亲和有活力，气质开朗',
  '销售&客户部': '合体商务西装，微笑热情自信，姿态开放大方，有亲和力',
  项目实施部: '商务休闲装（素色polo或衬衫，可加工装马甲），气质干练务实',
  技术研发部: '智能休闲穿搭（素色衬衫或卫衣配工牌挂绳），气质理性专注，温和微笑',
  供应链生产部: '浅蓝工程衬衫或整洁工装配安全帽挂扣，气质踏实可靠，微笑随和',
  售后运维部: '整洁polo衫或轻便工装，表情耐心周到，亲切诚恳',
  文档智库组: '知性职业装（针织衫配衬衫领），文静专注，气质严谨细致',
  综合行政组: '清爽利落的职业装，笑容明快热心，气质细致周到',
};

/** 统一真人商务照片模板：全部数字员工（秘书之外）的默认生成策略。 */
export const TEMPLATE_BUSINESS_PORTRAIT = [
  '专业写实企业员工商务照片：{AGENT_NAME}（{DEPT}）。',
  '构图：正面胸像/半身照，人物占比大、五官清晰，目光自然看向镜头。',
  '着装与气质：{DEPT_STYLE}。',
  '场景：干净浅色办公背景或浅景深办公室，柔和自然光，企业员工标准照质感。',
  '画质：85mm 镜头，f/2.8 浅景深，真实皮肤与面料质感。',
  '禁止：卡通/插画风格、科幻发光元素、画面文字。',
].join(' ');

/**
 * @deprecated 2026-08-28 起头像策略统一为真人商务照片风格，
 * 保留导出仅为旧资产与显式指定 cartoon 模板的调用方兼容。
 */
export const TEMPLATE_CARTOON_STAFF = [
  '统一风格商务卡通数字员工插画：{AGENT_NAME}（{DEPT}）。',
  '风格：现代扁平商务插画，米白暖调背景，藏蓝与青铜 #a1743a 点缀色，',
  '圆润几何造型，亲和专业，与既有数字员工体系视觉统一。',
  '构图：正面半身像，居中，表情友善，着装符合部门职能（{DEPT}）。',
  '禁止：科幻发光、赛博朋克、写实照片风、画面文字。',
].join(' ');

export function buildPrompt(templateKind, agentName, dept, styleLock) {
  let template;
  if (templateKind === 'real_secretary') template = TEMPLATE_REAL_SECRETARY;
  else if (templateKind === 'cartoon_staff') template = TEMPLATE_CARTOON_STAFF;
  else template = TEMPLATE_BUSINESS_PORTRAIT;
  let prompt = template
    .replace('{AGENT_NAME}', agentName)
    .replace(/\{DEPT\}/g, dept || '综合部门')
    .replace('{DEPT_STYLE}', DEPT_PORTRAIT_STYLE[dept || ''] || '得体商务职业装，职业微笑，气质专业可靠');
  if (styleLock) prompt += ' 画风必须与参考图严格一致（构图、配色、光影风格完全对齐）。';
  return prompt;
}

export function pickTemplate(agentName, dept) {
  // 全员统一真人商务照片风格：秘书用更正式高级的总调度模板，其余按部门差异化真人肖像
  return /秘书|总调度|dispatcher|secretary/i.test((dept || '') + (agentName || '')) ? 'real_secretary' : 'business_portrait';
}

// ─── 资产库 ─────────────────────────────────────────────
export function assetDirOf(day) { return path.join(ASSETS_ROOT, day); }

export function appendLedger(record) {
  fs.mkdirSync(ASSETS_ROOT, { recursive: true });
  fs.appendFileSync(path.join(ASSETS_ROOT, 'assets.jsonl'), JSON.stringify(record) + '\n');
}

export function loadAsset(assetId) {
  const ledger = path.join(ASSETS_ROOT, 'assets.jsonl');
  if (!fs.existsSync(ledger)) return null;
  const lines = fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const rec = JSON.parse(lines[i]);
      if (rec.asset_id === assetId) return rec;
    } catch { /* skip malformed */ }
  }
  return null;
}

/** 下载外部图片 → 落本地资产库。绝不把外部 URL 透出到返回值。 */
export async function persistImage(remoteUrl, meta) {
  const res = await fetch(remoteUrl);
  if (!res.ok) throw Object.assign(new Error(`asset download HTTP ${res.status}`), { code: 'DOWNLOAD_FAILED' });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw Object.assign(new Error('asset too small / not an image'), { code: 'DOWNLOAD_INVALID' });
  const day = new Date().toISOString().slice(0, 10);
  const assetId = `qimg_${day}_${crypto.randomBytes(6).toString('hex')}`;
  const fileName = `${assetId}.png`;
  fs.mkdirSync(assetDirOf(day), { recursive: true });
  fs.writeFileSync(path.join(assetDirOf(day), fileName), buf);
  const record = {
    asset_id: assetId,
    // 相对 groups/{folder} 工作区根的路径：前端下载 API / 聊天 Markdown 直接可用
    file_path: `assets/qwen-image/${day}/${fileName}`,
    bytes: buf.length,
    mime_type: 'image/png',
    model: MODEL,
    created_at: new Date().toISOString(),
    ...meta,
  };
  appendLedger(record);
  return record;
}

export function resolveStyleRef(styleRefAssetId) {
  if (!styleRefAssetId) return null;
  const rec = loadAsset(styleRefAssetId);
  if (!rec) throw Object.assign(new Error(`style_ref_asset_id not found: ${styleRefAssetId}`), { code: 'STYLE_REF_NOT_FOUND' });
  const abs = path.join(ASSETS_ROOT, rec.file_path.replace(/^assets\/qwen-image\//, ''));
  if (!fs.existsSync(abs)) throw Object.assign(new Error(`style_ref file missing: ${styleRefAssetId}`), { code: 'STYLE_REF_MISSING' });
  return { abs, rec };
}

// ─── pending「待领取」标记（前端超时兜底数据源）───────────
const PENDING_PATH = () => path.join(ASSETS_ROOT, 'pending.json');

export function readPending() {
  try { return JSON.parse(fs.readFileSync(PENDING_PATH(), 'utf8')); } catch { return { items: [] }; }
}

export function writePending(data) {
  const tmp = PENDING_PATH() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, PENDING_PATH());
}

/** 生成成功后追加 pending 条目（前端领取后调用 consume 移除）。 */
export function pushPending(entry) {
  const data = readPending();
  data.items = (data.items || []).filter((x) => x.asset_id !== entry.asset_id);
  data.items.push(entry);
  // 只保留最近 100 条，避免无限增长
  if (data.items.length > 100) data.items = data.items.slice(-100);
  writePending(data);
}

/** 前端领取后移除 pending 条目。 */
export function consumePending(assetId) {
  const data = readPending();
  const before = (data.items || []).length;
  data.items = (data.items || []).filter((x) => x.asset_id !== assetId);
  writePending(data);
  return (data.items || []).length < before;
}

// ─── DashScope 调用 ──────────────────────────────────────
export function classifyError(status, bodyText) {
  const t = String(bodyText || '');
  if (status === 429) return { code: 'RATE_LIMITED', retryable: true };
  if (status === 401 || status === 403) {
    if (/data_inspection|risk|content_filter|敏感/i.test(t)) return { code: 'RISK_CONTROL', retryable: false };
    return { code: 'AUTH_FAILED', retryable: false };
  }
  if (/data_inspection|risk control|content filter/i.test(t)) return { code: 'RISK_CONTROL', retryable: false };
  if (status >= 500) return { code: 'UPSTREAM_ERROR', retryable: true };
  return { code: 'API_ERROR', retryable: status === 400 ? false : true };
}

export async function callGenerateOnce({ prompt, refImageUrl, signal }) {
  const { baseUrl, apiKey, async: useAsync } = readCreds();
  if (useAsync) {
    const submit = await fetch(`${baseUrl}/api/v1/services/aigc/text2image/image-synthesis`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'x-dashscope-async': 'enable' },
      body: JSON.stringify({
        model: MODEL,
        input: { prompt },
        parameters: { n: 1, size: '768*768', ...(refImageUrl ? { ref_image: refImageUrl } : {}) },
      }),
      signal,
    });
    const submitText = await submit.text();
    if (!submit.ok) return { error: { httpStatus: submit.status, body: submitText, ...classifyError(submit.status, submitText) } };
    const taskId = JSON.parse(submitText)?.output?.task_id;
    if (!taskId) return { error: { code: 'API_ERROR', message: 'no task_id in submit response', body: submitText.slice(0, 300) } };
    const deadline = Date.now() + TOTAL_TIMEOUT_MS - 5_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const poll = await fetch(`${baseUrl}/api/v1/tasks/${taskId}`, { headers: { authorization: `Bearer ${apiKey}` }, signal });
      const pollText = await poll.text();
      if (!poll.ok) return { error: { httpStatus: poll.status, body: pollText, ...classifyError(poll.status, pollText) } };
      const out = JSON.parse(pollText)?.output || {};
      if (out.task_status === 'SUCCEEDED') {
        const url = out.results?.[0]?.url;
        return url ? { imageUrl: url } : { error: { code: 'API_ERROR', message: 'succeeded but no image url' } };
      }
      if (out.task_status === 'FAILED' || out.task_status === 'CANCELED') {
        return { error: { code: 'RISK_CONTROL', retryable: false, message: out.message || 'task failed' } };
      }
    }
    return { error: { code: 'TIMEOUT', retryable: true, message: `task not finished in ${TOTAL_TIMEOUT_MS / 1000}s` } };
  }

  const body = {
    model: MODEL,
    input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
    parameters: { size: '768*768', n: 1 },
  };
  const res = await fetch(`${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) return { error: { httpStatus: res.status, body: text.slice(0, 400), ...classifyError(res.status, text) } };
  const url = JSON.parse(text)?.output?.choices?.[0]?.message?.content?.find((c) => c.image)?.image;
  return url ? { imageUrl: url } : { error: { code: 'API_ERROR', message: 'no image in response', body: text.slice(0, 300) } };
}

/**
 * 单次生成（含重试与 pending 标记）。返回 { ok, asset?, error? }。
 * demo 模式返回占位资产（不写 pending——没有真实文件可领取）。
 */
export async function generateOne({ agentName, dept, styleRefAssetId, variant }, log = () => {}) {
  // LLM 常把 null 传成字符串 "null"，统一容错
  const styleRef = styleRefAssetId == null || styleRefAssetId === '' || styleRefAssetId === 'null' || styleRefAssetId === 'None'
    ? null : String(styleRefAssetId);

  if (isDemoMode()) {
    const assetId = `qimg_demo_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return { ok: true, demo: true, asset: { asset_id: assetId, demo: true, agent_name: agentName, dept, variant } };
  }

  if (rateLimited()) return { ok: false, error: { code: 'RATE_LIMITED_LOCAL', message: `本地限流：每分钟最多 ${RATE_LIMIT_PER_MIN} 次` } };
  recordCall();

  const templateKind = pickTemplate(agentName, dept);
  let styleRec = null;
  if (styleRef) {
    try { styleRec = resolveStyleRef(styleRef).rec; } catch (err) { return { ok: false, error: { code: err.code, message: err.message } }; }
  }
  const prompt = buildPrompt(templateKind, agentName, dept, Boolean(styleRef)) +
    (variant > 1 ? `（变体 ${variant}：在保持风格一致的前提下调整构图与姿态）` : '');

  const MAX_RETRY = 1;
  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOTAL_TIMEOUT_MS);
    try {
      const result = await callGenerateOnce({ prompt, refImageUrl: null, signal: controller.signal });
      if (result.imageUrl) {
        const rec = await persistImage(result.imageUrl, {
          task_id: `gen_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          agent_name: agentName,
          dept,
          prompt: prompt.slice(0, 1000),
          template: templateKind,
          style_ref_asset_id: styleRef,
          style_locked: Boolean(styleRef),
          variant: variant || 1,
        });
        // 待领取标记：前端轮询超时后主动查 pending.json 兜底
        pushPending({
          asset_id: rec.asset_id,
          file_path: rec.file_path,
          agent_name: agentName,
          dept,
          template: templateKind,
          style_locked: Boolean(styleRef),
          created_at: rec.created_at,
        });
        return { ok: true, asset: rec };
      }
      lastErr = result.error || { code: 'API_ERROR', message: 'unknown' };
      if (lastErr.retryable === false || attempt >= MAX_RETRY) break;
      log(`retry after error ${lastErr.code}`);
    } catch (err) {
      lastErr = err.name === 'AbortError'
        ? { code: 'TIMEOUT', retryable: true, message: `generation exceeded ${TOTAL_TIMEOUT_MS / 1000}s` }
        : { code: 'NETWORK_ERROR', retryable: true, message: String(err.message || err) };
      if (attempt >= MAX_RETRY) break;
    } finally { clearTimeout(timer); }
  }
  return { ok: false, error: lastErr };
}
