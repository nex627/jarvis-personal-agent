// 邮件打开追踪（公开无鉴权路由）：邮件 HTML 末尾注入
// <img src="{mail.public_base_url}/api/track/open/{mail_messages.id}">，
// 客户端加载图片即回源本路由。按 mail_messages.id 关联，写
// mail_delivery_events('opened')（每封邮件只记首次打开，避免刷量），
// 关联客户的首次打开追加一条客户统一时间线事件。
// 未知 id / 出错时同样返回像素，不给探测方任何差异信号。

import { Hono } from 'hono';

import { getDb } from '../db.js';
import { nowIso, randomUUID, writeTimeline } from '../services/business/shared.js';

const track = new Hono();

// 1x1 透明 GIF
const PIXEL_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

track.get('/open/:messageId', (c) => {
  const messageId = c.req.param('messageId');
  try {
    const db = getDb();
    const msg = db
      .prepare(
        'SELECT id, customer_id, owner_user_id, campaign_id, subject FROM mail_messages WHERE id = ?',
      )
      .get(messageId) as
      | {
          id: string;
          customer_id: string | null;
          owner_user_id: string;
          campaign_id: string | null;
          subject: string | null;
        }
      | undefined;
    if (msg) {
      const opened = db
        .prepare(
          "SELECT COUNT(*) AS n FROM mail_delivery_events WHERE message_id = ? AND event_type = 'opened'",
        )
        .get(msg.id) as { n: number };
      if (opened.n === 0) {
        db.prepare(
          'INSERT INTO mail_delivery_events (id, message_id, campaign_id, event_type, detail, occurred_at) VALUES (?,?,?,?,?,?)',
        ).run(randomUUID(), msg.id, msg.campaign_id, 'opened', '', nowIso());
        if (msg.customer_id) {
          writeTimeline({
            customerId: msg.customer_id,
            ownerUserId: msg.owner_user_id,
            eventType: 'email',
            summary: `客户打开邮件：${msg.subject || '（无主题）'}`,
            refModule: 'mail',
            refId: msg.id,
            operatorKind: 'automation',
            createdBy: msg.owner_user_id,
          });
        }
      }
    }
  } catch {
    // 追踪失败不影响像素返回
  }
  return new Response(new Uint8Array(PIXEL_GIF), {
    status: 200,
    headers: {
      'content-type': 'image/gif',
      'cache-control': 'no-store, max-age=0',
    },
  });
});

export default track;
