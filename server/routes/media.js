import { Router } from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import multer from 'multer';
import { q } from '../db.js';
import { HttpError, authRequired, rateLimit, newId, assertActive, publicUser, parseJson, DEFAULT_PRIVACY, DEFAULT_SETTINGS } from '../auth.js';
import { ah, blobPath, writeBlob, removeBlob, avatarsDir, avatarNameRe, IMAGE_MIME } from '../http.js';
import { config } from '../config.js';
import { attachmentAccess, canViewStatus, getMembership, requireMembership } from '../helpers.js';
import { emitToUser, isOnline } from '../realtime.js';
import { sendPush } from '../push.js';

/* ======================= attachments ======================= */
export const attachmentsRouter = Router();
attachmentsRouter.use(authRequired);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

const CHAT_KINDS = ['image', 'video', 'audio', 'file'];
const STATUS_MIME = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/;

/* POST /api/attachments  (multipart: file, purpose=chat|status, conversationId, kind, name, mime, encrypted) */
attachmentsRouter.post('/', rateLimit('upload', 40, 60_000), upload.single('file'), ah(async (req, res) => {
  assertActive(req.user);
  const f = req.file;
  if (!f || !f.buffer || !f.size) throw new HttpError(400, 'NO_FILE', 'No file was uploaded.');
  const purpose = req.body?.purpose === 'status' ? 'status' : 'chat';
  const safeName = String(req.body?.name || f.originalname || 'file').replace(/[\u0000-\u001f\\/]/g, '_').trim().slice(0, 120) || 'file';
  const key = crypto.randomBytes(16).toString('hex');
  if (purpose === 'status') {
    const mime = String(req.body?.mime || f.mimetype || '');
    if (!STATUS_MIME.test(mime)) throw new HttpError(415, 'BAD_TYPE', 'Status media must be a JPEG, PNG, WebP, GIF, MP4, WebM or MOV file.');
    writeBlob(key, f.buffer);
    const id = newId();
    q.run("INSERT INTO attachments (id, owner_id, conversation_id, kind, name, mime, size, blob_key, encrypted, created_at) VALUES (?,?,NULL,'status',?,?,?,?,0,?)",
      id, req.user.id, safeName, mime, f.size, key, Date.now());
    return res.status(201).json({ id, kind: 'status', name: safeName, mime, size: f.size, url: '/api/attachments/' + id });
  }
  const conversationId = String(req.body?.conversationId || '');
  if (!conversationId) throw new HttpError(400, 'NO_CONVERSATION', 'conversationId is required.');
  requireMembership(conversationId, req.user.id);
  const kind = CHAT_KINDS.includes(req.body?.kind) ? req.body.kind : 'file';
  const encrypted = req.body?.encrypted === '0' ? 0 : 1;
  const mime = String(req.body?.mime || f.mimetype || 'application/octet-stream').slice(0, 100);
  writeBlob(key, f.buffer);
  const id = newId();
  q.run('INSERT INTO attachments (id, owner_id, conversation_id, kind, name, mime, size, blob_key, encrypted, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, req.user.id, conversationId, kind, safeName, mime, f.size, key, encrypted, Date.now());
  res.status(201).json({ id, kind, name: safeName, mime, size: f.size });
}));

/* GET /api/attachments/:id */
attachmentsRouter.get('/:id', ah(async (req, res) => {
  const att = q.get('SELECT * FROM attachments WHERE id = ?', req.params.id);
  if (!att) throw new HttpError(404, 'NOT_FOUND', 'File not found.');
  if (!attachmentAccess(att, req.user.id)) throw new HttpError(403, 'FORBIDDEN', 'You cannot open this file.');
  const file = blobPath(att.blob_key);
  if (!fs.existsSync(file)) throw new HttpError(404, 'NOT_FOUND', 'File is no longer available.');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  const inlineOk = att.encrypted === 0 && (att.kind === 'status' || /^(image|video|audio|text\/plain|application\/pdf)/.test(att.mime));
  res.setHeader('Content-Type', inlineOk ? att.mime : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inlineOk ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(att.name || 'file')}`);
  res.setHeader('Content-Length', String(att.size));
  fs.createReadStream(file).pipe(res);
}));

/* ======================= avatars (public, random names) ======================= */
export const avatarsRouter = Router();
avatarsRouter.get('/:file', ah(async (req, res) => {
  const name = req.params.file;
  if (!avatarNameRe.test(name)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  const file = `${avatarsDir}/${name}`;
  if (!fs.existsSync(file)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  const ext = name.split('.').pop();
  const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  fs.createReadStream(file).pipe(res);
}));

/* ======================= statuses ======================= */
export const statusesRouter = Router();
statusesRouter.use(authRequired);

function activeStatuses() {
  return q.all('SELECT * FROM statuses WHERE deleted_at IS NULL AND expires_at > ? ORDER BY created_at ASC', Date.now());
}
function statusView(st, viewerId) {
  const out = {
    id: st.id,
    kind: st.kind,
    text: st.text || null,
    caption: st.caption || null,
    bg: st.bg || null,
    createdAt: st.created_at,
    expiresAt: st.expires_at,
    privacy: st.privacy,
    attachmentUrl: st.attachment_id ? '/api/attachments/' + st.attachment_id : null,
    viewed: !!q.get('SELECT 1 AS x FROM status_views WHERE status_id = ? AND viewer_id = ?', st.id, viewerId),
  };
  if (st.user_id === viewerId) out.viewersCount = q.get('SELECT COUNT(*) AS c FROM status_views WHERE status_id = ?', st.id).c;
  return out;
}
function relatedUsers(userId) {
  return q.all(
    `SELECT DISTINCT m2.user_id AS id FROM members m1 JOIN members m2 ON m1.conversation_id = m2.conversation_id WHERE m1.user_id = ? AND m2.user_id != ?`,
    userId, userId,
  ).map((r) => r.id);
}

/* GET /api/statuses */
statusesRouter.get('/', ah(async (req, res) => {
  const all = activeStatuses();
  const muted = q.all('SELECT muted_id FROM status_mutes WHERE user_id = ?', req.user.id).map((r) => r.muted_id);
  const byUser = new Map();
  for (const st of all) {
    if (st.user_id !== req.user.id) {
      if (muted.includes(st.user_id)) continue;
      if (!canViewStatus(st, req.user.id)) continue;
    }
    if (!byUser.has(st.user_id)) byUser.set(st.user_id, []);
    byUser.get(st.user_id).push(statusView(st, req.user.id));
  }
  const mineList = byUser.get(req.user.id) || [];
  byUser.delete(req.user.id);
  const others = [];
  for (const [uid, list] of byUser) {
    const u = q.get('SELECT * FROM users WHERE id = ?', uid);
    if (!u) continue;
    others.push({
      user: publicUser(u, req.user.id, { online: isOnline(uid) }),
      statuses: list,
      hasUnviewed: list.some((s) => !s.viewed),
      latestAt: list[list.length - 1].createdAt,
    });
  }
  others.sort((a, b) => (b.hasUnviewed - a.hasUnviewed) || (b.latestAt - a.latestAt));
  res.json({
    mine: mineList.length ? { user: publicUser(req.user, req.user.id), statuses: mineList } : null,
    others,
    muted,
  });
}));

/* POST /api/statuses */
statusesRouter.post('/', rateLimit('status', 20, 60_000), ah(async (req, res) => {
  assertActive(req.user);
  const b = req.body || {};
  const kind = b.kind;
  if (!['text', 'image', 'video'].includes(kind)) throw new HttpError(400, 'BAD_KIND', 'Unsupported status type.');
  const privacy = b.privacy === 'everyone' ? 'everyone' : b.privacy === 'contacts' ? 'contacts' : parseJson(req.user.privacy, DEFAULT_PRIVACY).statusPrivacy;
  const now = Date.now();
  const id = newId();
  let text = null, caption = null, bg = null, attachmentId = null;
  if (kind === 'text') {
    text = String(b.text || '').trim().slice(0, 700);
    if (!text) throw new HttpError(400, 'NO_TEXT', 'Write something for your status.');
    bg = String(b.bg || 'violet').slice(0, 30);
  } else {
    attachmentId = String(b.attachmentId || '');
    const att = q.get('SELECT * FROM attachments WHERE id = ?', attachmentId);
    if (!att || att.owner_id !== req.user.id || att.kind !== 'status') throw new HttpError(400, 'BAD_ATTACHMENT', 'Upload the media first.');
    caption = String(b.caption || '').trim().slice(0, 200) || null;
  }
  q.run('INSERT INTO statuses (id, user_id, kind, text, caption, bg, attachment_id, created_at, expires_at, privacy) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, req.user.id, kind, text, caption, bg, attachmentId, now, now + config.statusTtlMs, privacy);
  const st = q.get('SELECT * FROM statuses WHERE id = ?', id);

  // notify people who can see it
  const recipients = privacy === 'everyone'
    ? q.all("SELECT id, settings FROM users WHERE id != ? AND status = 'active'", req.user.id)
    : relatedUsers(req.user.id).map((uid) => q.get('SELECT id, settings FROM users WHERE id = ?', uid)).filter(Boolean);
  for (const r of recipients) {
    if (!canViewStatus(st, r.id)) continue;
    emitToUser(r.id, 'status:new', { userId: req.user.id });
    const settings = parseJson(r.settings, DEFAULT_SETTINGS);
    const muted = q.get('SELECT 1 AS x FROM status_mutes WHERE user_id = ? AND muted_id = ?', r.id, req.user.id);
    if (!isOnline(r.id) && settings.notifyStatus !== false && !muted) {
      sendPush(r.id, { type: 'status', title: req.user.display_name, body: 'Added a new status', tag: 'status-' + req.user.id, url: '/?tab=status' }).catch(() => {});
    }
  }
  res.status(201).json({ status: statusView(st, req.user.id) });
}));

/* POST /api/statuses/mute */
statusesRouter.post('/mute', ah(async (req, res) => {
  const target = String(req.body?.userId || '');
  const muted = !!req.body?.muted;
  if (!target || target === req.user.id) throw new HttpError(400, 'BAD_REQUEST', 'Invalid user.');
  if (muted) q.run('INSERT OR IGNORE INTO status_mutes (user_id, muted_id, created_at) VALUES (?,?,?)', req.user.id, target, Date.now());
  else q.run('DELETE FROM status_mutes WHERE user_id = ? AND muted_id = ?', req.user.id, target);
  settled(res, { ok: true, muted });
}));
function settled(res, body) { res.json(body); }

/* POST /api/statuses/:id/view */
statusesRouter.post('/:id/view', ah(async (req, res) => {
  const st = q.get('SELECT * FROM statuses WHERE id = ?', req.params.id);
  if (!st || !canViewStatus(st, req.user.id)) throw new HttpError(404, 'NOT_FOUND', 'Status not found or expired.');
  if (st.user_id !== req.user.id) {
    const r = q.run('INSERT OR IGNORE INTO status_views (status_id, viewer_id, viewed_at) VALUES (?,?,?)', st.id, req.user.id, Date.now());
    if (r.changes > 0) emitToUser(st.user_id, 'status:view', { statusId: st.id, viewer: publicUser(req.user, st.user_id, { online: true }) });
  }
  res.json({ ok: true });
}));

/* GET /api/statuses/:id/viewers */
statusesRouter.get('/:id/viewers', ah(async (req, res) => {
  const st = q.get('SELECT * FROM statuses WHERE id = ?', req.params.id);
  if (!st) throw new HttpError(404, 'NOT_FOUND', 'Status not found.');
  if (st.user_id !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'Only the author can see viewers.');
  const rows = q.all('SELECT u.*, v.viewed_at FROM status_views v JOIN users u ON u.id = v.viewer_id WHERE v.status_id = ? ORDER BY v.viewed_at DESC', st.id);
  res.json({ viewers: rows.map((u) => ({ user: publicUser(u, req.user.id), viewedAt: u.viewed_at })) });
}));

/* DELETE /api/statuses/:id */
statusesRouter.delete('/:id', ah(async (req, res) => {
  const st = q.get('SELECT * FROM statuses WHERE id = ?', req.params.id);
  if (!st) throw new HttpError(404, 'NOT_FOUND', 'Status not found.');
  if (st.user_id !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'You can only delete your own status.');
  q.run('UPDATE statuses SET deleted_at = ? WHERE id = ?', Date.now(), st.id);
  if (st.attachment_id) {
    const att = q.get('SELECT * FROM attachments WHERE id = ?', st.attachment_id);
    if (att) { removeBlob(att.blob_key); q.run('DELETE FROM attachments WHERE id = ?', att.id); }
  }
  res.json({ ok: true });
}));

/* Cleanup: expired statuses and unreferenced chat uploads */
export function cleanupStorage() {
  const now = Date.now();
  const expired = q.all('SELECT * FROM statuses WHERE expires_at <= ? OR deleted_at IS NOT NULL', now);
  for (const st of expired) {
    if (st.attachment_id) {
      const att = q.get('SELECT * FROM attachments WHERE id = ?', st.attachment_id);
      if (att) { removeBlob(att.blob_key); q.run('DELETE FROM attachments WHERE id = ?', att.id); }
    }
    q.run('DELETE FROM status_views WHERE status_id = ?', st.id);
    q.run('DELETE FROM statuses WHERE id = ?', st.id);
  }
  const orphans = q.all(
    `SELECT a.* FROM attachments a WHERE a.kind != 'status' AND a.created_at < ? AND NOT EXISTS
      (SELECT 1 FROM messages m WHERE m.attachment_ids LIKE '%' || a.id || '%')`,
    now - 6 * 3600 * 1000,
  );
  for (const att of orphans) { removeBlob(att.blob_key); q.run('DELETE FROM attachments WHERE id = ?', att.id); }
  return expired.length + orphans.length;
}
