import crypto from 'node:crypto';
import { q } from './db.js';
import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

export const newId = () => crypto.randomBytes(12).toString('base64url');

/* ---------- password / secret hashing (scrypt, built into Node) ---------- */
export function hashSecret(secret, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(secret), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash, salt };
}
export function verifySecret(secret, salt, expectedHash) {
  const { hash } = hashSecret(secret, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash || '', 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- sessions ---------- */
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(userId, device = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = newId();
  const now = Date.now();
  q.run(
    'INSERT INTO sessions (id, user_id, token_hash, device, created_at, last_active_at, expires_at) VALUES (?,?,?,?,?,?,?)',
    id, userId, sha256(token), String(device).slice(0, 120), now, now, now + config.sessionTtlMs,
  );
  return { id, token };
}

export function sessionFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  const s = q.get('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
  if (!s) return null;
  if (s.expires_at < Date.now()) {
    q.run('DELETE FROM sessions WHERE id = ?', s.id);
    return null;
  }
  return s;
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

export function authRequired(req, _res, next) {
  const s = sessionFromToken(bearer(req));
  if (!s) return next(new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
  const user = q.get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Account not found.'));
  if (user.status === 'suspended') {
    // A suspended account may only read its own notice, manage sessions or delete itself.
    const url = String(req.originalUrl || '').split('?')[0];
    const allowed = (req.method === 'GET' && url === '/api/me') || (req.method === 'DELETE' && url === '/api/me') ||
      url.startsWith('/api/auth/logout') || url.startsWith('/api/me/sessions') || url.startsWith('/api/me/push') ||
      (req.method === 'POST' && url === '/api/me/password');
    if (!allowed) return next(new HttpError(403, 'SUSPENDED', 'This account is suspended. ' + (user.suspended_reason || '')));
  }
  req.user = user;
  req.session = s;
  next();
}

export function staffRequired(req, _res, next) {
  if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
    return next(new HttpError(403, 'FORBIDDEN', 'Staff access required.'));
  }
  next();
}

export function assertActive(user) {
  if (user.status === 'suspended') {
    throw new HttpError(403, 'SUSPENDED', 'This account is suspended. ' + (user.suspended_reason || ''));
  }
}

/* ---------- rate limiting (in-memory, per process) ---------- */
const buckets = new Map();
export function rateLimit(name, max, windowMs) {
  return (req, _res, next) => {
    const who = req.user ? req.user.id : (req.ip || 'unknown');
    const key = name + ':' + who;
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count++;
    if (b.count > max) {
      const err = new HttpError(429, 'RATE_LIMITED', 'Too many requests. Slow down and try again soon.');
      err.retryAfter = Math.ceil((b.resetAt - now) / 1000);
      return next(err);
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
}, 60_000).unref();

/* ---------- validation ---------- */
export const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
export function normalizeUsername(v) {
  return String(v || '').trim().toLowerCase();
}
export function validateUsername(v) {
  if (!USERNAME_RE.test(v)) return 'Use 3 to 20 characters: a-z, 0-9, dot or underscore.';
  if (/^[._]|[._]$/.test(v)) return 'Username cannot start or end with a dot or underscore.';
  if (/[._]{2}/.test(v)) return 'Username cannot contain two dots or underscores in a row.';
  return null;
}
export function reservedUsername(v) {
  return ['admin', 'administrator', 'vyro', 'support', 'system', 'root', 'moderator', 'staff', 'official', 'help', 'security'].includes(v);
}
export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must have at least 8 characters.';
  if (pw.length > 128) return 'Password is too long.';
  return null;
}

/* ---------- privacy-aware user serialization ---------- */
export function sharesConversation(a, b) {
  const row = q.get(
    `SELECT 1 AS x FROM members m1 JOIN members m2 ON m1.conversation_id = m2.conversation_id
     WHERE m1.user_id = ? AND m2.user_id = ? LIMIT 1`, a, b,
  );
  return !!row;
}
export function isBlockedBetween(a, b) {
  return !!q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, b, b, a);
}
export function blockedBy(blocker, blocked) {
  return !!q.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', blocker, blocked);
}
export function parseJson(s, fallback) {
  try { return Object.assign({}, fallback, JSON.parse(s || '{}')); } catch { return { ...fallback }; }
}
export const DEFAULT_PRIVACY = { lastSeen: 'contacts', readReceipts: true, statusPrivacy: 'contacts', addToGroups: 'contacts', showTyping: true };
export const DEFAULT_SETTINGS = { theme: 'system', language: 'en', autoTranslate: false, notifyMessages: true, notifyCalls: true, notifyStatus: true };

export function publicUser(u, viewerId, ctx = {}) {
  if (!u) return { id: 'deleted', username: 'deleted', displayName: 'Deleted user', avatar: null, deleted: true };
  const privacy = parseJson(u.privacy, DEFAULT_PRIVACY);
  const out = {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    bio: u.bio || '',
    avatar: u.avatar || null,
    publicKey: u.public_key,
    role: u.role === 'user' ? undefined : u.role,
  };
  if (viewerId && viewerId === u.id) {
    out.lastSeen = u.last_seen_at || null;
    out.status = u.status;
    return out;
  }
  const contact = viewerId ? sharesConversation(viewerId, u.id) : false;
  if (privacy.lastSeen === 'everyone' || (privacy.lastSeen === 'contacts' && contact)) {
    out.lastSeen = u.last_seen_at || null;
  }
  const online = ctx.online;
  if (online !== undefined && (privacy.lastSeen === 'everyone' || contact)) out.online = online;
  return out;
}

export function canSeeLastSeen(u, viewerId) {
  const privacy = parseJson(u.privacy, DEFAULT_PRIVACY);
  if (privacy.lastSeen === 'nobody') return false;
  if (privacy.lastSeen === 'everyone') return true;
  return sharesConversation(viewerId, u.id);
}
