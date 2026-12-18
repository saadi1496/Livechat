import { Router } from 'express';
import { q } from '../db.js';
import { HttpError, authRequired, rateLimit, publicUser, newId, parseJson, DEFAULT_PRIVACY } from '../auth.js';
import { ah } from '../http.js';
import { isOnline } from '../realtime.js';

export const router = Router();
router.use(authRequired);

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

/* GET /api/users/search?q= */
router.get('/search', rateLimit('search', 120, 60_000), ah(async (req, res) => {
  const raw = String(req.query.q || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40);
  if (!raw) return res.json({ users: [] });
  const like = '%' + escapeLike(raw) + '%';
  const prefix = escapeLike(raw) + '%';
  const rows = q.all(
    `SELECT * FROM users WHERE id != ? AND status != 'suspended' AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
     ORDER BY (username LIKE ? ESCAPE '\\') DESC, username ASC LIMIT 20`,
    req.user.id, like, like, prefix,
  );
  const users = rows.map((u) => {
    const blockedByMe = !!q.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', req.user.id, u.id);
    const blocksMe = !!q.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', u.id, req.user.id);
    return { ...publicUser(u, req.user.id, { online: isOnline(u.id) }), blockedByMe, blocksMe };
  });
  res.json({ users });
}));

/* GET /api/users/:id */
router.get('/:id', ah(async (req, res) => {
  const u = q.get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  const blockedByMe = !!q.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', req.user.id, u.id);
  const blocksMe = !!q.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', u.id, req.user.id);
  const isContact = !!q.get(
    `SELECT 1 AS x FROM members m1 JOIN members m2 ON m1.conversation_id = m2.conversation_id WHERE m1.user_id = ? AND m2.user_id = ? LIMIT 1`,
    req.user.id, u.id,
  );
  res.json({ user: { ...publicUser(u, req.user.id, { online: isOnline(u.id) }), blockedByMe, blocksMe, isContact } });
}));

/* ---------- blocks ---------- */
router.get('/blocks/list', ah(async (req, res) => {
  const rows = q.all('SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC', req.user.id);
  res.json({ users: rows.map((u) => publicUser(u, req.user.id)) });
}));

router.post('/blocks', ah(async (req, res) => {
  const target = String(req.body?.userId || '');
  if (!target || target === req.user.id) throw new HttpError(400, 'BAD_REQUEST', 'Choose a user to block.');
  if (!q.get('SELECT 1 AS x FROM users WHERE id = ?', target)) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  q.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)', req.user.id, target, Date.now());
  res.json({ ok: true });
}));

router.delete('/blocks/:userId', ah(async (req, res) => {
  q.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', req.user.id, req.params.userId);
  res.json({ ok: true });
}));

/* ---------- reports ---------- */
export const REPORT_REASONS = ['spam', 'abuse', 'harassment', 'impersonation', 'scam', 'other'];
router.post('/reports', rateLimit('report', 10, 3600_000), ah(async (req, res) => {
  const b = req.body || {};
  const target = String(b.targetUserId || '');
  if (!target || target === req.user.id) throw new HttpError(400, 'BAD_REQUEST', 'Choose a user to report.');
  if (!q.get('SELECT 1 AS x FROM users WHERE id = ?', target)) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  if (!REPORT_REASONS.includes(b.reason)) throw new HttpError(400, 'BAD_REASON', 'Choose a reason.');
  const details = String(b.details || '').trim().slice(0, 1000);
  let messageId = null;
  if (b.messageId) {
    const m = q.get('SELECT * FROM messages WHERE id = ?', b.messageId);
    // A report may reference a message only if the reporter is in that conversation.
    if (m && q.get('SELECT 1 AS x FROM members WHERE conversation_id = ? AND user_id = ?', m.conversation_id, req.user.id)) messageId = m.id;
  }
  const id = newId();
  q.run('INSERT INTO reports (id, reporter_id, target_user_id, message_id, reason, details, created_at) VALUES (?,?,?,?,?,?,?)',
    id, req.user.id, target, messageId, b.reason, details, Date.now());
  res.status(201).json({ ok: true, id });
}));

export default router;
