/**
 * Rooms read API (docs/113 batch 2).
 * GET /api/rooms/:jid — list rooms (spawn records) attached to a conversation.
 *
 * Deliberately read-only for now. Close/retry/delete arrive in batch 5 and
 * reuse the existing agents routes; rooms never own a separate write path
 * into core tables.
 */
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import { canAccessGroup } from '../group-acl.js';
import { getRegisteredGroup } from '../db.js';
import { listRooms } from '../room-runtime.js';

const roomRoutes = new Hono<{ Variables: Variables }>();

roomRoutes.get('/:jid', authMiddleware, async (c) => {
  const jid = decodeURIComponent(c.req.param('jid'));
  const user = c.get('user');
  const group = getRegisteredGroup(jid);
  if (!group) return c.json({ error: 'Group not found' }, 404);
  if (!canAccessGroup(user, { ...group, jid })) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  return c.json({ rooms: listRooms(jid) });
});

export default roomRoutes;
