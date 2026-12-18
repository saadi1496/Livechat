import { Router } from 'express';
import { q, tx } from '../db.js';
import { HttpError, authRequired, staffRequired, rateLimit, newId, publicUser } from '../auth.js';
import { ah } from '../http.js';
import { config } from '../config.js';
import { translateText, LANGUAGES } from '../translate.js';
import { getVapidPublicKey, pushStatus } from '../push.js';
import { isOnline, onlineCount, getActiveCallCount, emitToUser } from '../realtime.js';

/* ======================= public misc ======================= */
export const miscRouter = Router();

miscRouter.get('/health', (_req, res) => res.json({ ok: true, time: Date.now() }));

miscRouter.get('/config', (_req, res) => {
  res.json({
    iceServers: config.iceServers,
    vapidPublicKey: getVapidPublicKey(),
    maxUploadBytes: config.maxUploadBytes,
    maxAvatarBytes: config.maxAvatarBytes,
    languages: LANGUAGES,
    version: '1.0.0',
  });
});

/* POST /api/translate — explicit, user-triggered translation of already-decrypted text */
miscRouter.post('/translate', authRequired, rateLimit('translate', 40, 60_000), ah(async (req, res) => {
  const { text, target, source } = req.body || {};
  try {
    const out = await translateText(text, target, source || 'auto');
    res.json({ translated: out.translated, detected: out.detected || null, target, provider: out.provider, sameLanguage: !!out.sameLanguage, cached: !!out.cached });
  } catch (e) {
    if (e.code === 'UNSUPPORTED_LANGUAGE' || e.code === 'EMPTY' || e.code === 'TOO_LONG') throw new HttpError(e.status || 400, e.code, e.message);
    console.error('[translate] failed:', e.message);
    throw new HttpError(502, 'TRANSLATION_FAILED', 'Translation is not available right now. Try again later.');
  }
}));

/* GET /api/calls — call history */
miscRouter.get('/calls', authRequired, ah(async (req, res) => {
  const rows = q.all('SELECT * FROM calls WHERE caller_id = ? OR callee_id = ? ORDER BY created_at DESC LIMIT 100', req.user.id, req.user.id);
  const calls = rows.map((c) => {
    const otherId = c.caller_id === req.user.id ? c.callee_id : c.caller_id;
    const other = q.get('SELECT * FROM users WHERE id = ?', otherId);
    const duration = c.answered_at ? Math.max(0, Math.round(((c.ended_at || Date.now()) - c.answered_at) / 1000)) : 0;
    return {
      id: c.id,
      conversationId: c.conversation_id,
      direction: c.caller_id === req.user.id ? 'outgoing' : 'incoming',
      other: publicUser(other, req.user.id, { online: isOnline(otherId) }),
      kind: c.kind,
      status: c.status,
      createdAt: c.created_at,
      answeredAt: c.answered_at || null,
      endedAt: c.ended_at || null,
      duration,
    };
  });
  res.json({ calls });
}));

/* ======================= admin / moderation ======================= */
export const adminRouter = Router();
adminRouter.use(authRequired, staffRequired, rateLimit('admin', 300, 60_000));

function logAdmin(req, action, target = '', details = '') {
  q.run('INSERT INTO admin_actions (admin_id, action, target, details, created_at) VALUES (?,?,?,?,?)', req.user.id, action, String(target), String(details).slice(0, 500), Date.now());
}

adminRouter.get('/stats', ah(async (req, res) => {
  const one = (sql, ...p) => q.get(sql, ...p).v;
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  res.json({
    users: { total: one('SELECT COUNT(*) AS v FROM users'), suspended: one("SELECT COUNT(*) AS v FROM users WHERE status = 'suspended'"), newToday: one('SELECT COUNT(*) AS v FROM users WHERE created_at > ?', dayAgo) },
    messages: { total: one('SELECT COUNT(*) AS v FROM messages'), today: one('SELECT COUNT(*) AS v FROM messages WHERE created_at > ?', dayAgo) },
    conversations: { total: one('SELECT COUNT(*) AS v FROM conversations'), groups: one("SELECT COUNT(*) AS v FROM conversations WHERE type = 'group'") },
    calls: { total: one('SELECT COUNT(*) AS v FROM calls'), active: getActiveCallCount() },
    reports: { open: one("SELECT COUNT(*) AS v FROM reports WHERE status IN ('open','reviewing')"), total: one('SELECT COUNT(*) AS v FROM reports') },
    online: onlineCount(),
    activeSessions: one('SELECT COUNT(*) AS v FROM sessions WHERE expires_at > ?', Date.now()),
    storageBytes: one('SELECT COALESCE(SUM(size), 0) AS v FROM attachments'),
    statuses: { active: one('SELECT COUNT(*) AS v FROM statuses WHERE deleted_at IS NULL AND expires_at > ?', Date.now()) },
    push: pushStatus(),
    uptimeSec: Math.round(process.uptime()),
  });
}));

adminRouter.get('/reports', ah(async (req, res) => {
  const status = ['open', 'reviewing', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : null;
  const rows = status
    ? q.all('SELECT * FROM reports WHERE status = ? ORDER BY created_at DESC LIMIT 100', status)
    : q.all('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100');
  const reports = rows.map((r) => {
    const reporter = q.get('SELECT * FROM users WHERE id = ?', r.reporter_id);
    const target = q.get('SELECT * FROM users WHERE id = ?', r.target_user_id);
    return {
      id: r.id, reason: r.reason, details: r.details, status: r.status, note: r.note, createdAt: r.created_at,
      resolvedAt: r.resolved_at || null,
      messageId: r.message_id || null, // reference only; message content stays encrypted and is never returned here
      reporter: reporter ? publicUser(reporter, req.user.id) : null,
      target: target ? { ...publicUser(target, req.user.id), accountStatus: target.status, role: target.role, createdAt: target.created_at } : null,
    };
  });
  res.json({ reports });
}));

adminRouter.patch('/reports/:id', ah(async (req, res) => {
  const r = q.get('SELECT * FROM reports WHERE id = ?', req.params.id);
  if (!r) throw new HttpError(404, 'NOT_FOUND', 'Report not found.');
  const status = req.body?.status;
  if (!['open', 'reviewing', 'resolved', 'dismissed'].includes(status)) throw new HttpError(400, 'BAD_STATUS', 'Invalid report status.');
  const note = String(req.body?.note ?? r.note ?? '').trim().slice(0, 1000);
  const done = status === 'resolved' || status === 'dismissed';
  q.run('UPDATE reports SET status = ?, note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?', status, note, done ? req.user.id : null, done ? Date.now() : null, r.id);
  logAdmin(req, 'report:' + status, r.id, note);
  res.json({ ok: true });
}));

adminRouter.get('/users', ah(async (req, res) => {
  const raw = String(req.query.q || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40);
  const like = '%' + raw.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const rows = q.all(
    `SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 50`,
    like, like,
  );
  res.json({
    users: rows.map((u) => ({
      id: u.id, username: u.username, displayName: u.display_name, avatar: u.avatar || null, role: u.role, status: u.status,
      suspendedReason: u.suspended_reason || null, createdAt: u.created_at, lastSeenAt: u.last_seen_at || null,
      online: isOnline(u.id),
      messagesSent: q.get('SELECT COUNT(*) AS c FROM messages WHERE sender_id = ?', u.id).c,
      reportsAgainst: q.get('SELECT COUNT(*) AS c FROM reports WHERE target_user_id = ?', u.id).c,
      openReports: q.get("SELECT COUNT(*) AS c FROM reports WHERE target_user_id = ? AND status IN ('open','reviewing')", u.id).c,
    })),
  });
}));

adminRouter.post('/users/:id/suspend', ah(async (req, res) => {
  const target = q.get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  if (target.id === req.user.id) throw new HttpError(400, 'SELF', 'You cannot suspend your own account.');
  if ((target.role === 'admin' || target.role === 'moderator') && req.user.role !== 'admin') {
    throw new HttpError(403, 'FORBIDDEN', 'Only an admin can suspend staff accounts.');
  }
  if (target.role === 'admin') throw new HttpError(403, 'FORBIDDEN', 'Admin accounts cannot be suspended here.');
  const suspend = !!req.body?.suspend;
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  q.run('UPDATE users SET status = ?, suspended_reason = ? WHERE id = ?', suspend ? 'suspended' : 'active', suspend ? (reason || 'Policy violation') : null, target.id);
  if (suspend) {
    q.run('DELETE FROM sessions WHERE user_id = ?', target.id);
    emitToUser(target.id, 'account:suspended', { reason: reason || 'Policy violation' });
  }
  logAdmin(req, suspend ? 'user:suspend' : 'user:unsuspend', target.id, reason);
  res.json({ ok: true, status: suspend ? 'suspended' : 'active' });
}));

adminRouter.post('/users/:id/role', ah(async (req, res) => {
  if (req.user.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only admins can change roles.');
  const target = q.get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  if (target.id === req.user.id) throw new HttpError(400, 'SELF', 'You cannot change your own role.');
  const role = req.body?.role;
  if (!['user', 'moderator', 'admin'].includes(role)) throw new HttpError(400, 'BAD_ROLE', 'Invalid role.');
  q.run('UPDATE users SET role = ? WHERE id = ?', role, target.id);
  logAdmin(req, 'user:role', target.id, role);
  res.json({ ok: true, role });
}));

adminRouter.get('/actions', ah(async (req, res) => {
  const rows = q.all('SELECT a.*, u.username AS admin_username, u.display_name AS admin_name FROM admin_actions a LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.id DESC LIMIT 50');
  res.json({ actions: rows.map((a) => ({ id: a.id, admin: a.admin_name || a.admin_username || 'unknown', action: a.action, target: a.target, details: a.details, createdAt: a.created_at })) });
}));
