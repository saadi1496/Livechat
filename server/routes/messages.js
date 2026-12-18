import { Router } from 'express';
import { q, tx } from '../db.js';
import { HttpError, authRequired, rateLimit, newId, assertActive } from '../auth.js';
import { ah, removeAttachmentBlob } from '../http.js';
import {
  requireConversationMember, memberIds, serializeMessage, touchConversation, getMembership,
} from '../helpers.js';
import { deliverMessage, emitToConversation } from '../realtime.js';

export const router = Router();
const auth = authRequired;

const isB64 = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && /^[A-Za-z0-9+/=_-]+$/.test(v);

function parseEnvelopes(v) {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > 500) throw new HttpError(400, 'BAD_ENVELOPES', 'Invalid key envelopes.');
  for (const e of v) {
    if (!e || typeof e.userId !== 'string' || !isB64(e.key, 20, 512)) throw new HttpError(400, 'BAD_ENVELOPES', 'Invalid key envelopes.');
  }
  return JSON.stringify(v);
}

/* GET /api/conversations/:id/messages?before=&limit= */
router.get('/conversations/:id/messages', auth, ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 40));
  const before = Number(req.query.before) || 0;
  const floor = membership.hidden_before_seq;
  const rows = before > 0
    ? q.all('SELECT * FROM messages WHERE conversation_id = ? AND seq > ? AND seq < ? ORDER BY seq DESC LIMIT ?', conv.id, floor, before, limit)
    : q.all('SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?', conv.id, floor, limit);
  rows.reverse();
  const now = Date.now();
  const incoming = rows.filter((r) => r.sender_id !== req.user.id).map((r) => r.id);
  if (incoming.length) {
    let changed = 0;
    for (const id of incoming) {
      const r = q.run('UPDATE message_receipts SET delivered_at = ? WHERE message_id = ? AND user_id = ? AND delivered_at IS NULL', now, id, req.user.id);
      changed += r.changes || 0;
    }
    if (changed > 0) {
      const top = rows[rows.length - 1];
      emitToConversation(conv.id, 'receipt', { conversationId: conv.id, userId: req.user.id, upToSeq: top.seq, kind: 'delivered', at: now }, req.user.id);
    }
  }
  const first = rows[0];
  const hasMore = rows.length === limit && !!first && !!q.get('SELECT 1 AS x FROM messages WHERE conversation_id = ? AND seq > ? AND seq < ? LIMIT 1', conv.id, floor, first.seq);
  res.json({ messages: rows.map((r) => serializeMessage(r, req.user.id)), hasMore });
}));

/* POST /api/conversations/:id/messages */
router.post('/conversations/:id/messages', auth, rateLimit('sendmsg', 150, 60_000), ah(async (req, res) => {
  const { conv } = requireConversationMember(req.params.id, req.user.id);
  assertActive(req.user);
  const b = req.body || {};
  const kind = b.kind === 'media' ? 'media' : (b.kind === 'text' || b.kind === undefined ? 'text' : null);
  if (!kind) throw new HttpError(400, 'BAD_KIND', 'Unsupported message type.');
  if (!isB64(b.cipher, 8, 200_000)) throw new HttpError(400, 'BAD_CIPHER', 'Message content is invalid.');
  if (!isB64(b.nonce, 8, 64)) throw new HttpError(400, 'BAD_NONCE', 'Message nonce is invalid.');
  const envelopes = parseEnvelopes(b.envelopes);
  if (conv.type === 'direct') {
    const others = memberIds(conv.id).filter((id) => id !== req.user.id);
    for (const o of others) {
      if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', req.user.id, o, o, req.user.id)) {
        throw new HttpError(403, 'BLOCKED', 'You cannot message this user.');
      }
    }
  }
  const attachmentIds = Array.isArray(b.attachmentIds) ? [...new Set(b.attachmentIds.map(String))].slice(0, 10) : [];
  for (const aid of attachmentIds) {
    const att = q.get('SELECT * FROM attachments WHERE id = ?', aid);
    if (!att || att.owner_id !== req.user.id || att.conversation_id !== conv.id) throw new HttpError(400, 'BAD_ATTACHMENT', 'Attachment not found in this chat.');
  }
  let replyTo = null;
  if (b.replyTo) {
    const rm = q.get('SELECT id, conversation_id FROM messages WHERE id = ?', String(b.replyTo));
    if (!rm || rm.conversation_id !== conv.id) throw new HttpError(400, 'BAD_REPLY', 'Reply target not found.');
    replyTo = rm.id;
  }
  const forwardedFrom = b.forwardedFrom ? String(b.forwardedFrom).trim().slice(0, 60) : null;
  const id = newId();
  const now = Date.now();
  const others = memberIds(conv.id).filter((u) => u !== req.user.id);
  tx(() => {
    q.run(
      `INSERT INTO messages (id, conversation_id, sender_id, kind, cipher, nonce, envelopes, attachment_ids, reply_to, forwarded_from, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id, conv.id, req.user.id, kind, b.cipher, b.nonce, envelopes, attachmentIds.length ? JSON.stringify(attachmentIds) : null, replyTo, forwardedFrom, now,
    );
    for (const u of others) q.run('INSERT OR IGNORE INTO message_receipts (message_id, user_id) VALUES (?,?)', id, u);
    for (const aid of attachmentIds) q.run('UPDATE attachments SET conversation_id = ? WHERE id = ?', conv.id, aid);
    q.run('UPDATE members SET hidden = 0 WHERE conversation_id = ? AND hidden = 1', conv.id);
    touchConversation(conv.id);
  });
  const row = q.get('SELECT * FROM messages WHERE id = ?', id);
  const msg = serializeMessage(row, req.user.id);
  deliverMessage(conv.id, msg);
  res.status(201).json({ message: msg });
}));

/* PATCH /api/messages/:id — edit */
router.patch('/messages/:id', auth, rateLimit('editmsg', 120, 60_000), ah(async (req, res) => {
  const row = q.get('SELECT * FROM messages WHERE id = ?', req.params.id);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Message not found.');
  requireConversationMember(row.conversation_id, req.user.id);
  if (row.sender_id !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'You can only edit your own messages.');
  if (row.deleted_at) throw new HttpError(400, 'DELETED', 'This message was deleted.');
  if (row.kind === 'system') throw new HttpError(400, 'FORBIDDEN', 'System messages cannot be edited.');
  assertActive(req.user);
  const b = req.body || {};
  if (!isB64(b.cipher, 8, 200_000)) throw new HttpError(400, 'BAD_CIPHER', 'Message content is invalid.');
  if (!isB64(b.nonce, 8, 64)) throw new HttpError(400, 'BAD_NONCE', 'Message nonce is invalid.');
  const envelopes = parseEnvelopes(b.envelopes);
  q.run('UPDATE messages SET cipher = ?, nonce = ?, envelopes = COALESCE(?, envelopes), edited_at = ? WHERE id = ?', b.cipher, b.nonce, envelopes, Date.now(), row.id);
  const fresh = q.get('SELECT * FROM messages WHERE id = ?', row.id);
  const msg = serializeMessage(fresh, req.user.id);
  emitToConversation(fresh.conversation_id, 'message:updated', { message: msg });
  res.json({ message: msg });
}));

/* DELETE /api/messages/:id — delete for everyone */
router.delete('/messages/:id', auth, ah(async (req, res) => {
  const row = q.get('SELECT * FROM messages WHERE id = ?', req.params.id);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Message not found.');
  requireConversationMember(row.conversation_id, req.user.id);
  if (row.sender_id !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'You can only delete your own messages.');
  assertActive(req.user);
  if (!row.deleted_at) {
    let attIds = [];
    try { attIds = row.attachment_ids ? JSON.parse(row.attachment_ids) : []; } catch { attIds = []; }
    tx(() => {
      q.run('UPDATE messages SET cipher = NULL, nonce = NULL, envelopes = NULL, attachment_ids = NULL, deleted_at = ? WHERE id = ?', Date.now(), row.id);
      q.run('DELETE FROM message_reactions WHERE message_id = ?', row.id);
      q.run('DELETE FROM message_receipts WHERE message_id = ?', row.id);
    });
    for (const aid of attIds) {
      const att = q.get('SELECT * FROM attachments WHERE id = ?', aid);
      if (att) { removeAttachmentBlob(att); q.run('DELETE FROM attachments WHERE id = ?', aid); }
    }
  }
  const fresh = q.get('SELECT * FROM messages WHERE id = ?', row.id);
  const msg = serializeMessage(fresh, req.user.id);
  emitToConversation(fresh.conversation_id, 'message:updated', { message: msg });
  res.json({ message: msg });
}));

/* POST /api/messages/:id/reactions — toggle a reaction */
router.post('/messages/:id/reactions', auth, rateLimit('react', 120, 60_000), ah(async (req, res) => {
  const row = q.get('SELECT * FROM messages WHERE id = ?', req.params.id);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Message not found.');
  requireConversationMember(row.conversation_id, req.user.id);
  assertActive(req.user);
  if (row.deleted_at) throw new HttpError(400, 'DELETED', 'This message was deleted.');
  const emoji = String(req.body?.emoji || '');
  if (!emoji || emoji.length > 16 || /\s/.test(emoji)) throw new HttpError(400, 'BAD_EMOJI', 'Invalid reaction.');
  const existing = q.get('SELECT 1 AS x FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', row.id, req.user.id, emoji);
  if (existing) q.run('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', row.id, req.user.id, emoji);
  else {
    const mine = q.get('SELECT COUNT(*) AS c FROM message_reactions WHERE message_id = ? AND user_id = ?', row.id, req.user.id).c;
    if (mine >= 10) throw new HttpError(400, 'TOO_MANY', 'Too many reactions on one message.');
    q.run('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)', row.id, req.user.id, emoji, Date.now());
  }
  const reactions = q.all('SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at ASC', row.id).map((r) => ({ userId: r.user_id, emoji: r.emoji }));
  emitToConversation(row.conversation_id, 'message:reaction', { messageId: row.id, conversationId: row.conversation_id, reactions });
  res.json({ reactions });
}));

export default router;
