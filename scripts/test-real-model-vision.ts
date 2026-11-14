/**
 * 真实模型「看图」连通性测试：验证 sdkQuery 的多模态注入通道真的把图送到了模型面前。
 *
 * 为什么要单独有这个脚本：sdkQuery 的 prompt 平时是纯字符串，带图要切到
 * AsyncIterable<SDKUserMessage> 的流式输入模式。这条路径一旦写错，单元测试里
 * 拿 mock 是看不出来的——SDK 会静默地把图丢掉、照样返回一段像模像样的文字，
 * 用户看到的就是「专家对图毫无反应」。所以这里用一张**自己画的**图去问颜色，
 * 答案错了就说明图没进去。
 *
 * 图由本脚本用 zlib 现场编码成 PNG（不引任何依赖，也不读用户文件）：
 * 左半红、右半蓝——模型答反了或答不出，都说明通道没通。
 *
 * 用法：npx tsx scripts/test-real-model-vision.ts
 */
import '../src/load-env.js';
import zlib from 'node:zlib';

import { getClaudeProviderConfig } from '../src/runtime-config.js';
import { sdkQuery } from '../src/sdk-query.js';

const WIDTH = 64;
const HEIGHT = 32;
const LEFT = [220, 30, 30] as const; // 红
const RIGHT = [30, 60, 220] as const; // 蓝

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = -1;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** 极简 PNG 编码器（8bit RGB、无滤波）。 */
function makeTwoTonePng(): Buffer {
  const stride = WIDTH * 3 + 1;
  const raw = Buffer.alloc(stride * HEIGHT);
  for (let y = 0; y < HEIGHT; y += 1) {
    raw[y * stride] = 0; // filter: none
    for (let x = 0; x < WIDTH; x += 1) {
      const [r, g, b] = x < WIDTH / 2 ? LEFT : RIGHT;
      const o = y * stride + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main(): Promise<void> {
  const config = getClaudeProviderConfig();
  const png = makeTwoTonePng();
  const startedAt = Date.now();

  const response = await sdkQuery(
    '这张图被竖着切成两半，左边一半和右边一半各是一个纯色。请只回复「左X右Y」的格式，X/Y 是颜色名，不要任何其它文字。',
    {
      timeout: 90_000,
      images: [{ data: png.toString('base64'), mimeType: 'image/png' }],
    },
  );

  const text = response ?? '';
  // 只看颜色名，不要求模型逐字复述格式——它写成「左红右蓝。」也算通过。
  const sawLeft = /左[^，。；\s]{0,4}?红|红[^，。；\s]{0,4}?左/.test(text);
  const sawRight = /右[^，。；\s]{0,4}?蓝|蓝[^，。；\s]{0,4}?右/.test(text);
  const looksLikeRefusalOrBlank =
    text.length === 0 || /无法(查看|看到|读取)图片|不能(查看|看到|读取)图片/.test(text);

  const ok = sawLeft && sawRight && !looksLikeRefusalOrBlank;

  // 不打印 provider 凭据、endpoint、模型名；响应正文只回长度与前若干字符，
  // 够诊断「图到底进没进去」即可。
  process.stdout.write(
    `${JSON.stringify(
      {
        providerConfigured: Boolean(
          config.anthropicApiKey ||
            config.anthropicAuthToken ||
            config.claudeCodeOauthToken ||
            config.claudeOAuthCredentials,
        ),
        imageBytes: png.length,
        completed: text.length > 0,
        sawLeftRed: sawLeft,
        sawRightBlue: sawRight,
        ok,
        responseLength: text.length,
        responseSample: text.slice(0, 40),
        elapsedMs: Date.now() - startedAt,
      },
      null,
      2,
    )}\n`,
  );

  if (!ok) process.exitCode = 1;
}

void main().catch(() => {
  process.stderr.write('real-model vision smoke failed\n');
  process.exitCode = 1;
});
