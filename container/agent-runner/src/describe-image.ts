/**
 * 图片预处理：调用智谱原生 API（默认 glm-4v-flash）把图片描述成文字，
 * 注入到 user message 文本中，让不支持视觉的主模型也能理解图片内容。
 *
 * 仅当容器注入了 GLM_VISION_BASE_URL + GLM_VISION_API_KEY 时生效；否则静默
 * 跳过（返回空描述），由调用方继续发送原图，行为与未启用时完全一致。
 *
 * 刻意走智谱原生 /api/paas/v4/chat/completions（OpenAI 兼容格式）而非
 * open.bigmodel.cn/api/anthropic 兼容端点：后者在转换图片时会降质，导致
 * 视觉模型收到近乎噪点的数据并产生幻觉（详见视觉能力排查结论）。
 */
import { detectImageMimeTypeFromBase64 } from './image-detector.js';

const GLM_VISION_BASE_URL = process.env.GLM_VISION_BASE_URL || '';
const GLM_VISION_API_KEY = process.env.GLM_VISION_API_KEY || '';
const GLM_VISION_MODEL = process.env.GLM_VISION_MODEL || 'glm-4v-flash';
const GLM_VISION_TIMEOUT_MS = Number(process.env.GLM_VISION_TIMEOUT_MS) || 30_000;

const DESCRIBE_PROMPT =
  '请用中文详细、客观地描述这张图片的内容：包括主体对象、场景、可见文字（逐字写出）、颜色、布局，以及图表/数据信息（若有）。只描述你确实看到的内容，看不到的部分不要推测或编造。';

/** 是否已配置可用的智谱视觉凭据。 */
export function isGlmVisionAvailable(): boolean {
  return Boolean(GLM_VISION_BASE_URL && GLM_VISION_API_KEY);
}

interface DescribeOutcome {
  description: string;
  error: string;
}

interface GlmChatResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

/** 从 OpenAI 兼容响应中提取文本（content 可能是字符串或 parts 数组）。 */
function extractContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const text = (part as { text?: unknown }).text;
          return typeof text === 'string' ? text : '';
        }
        return '';
      })
      .join('');
  }
  return '';
}

async function describeSingleImage(base64Data: string): Promise<DescribeOutcome> {
  const endpoint = `${GLM_VISION_BASE_URL.replace(/\/+$/, '')}/chat/completions`;
  const mediaType = detectImageMimeTypeFromBase64(base64Data);
  const body = {
    model: GLM_VISION_MODEL,
    temperature: 0.2,
    max_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: DESCRIBE_PROMPT },
          {
            type: 'image_url',
            image_url: { url: `data:${mediaType};base64,${base64Data}` },
          },
        ],
      },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GLM_VISION_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${GLM_VISION_API_KEY}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return {
        description: '',
        error: `GLM vision HTTP ${res.status}: ${detail.slice(0, 200)}`,
      };
    }
    const json = (await res.json()) as GlmChatResponse;
    const text = extractContentText(json?.choices?.[0]?.message?.content);
    if (!text.trim()) {
      return { description: '', error: 'GLM vision returned empty content' };
    }
    return { description: text.trim(), error: '' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { description: '', error: `GLM vision error: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

export interface DescribeImagesResult {
  /** 与输入对齐的逐图描述；该图无描述时为空字符串 */
  descriptions: string[];
  /** 失败原因（仅供日志，不影响主流程） */
  errors: string[];
}

/**
 * 并行描述多张图片。任一张失败仅返回空描述，其余照常返回。
 * 未配置 GLM 视觉凭据或无图片时直接返回空数组（不发起任何请求）。
 */
export async function describeImages(
  images: Array<{ data: string; mimeType?: string }>,
): Promise<DescribeImagesResult> {
  if (!isGlmVisionAvailable() || images.length === 0) {
    return { descriptions: [], errors: [] };
  }
  const outcomes = await Promise.all(
    images.map((img) => describeSingleImage(img.data)),
  );
  return {
    descriptions: outcomes.map((o) => o.description),
    errors: outcomes.map((o) => o.error).filter((e) => e.length > 0),
  };
}
