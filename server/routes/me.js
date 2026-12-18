import { Router } from 'express';
import multer from 'multer';
import { q, tx } from '../db.js';
import {
  HttpError, hashSecret, verifySecret, authRequired, rateLimit, validatePassword,
  parseJson, DEFAULT_PRIVACY, DEFAULT_SETTINGS,
} from '../auth.js';
import { ah, saveAvatar, removeAvatar, removeBlob, IMAGE_MIME } from '../http.js';
import { meView } from './auth.js';
import { config } from '../config.js';

export const router = Router();
const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxAvatarBytes, files: 1 } });

router.use(authRequired);

router.get('/', (req, res) => res.json({ user: meView(req.user) }));

/* Wrapped (encrypted) private key, used to unlock end-to-end encryption on a new tab or device. */
router.get('/keys', (req, res) => {
  res.json({ encPrivateKey: req.user.enc_private_key, nonce: req.user.enc_nonce, kdfSalt: req.user.kdf_salt });
});

router.patch('/', ah(async (req, res) => {
  const b = req.body || {};
  const sets = [], params = [];
  if (b.displayName !== undefined) {
    const name = String(b.displayName).trim().slice(0, 40);
    if (name.length < 1) throw new HttpError(400, 'BAD_NAME', 'Display name cannot be empty.');
    sets.push('display_name = ?'); params.push(name);
  }
  if (b.bio !== undefined) {
    const bio = String(b.bio).trim().slice(0, 200);
    sets.push('bio = ?'); params.push(bio);
  }
  if (b.avatar === null) { removeAvatar(req.user.avatar); sets.push('avatar = NULL'); }
  if (!sets.length) return res.json({ user: meView(req.user) });
  q.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, req.user.id);
  res.json({ user: meView(q.get('SELECT * FROM users WHERE id = ?', req.user.id)) });
}));

router.post('/avatar', rateLimit('avatar', 20, 60_000), avatarUpload.single('file'), ah(async (req, res) => {
  const f = req.file;
  if (!f) throw new HttpError(400, 'NO_FILE', 'Choose an image.');
  if (!IMAGE_MIME[f.mimetype]) throw new HttpError(415, 'BAD_TYPE', 'Use a JPEG, PNG, WebP or GIF image.');
  const url = saveAvatar(f.buffer, f.mimetype);
  removeAvatar(req.user.avatar);
  q.run('UPDATE users SET avatar = ? WHERE id = ?', url, req.user.id);
  res.json({ user: meView(q.get('SELECT * FROM users WHERE id = ?', req.user.id)) });
}));

router.patch('/privacy', ah(async (req, res) => {
  const cur = parseJson(req.user.privacy, DEFAULT_PRIVACY);
  const b = req.body || {};
  const next = { ...cur };
  if (b.lastSeen !== undefined) {
    if (!['everyone', 'contacts', 'nobody'].includes(b.lastSeen)) throw new HttpError(400, 'BAD_VALUE', 'Invalid last seen option.');
    next.lastSeen = b.lastSeen;
  }
  if (b.readReceipts !== undefined) next.readReceipts = !!b.readReceipts;
  if (b.showTyping !== undefined) next.showTyping = !!b.showTyping;
  if (b.statusPrivacy !== undefined) {
    if (!['contacts', 'everyone'].includes(b.statusPrivacy)) throw new HttpError(400, 'BAD_VALUE', 'Invalid status privacy option.');
    next.statusPrivacy = b.statusPrivacy;
  }
  if (b.addToGroups !== undefined) {
    if (!['everyone', 'contacts'].includes(b.addToGroups)) throw new HttpError(400, 'BAD_VALUE', 'Invalid group privacy option.');
    next.addToGroups = b.addToGroups;
  }
  q.run('UPDATE users SET privacy = ? WHERE id = ?', JSON.stringify(next), req.user.id);
  res.json({ user: meView(q.get('SELECT * FROM users WHERE id = ?', req.user.id)) });
}));

router.patch('/settings', ah(async (req, res) => {
  const cur = parseJson(req.user.settings, DEFAULT_SETTINGS);
  const b = req.body || {};
  const next = { ...cur };
  if (b.theme !== undefined) { if (!['system', 'light', 'dark'].includes(b.theme)) throw new HttpError(400, 'BAD_VALUE', 'Invalid theme.'); next.theme = b.theme; }
  if (b.language !== undefined) { if (!/^[a-zA-Z-]{2,7}$/.test(String(b.language))) throw new HttpError(400, 'BAD_VALUE', 'Invalid language.'); next.language = b.language; }
  for (const k of ['autoTranslate', 'notifyMessages', 'notifyCalls', 'notifyStatus']) {
    if (b[k] !== undefined) next[k] = !!b[k];
  }
  q.run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify(next), req.user.id);
  res.json({ user: meView(q.get('SELECT * FROM users WHERE id = ?', req.user.id)) });
}));

router.post('/password', rateLimit('chpw', 10, 15 * 60_000), ah(async (req, res) => {
  const { currentPassword, newPassword, keys } = req.body || {};
  if (!verifySecret(String(currentPassword || ''), req.user.password_salt, req.user.password_hash)) {
    throw new HttpError(401, 'INVALID_PASSWORD', 'Current password is not correct.');
  }
  const err = validatePassword(newPassword);
  if (err) throw new HttpError(400, 'BAD_PASSWORD', err);
  if (!keys || typeof keys.encPrivateKey !== 'string' || typeof keys.nonce !== 'string' || typeof keys.kdfSalt !== 'string') {
    throw new HttpError(400, 'BAD_KEYS', 'Re-encrypted key material is required.');
  }
  const pw = hashSecret(newPassword);
  tx(() => {
    q.run('UPDATE users SET password_hash = ?, password_salt = ?, kdf_salt = ?, enc_private_key = ?, enc_nonce = ? WHERE id = ?',
      pw.hash, pw.salt, String(keys.kdfSalt).slice(0, 64), String(keys.encPrivateKey).slice(0, 1024), String(keys.nonce).slice(0, 64), req.user.id);
    q.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', req.user.id, req.session.id);
  });
  res.json({ ok: true });
}));

router.get('/sessions', ah(async (req, res) => {
  const rows = q.all('SELECT id, device, created_at, last_active_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_active_at DESC', req.user.id, Date.now());
  res.json({ sessions: rows.map((s) => ({ id: s.id, device: s.device, createdAt: s.created_at, lastActiveAt: s.last_active_at, current: s.id === req.session.id })) });
}));

router.delete('/sessions/:id', ah(async (req, res) => {
  q.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  res.json({ ok: true });
}));

router.delete('/sessions', ah(async (req, res) => {
  q.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', req.user.id, req.session.id);
  res.json({ ok: true });
}));

/* ---------- push subscriptions ---------- */
router.post('/push', rateLimit('push', 30, 60_000), ah(async (req, res) => {
  const sub = req.body?.subscription || req.body || {};
  const endpoint = String(sub.endpoint || '');
  const p256dh = String(sub.keys?.p256dh || '');
  const auth = String(sub.keys?.auth || '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1500 || !p256dh || !auth) throw new HttpError(400, 'BAD_SUBSCRIPTION', 'Invalid push subscription.');
  q.run(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, ua, created_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, ua = excluded.ua`,
    'ps_' + Math.random().toString(36).slice(2, 12), req.user.id, endpoint, p256dh, auth, String(req.headers['user-agent'] || '').slice(0, 200), Date.now(),
  );
  res.json({ ok: true });
}));

router.delete('/push', ah(async (req, res) => {
  if (req.body?.endpoint) q.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', req.user.id, String(req.body.endpoint));
  else q.run('DELETE FROM push_subscriptions WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));

/* DELETE /api/me — permanent account deletion */
router.delete('/', rateLimit('deleteacct', 10, 15 * 60_000), ah(async (req, res) => {
  if (!verifySecret(String(req.body?.password || ''), req.user.password_salt, req.user.password_hash)) {
    throw new HttpError(401, 'INVALID_PASSWORD', 'Password is not correct.');
  }
  const uid = req.user.id;
  const now = Date.now();
  // wipe authored content and personal data; keep message tombstones so other members keep a valid history
  const atts = q.all('SELECT a.id, a.blob_key FROM attachments a WHERE a.owner_id = ?', uid);
  for (const a of atts) removeBlob(a.blob_key);
  tx(() => {
    q.run("UPDATE messages SET cipher = NULL, nonce = NULL, envelopes = NULL, attachment_ids = NULL, deleted_at = COALESCE(deleted_at, ?) WHERE sender_id = ?", now, uid);
    q.run('DELETE FROM message_reactions WHERE user_id = ?', uid);
    q.run('DELETE FROM message_receipts WHERE user_id = ?', uid);
    q.run('DELETE FROM attachments WHERE owner_id = ?', uid);
    q.run('DELETE FROM statuses WHERE user_id = ?', uid);
    q.run('DELETE FROM status_views WHERE viewer_id = ?', uid);
    q.run('DELETE FROM status_mutes WHERE user_id = ? OR muted_id = ?', uid, uid);
    q.run('DELETE FROM members WHERE user_id = ?', uid);
    q.run('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?', uid, uid);
    q.run('DELETE FROM push_subscriptions WHERE user_id = ?', uid);
    q.run('DELETE FROM sessions WHERE user_id = ?', uid);
    q.run('DELETE FROM users WHERE id = ?', uid);
  });
  removeAvatar(req.user.avatar);
  res.json({ ok: true });
}));

export default router;
