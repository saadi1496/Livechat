import express from 'express';
import { Router } from 'express';
import { q, tx } from '../db.js';
import {
  HttpError, hashSecret, verifySecret, createSession, authRequired, rateLimit, newId,
  normalizeUsername, validateUsername, reservedUsername, validatePassword, parseJson, DEFAULT_PRIVACY, DEFAULT_SETTINGS,
} from '../auth.js';
import { ah } from '../http.js';

export const router = Router();

export function meView(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    bio: u.bio || '',
    avatar: u.avatar || null,
    role: u.role,
    status: u.status,
    suspendedReason: u.suspended_reason || null,
    createdAt: u.created_at,
    publicKey: u.public_key,
    privacy: parseJson(u.privacy, DEFAULT_PRIVACY),
    settings: parseJson(u.settings, DEFAULT_SETTINGS),
  };
}

const b64 = (v, min = 16, max = 4096) => typeof v === 'string' && v.length >= min && v.length <= max && /^[A-Za-z0-9+/=_-]+$/.test(v);
const hex = (v, len = 32) => typeof v === 'string' && v.length === len && /^[0-9a-f]+$/.test(v);

function keyBundle(keys, { withRecovery = true } = {}) {
  if (!keys || typeof keys !== 'object') throw new HttpError(400, 'BAD_KEYS', 'Encryption keys are required.');
  const ok =
    b64(keys.publicKey, 40, 64) && b64(keys.encPrivateKey, 40, 1024) && b64(keys.nonce, 30, 44) && hex(keys.kdfSalt, 32) &&
    (!withRecovery || (b64(keys.encPrivateKeyRecovery, 40, 1024) && b64(keys.recoveryNonce, 30, 44) && hex(keys.recoverySalt, 32) && b64(keys.recoveryCodeHash, 30, 128)));
  if (!ok) throw new HttpError(400, 'BAD_KEYS', 'Encryption key material is invalid.');
  return keys;
}

/* GET /api/auth/check-username?u= */
router.get('/check-username', rateLimit('checkuser', 120, 60_000), ah(async (req, res) => {
  const username = normalizeUsername(req.query.u);
  const formatError = validateUsername(username);
  if (formatError) return res.json({ available: false, reason: formatError });
  if (reservedUsername(username)) return res.json({ available: false, reason: 'This username is reserved.' });
  const exists = q.get('SELECT 1 AS x FROM users WHERE username = ?', username);
  res.json(exists ? { available: false, reason: 'This username is already taken.' } : { available: true, reason: null });
}));

/* POST /api/auth/register */
router.post('/register', rateLimit('register', 10, 10 * 60_000), ah(async (req, res) => {
  const { password, keys, displayName } = req.body || {};
  const username = normalizeUsername(req.body?.username);
  const formatError = validateUsername(username);
  if (formatError) throw new HttpError(400, 'BAD_USERNAME', formatError);
  if (reservedUsername(username)) throw new HttpError(400, 'RESERVED_USERNAME', 'This username is reserved.');
  const pwError = validatePassword(password);
  if (pwError) throw new HttpError(400, 'BAD_PASSWORD', pwError);
  const name = String(displayName || '').trim().slice(0, 40) || username;
  keyBundle(keys);
  if (q.get('SELECT 1 AS x FROM users WHERE username = ?', username)) throw new HttpError(409, 'USERNAME_TAKEN', 'This username is already taken.');
  const pw = hashSecret(password);
  const rec = hashSecret(keys.recoveryCodeHash, keys.recoverySalt);
  const id = newId();
  const now = Date.now();
  try {
    q.run(
      `INSERT INTO users (id, username, display_name, password_hash, password_salt, kdf_salt, public_key, enc_private_key, enc_nonce,
        recovery_salt, recovery_nonce, enc_private_key_recovery, recovery_hash, created_at, privacy, settings)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, username, name, pw.hash, pw.salt, keys.kdfSalt, keys.publicKey, keys.encPrivateKey, keys.nonce,
      keys.recoverySalt, keys.recoveryNonce, keys.encPrivateKeyRecovery, rec.hash, now,
      JSON.stringify(DEFAULT_PRIVACY), JSON.stringify(DEFAULT_SETTINGS),
    );
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'USERNAME_TAKEN', 'This username is already taken.');
    throw e;
  }
  const session = createSession(id, req.body?.device || req.headers['user-agent'] || '');
  const user = q.get('SELECT * FROM users WHERE id = ?', id);
  res.status(201).json({ token: session.token, user: meView(user), keys: { encPrivateKey: keys.encPrivateKey, nonce: keys.nonce, kdfSalt: keys.kdfSalt } });
}));

/* POST /api/auth/login */
router.post('/login', rateLimit('login', 20, 10 * 60_000), ah(async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const password = String(req.body?.password || '');
  const u = q.get('SELECT * FROM users WHERE username = ?', username);
  if (!u || !verifySecret(password, u.password_salt, u.password_hash)) {
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Username or password is not correct.');
  }
  const session = createSession(u.id, req.body?.device || req.headers['user-agent'] || '');
  res.json({ token: session.token, user: meView(u), keys: { encPrivateKey: u.enc_private_key, nonce: u.enc_nonce, kdfSalt: u.kdf_salt } });
}));

/* POST /api/auth/recover/begin */
router.post('/recover/begin', rateLimit('recover', 15, 15 * 60_000), ah(async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const codeHash = String(req.body?.codeHash || '');
  const u = q.get('SELECT * FROM users WHERE username = ?', username);
  if (!u || !codeHash || !verifySecret(codeHash, u.recovery_salt, u.recovery_hash)) {
    throw new HttpError(401, 'INVALID_RECOVERY', 'Username or recovery code is not correct.');
  }
  res.json({ wrappedKey: u.enc_private_key_recovery, nonce: u.recovery_nonce, salt: u.recovery_salt, publicKey: u.public_key });
}));

/* POST /api/auth/recover/complete */
router.post('/recover/complete', rateLimit('recover', 15, 15 * 60_000), ah(async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const codeHash = String(req.body?.codeHash || '');
  const password = req.body?.password;
  const keys = keyBundle(req.body?.keys, { withRecovery: true });
  const u = q.get('SELECT * FROM users WHERE username = ?', username);
  if (!u || !codeHash || !verifySecret(codeHash, u.recovery_salt, u.recovery_hash)) {
    throw new HttpError(401, 'INVALID_RECOVERY', 'Username or recovery code is not correct.');
  }
  const pwError = validatePassword(password);
  if (pwError) throw new HttpError(400, 'BAD_PASSWORD', pwError);
  if (keys.publicKey !== u.public_key) throw new HttpError(400, 'BAD_KEYS', 'Recovery must keep the same identity key.');
  const pw = hashSecret(password);
  const rec = hashSecret(keys.recoveryCodeHash, keys.recoverySalt);
  tx(() => {
    q.run(
      `UPDATE users SET password_hash = ?, password_salt = ?, kdf_salt = ?, enc_private_key = ?, enc_nonce = ?,
        recovery_salt = ?, recovery_nonce = ?, enc_private_key_recovery = ?, recovery_hash = ?, status = CASE WHEN status = 'suspended' THEN status ELSE 'active' END
       WHERE id = ?`,
      pw.hash, pw.salt, keys.kdfSalt, keys.encPrivateKey, keys.nonce, keys.recoverySalt, keys.recoveryNonce, keys.encPrivateKeyRecovery, rec.hash, u.id,
    );
    q.run('DELETE FROM sessions WHERE user_id = ?', u.id);
  });
  const session = createSession(u.id, req.body?.device || req.headers['user-agent'] || '');
  const fresh = q.get('SELECT * FROM users WHERE id = ?', u.id);
  res.json({ token: session.token, user: meView(fresh), keys: { encPrivateKey: fresh.enc_private_key, nonce: fresh.enc_nonce, kdfSalt: fresh.kdf_salt } });
}));

/* POST /api/auth/logout */
router.post('/logout', authRequired, ah(async (req, res) => {
  q.run('DELETE FROM sessions WHERE id = ?', req.session.id);
  res.json({ ok: true });
}));

export default router;
