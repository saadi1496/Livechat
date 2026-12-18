import { Router } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import { q, tx } from '../db.js';
import { HttpError, authRequired, rateLimit, newId, parseJson, DEFAULT_PRIVACY, sharesConversation } from '../auth.js';
import { ah, saveAvatar, removeAvatar, IMAGE_MIME } from '../http.js';
import {
  getConversation, getMembership, requireConversationMember, memberIds, memberRows,
  conversationSummary, findDirectConversation, createSystemMessage, serializeMessage, touchConversation,
} from '../helpers.js';
import { emitToConversation, emitToUser, deliverMessage, isOnline } from '../realtime.js';
import { config } from '../config.js';

export const router = Router();
export const inviteRouter = Router();
router.use(authRequired);
inviteRouter.use(authRequired);

const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxAvatarBytes, files: 1 } });
const MAX_GROUP_MEMBERS = 200;

function summary(convId, userId) {
  const conv = getConversation(convId);
  return conversationSummary(conv, userId, isOnline);
}
function maxSeq(convId) {
  return q.get('SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE conversation_id = ?', convId).m;
}
function announceSystem(convId, actorId, text) {
  const row = createSystemMessage(convId, actorId, text);
  deliverMessage(convId, serializeMessage(row, null));
}
function canAddUser(adderId, target) {
  if (!target || target.status !== 'active') return false;
  if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', adderId, target.id, target.id, adderId)) return false;
  const privacy = parseJson(target.privacy, DEFAULT_PRIVACY);
  if (privacy.addToGroups === 'everyone') return true;
  return sharesConversation(adderId, target.id);
}
function addMember(convId, userId, role = 'member') {
  const seq = q.get('SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE conversation_id = ?', convId).m;
  q.run(
    'INSERT OR IGNORE INTO members (conversation_id, user_id, role, joined_at, hidden_before_seq, last_read_seq) VALUES (?,?,?,?,?,?)',
    convId, userId, role, Date.now(), seq, seq,
  );
}

/* GET /api/conversations */
router.get('/', ah(async (req, res) => {
  const rows = q.all('SELECT conversation_id FROM members WHERE user_id = ? AND hidden = 0', req.user.id);
  const list = [];
  for (const r of rows) {
    const conv = getConversation(r.conversation_id);
    if (!conv) continue;
    list.push(summary(conv.id, req.user.id));
  }
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  res.json({ conversations: list });
}));

/* POST /api/conversations/direct */
router.post('/direct', rateLimit('newchat', 60, 60_000), ah(async (req, res) => {
  const targetId = String(req.body?.userId || '');
  if (!targetId || targetId === req.user.id) throw new HttpError(400, 'BAD_REQUEST', 'Choose a user.');
  const target = q.get('SELECT * FROM users WHERE id = ?', targetId);
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
  if (target.status === 'suspended') throw new HttpError(403, 'UNAVAILABLE', 'This user is not available.');
  if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', req.user.id, targetId, targetId, req.user.id)) {
    throw new HttpError(403, 'BLOCKED', 'You cannot message this user.');
  }
  let conv = findDirectConversation(req.user.id, targetId);
  if (!conv) {
    const id = newId();
    const now = Date.now();
    tx(() => {
      q.run("INSERT INTO conversations (id, type, created_by, created_at, updated_at) VALUES (?, 'direct', ?, ?, ?)", id, req.user.id, now, now);
      q.run("INSERT INTO members (conversation_id, user_id, role, joined_at) VALUES (?,?,'member',?)", id, req.user.id, now);
      q.run("INSERT INTO members (conversation_id, user_id, role, joined_at) VALUES (?,?,'member',?)", id, targetId, now);
    });
    conv = getConversation(id);
  } else {
    q.run('UPDATE members SET hidden = 0 WHERE conversation_id = ? AND user_id = ?', conv.id, req.user.id);
  }
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* POST /api/conversations/group */
router.post('/group', rateLimit('newgroup', 20, 60_000), ah(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  const description = String(req.body?.description || '').trim().slice(0, 200);
  if (name.length < 1) throw new HttpError(400, 'BAD_NAME', 'Give the group a name.');
  const rawIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  const ids = [...new Set(rawIds.map(String))].filter((id) => id !== req.user.id);
  if (!ids.length) throw new HttpError(400, 'NO_MEMBERS', 'Add at least one member.');
  if (ids.length + 1 > MAX_GROUP_MEMBERS) throw new HttpError(400, 'TOO_MANY', 'This group is too large.');
  const added = [];
  for (const id of ids) {
    const u = q.get('SELECT * FROM users WHERE id = ?', id);
    if (canAddUser(req.user.id, u)) added.push(id);
  }
  if (!added.length) throw new HttpError(400, 'NO_MEMBERS', 'None of these users can be added to a group.');
  const id = newId();
  const now = Date.now();
  tx(() => {
    q.run("INSERT INTO conversations (id, type, name, description, created_by, created_at, updated_at) VALUES (?, 'group', ?, ?, ?, ?, ?)", id, name, description, req.user.id, now, now);
    q.run("INSERT INTO members (conversation_id, user_id, role, joined_at) VALUES (?,?,'admin',?)", id, req.user.id, now);
    for (const uid of added) q.run("INSERT INTO members (conversation_id, user_id, role, joined_at) VALUES (?,?,'member',?)", id, uid, now);
  });
  announceSystem(id, req.user.id, `${req.user.display_name} created the group`);
  for (const uid of added) emitToUser(uid, 'conversation:added', { conversationId: id });
  res.status(201).json({ conversation: summary(id, req.user.id) });
}));

/* POST /api/invites/:token/join and preview */
inviteRouter.get('/:token', ah(async (req, res) => {
  const conv = q.get("SELECT * FROM conversations WHERE invite_token = ? AND invite_enabled = 1 AND type = 'group'", req.params.token);
  if (!conv) throw new HttpError(404, 'INVITE_INVALID', 'This invite link is no longer active.');
  const cnt = q.get('SELECT COUNT(*) AS c FROM members WHERE conversation_id = ?', conv.id).c;
  res.json({ group: { name: conv.name, description: conv.description, avatar: conv.avatar || null, memberCount: cnt } });
}));
inviteRouter.post('/:token/join', rateLimit('join', 30, 60_000), ah(async (req, res) => {
  const conv = q.get("SELECT * FROM conversations WHERE invite_token = ? AND invite_enabled = 1 AND type = 'group'", req.params.token);
  if (!conv) throw new HttpError(404, 'INVITE_INVALID', 'This invite link is no longer active.');
  if (req.user.status === 'suspended') throw new HttpError(403, 'SUSPENDED', 'This account is suspended.');
  const existing = getMembership(conv.id, req.user.id);
  if (existing && !existing.hidden) return res.json({ conversation: summary(conv.id, req.user.id) });
  const admins = q.all("SELECT user_id FROM members WHERE conversation_id = ? AND role = 'admin'", conv.id).map((r) => r.user_id);
  for (const a of admins) {
    if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, req.user.id, req.user.id, a)) {
      throw new HttpError(403, 'BLOCKED', 'You cannot join this group.');
    }
  }
  if (!existing && q.get('SELECT COUNT(*) AS c FROM members WHERE conversation_id = ?', conv.id).c >= MAX_GROUP_MEMBERS) {
    throw new HttpError(400, 'TOO_MANY', 'This group is full.');
  }
  if (existing) q.run('UPDATE members SET hidden = 0 WHERE conversation_id = ? AND user_id = ?', conv.id, req.user.id);
  else {
    addMember(conv.id, req.user.id);
    announceSystem(conv.id, req.user.id, `${req.user.display_name} joined via invite link`);
    emitToUser(req.user.id, 'conversation:added', { conversationId: conv.id });
  }
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* PATCH /api/conversations/:id */
router.patch('/:id', ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group') throw new HttpError(400, 'NOT_GROUP', 'Only groups can be edited.');
  if (membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can edit the group.');
  const b = req.body || {};
  const sets = [], params = [];
  let sys = null;
  if (b.name !== undefined) {
    const name = String(b.name).trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'BAD_NAME', 'Group name cannot be empty.');
    sets.push('name = ?'); params.push(name);
    if (name !== conv.name) sys = `${req.user.display_name} changed the group name to "${name}"`;
  }
  if (b.description !== undefined) { sets.push('description = ?'); params.push(String(b.description).trim().slice(0, 200)); }
  if (b.avatar === null) { removeAvatar(conv.avatar); sets.push('avatar = NULL'); }
  if (!sets.length) return res.json({ conversation: summary(conv.id, req.user.id) });
  sets.push('updated_at = ?'); params.push(Date.now());
  q.run(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`, ...params, conv.id);
  if (sys) announceSystem(conv.id, req.user.id, sys);
  emitToConversation(conv.id, 'conversation:updated', { conversationId: conv.id });
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* POST /api/conversations/:id/avatar */
router.post('/:id/avatar', rateLimit('gavatar', 20, 60_000), avatarUpload.single('file'), ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group' || membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can change the group photo.');
  const f = req.file;
  if (!f) throw new HttpError(400, 'NO_FILE', 'Choose an image.');
  if (!IMAGE_MIME[f.mimetype]) throw new HttpError(415, 'BAD_TYPE', 'Use a JPEG, PNG, WebP or GIF image.');
  const url = saveAvatar(f.buffer, f.mimetype);
  removeAvatar(conv.avatar);
  q.run('UPDATE conversations SET avatar = ?, updated_at = ? WHERE id = ?', url, Date.now(), conv.id);
  announceSystem(conv.id, req.user.id, `${req.user.display_name} changed the group photo`);
  emitToConversation(conv.id, 'conversation:updated', { conversationId: conv.id });
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* PATCH /api/conversations/:id/me — per-user chat settings */
router.patch('/:id/me', ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  const b = req.body || {};
  if (b.pinned !== undefined) q.run('UPDATE members SET pinned = ? WHERE conversation_id = ? AND user_id = ?', b.pinned ? 1 : 0, conv.id, req.user.id);
  if (b.archived !== undefined) q.run('UPDATE members SET archived = ? WHERE conversation_id = ? AND user_id = ?', b.archived ? 1 : 0, conv.id, req.user.id);
  if (b.mutedUntil !== undefined) {
    const until = Math.max(0, Math.min(Number(b.mutedUntil) || 0, Date.now() + 365 * 24 * 3600 * 1000));
    q.run('UPDATE members SET muted_until = ? WHERE conversation_id = ? AND user_id = ?', until, conv.id, req.user.id);
  }
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* DELETE /api/conversations/:id — delete chat (direct) or leave group */
router.delete('/:id', ah(async (req, res) => {
  const { conv } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type === 'direct') {
    const seq = maxSeq(conv.id);
    q.run('UPDATE members SET hidden = 1, hidden_before_seq = ?, last_read_seq = ? WHERE conversation_id = ? AND user_id = ?', seq, seq, conv.id, req.user.id);
  } else {
    leaveGroup(conv, req.user);
  }
  res.json({ ok: true });
}));

/* POST /api/conversations/:id/members */
router.post('/:id/members', rateLimit('addmember', 60, 60_000), ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group') throw new HttpError(400, 'NOT_GROUP', 'Not a group.');
  if (membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can add members.');
  const ids = [...new Set((Array.isArray(req.body?.userIds) ? req.body.userIds : []).map(String))];
  if (!ids.length) throw new HttpError(400, 'NO_MEMBERS', 'Choose users to add.');
  const count = q.get('SELECT COUNT(*) AS c FROM members WHERE conversation_id = ?', conv.id).c;
  const added = [];
  for (const id of ids) {
    if (getMembership(conv.id, id)) continue;
    if (count + added.length >= MAX_GROUP_MEMBERS) break;
    const u = q.get('SELECT * FROM users WHERE id = ?', id);
    if (canAddUser(req.user.id, u)) added.push({ id, name: u.display_name });
  }
  if (!added.length) throw new HttpError(400, 'NO_MEMBERS', 'None of these users can be added.');
  for (const a of added) addMember(conv.id, a.id);
  announceSystem(conv.id, req.user.id, `${req.user.display_name} added ${added.map((a) => a.name).join(', ')}`);
  for (const a of added) emitToUser(a.id, 'conversation:added', { conversationId: conv.id });
  res.json({ conversation: summary(conv.id, req.user.id), added: added.map((a) => a.id) });
}));

function leaveGroup(conv, actor, targetId = actor.id) {
  const mem = getMembership(conv.id, targetId);
  if (!mem) throw new HttpError(404, 'NOT_MEMBER', 'Not a member.');
  const target = q.get('SELECT * FROM users WHERE id = ?', targetId);
  tx(() => {
    q.run('DELETE FROM members WHERE conversation_id = ? AND user_id = ?', conv.id, targetId);
    const remaining = q.all('SELECT user_id, role FROM members WHERE conversation_id = ? ORDER BY joined_at ASC', conv.id);
    if (remaining.length && !remaining.some((m) => m.role === 'admin')) {
      q.run("UPDATE members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", conv.id, remaining[0].user_id);
    }
  });
  const who = actor.id === targetId ? 'left the group' : `removed ${target ? target.display_name : 'a member'}`;
  const text = actor.id === targetId ? `${actor.display_name} left the group` : `${actor.display_name} ${who}`;
  announceSystem(conv.id, actor.id, text);
  emitToUser(targetId, 'conversation:removed', { conversationId: conv.id });
  if (!remainingLength(conv.id)) q.run('DELETE FROM conversations WHERE id = ?', conv.id);
}
function remainingLength(convId) {
  return q.get('SELECT COUNT(*) AS c FROM members WHERE conversation_id = ?', convId).c;
}

/* DELETE /api/conversations/:id/members/:userId — remove member or leave */
router.delete('/:id/members/:userId', ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group') throw new HttpError(400, 'NOT_GROUP', 'Not a group.');
  const targetId = req.params.userId;
  const target = getMembership(conv.id, targetId);
  if (!target) throw new HttpError(404, 'NOT_MEMBER', 'Not a member.');
  if (targetId !== req.user.id && membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can remove members.');
  leaveGroup(conv, req.user, targetId);
  res.json({ ok: true });
}));

/* PATCH /api/conversations/:id/members/:userId — change role */
router.patch('/:id/members/:userId', ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group') throw new HttpError(400, 'NOT_GROUP', 'Not a group.');
  if (membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can change roles.');
  const role = req.body?.role;
  if (!['admin', 'member'].includes(role)) throw new HttpError(400, 'BAD_ROLE', 'Invalid role.');
  const target = getMembership(conv.id, req.params.userId);
  if (!target) throw new HttpError(404, 'NOT_MEMBER', 'Not a member.');
  if (role === 'member' && target.role === 'admin') {
    const admins = q.get("SELECT COUNT(*) AS c FROM members WHERE conversation_id = ? AND role = 'admin'", conv.id).c;
    if (admins <= 1) throw new HttpError(400, 'LAST_ADMIN', 'A group needs at least one admin.');
  }
  if (target.role !== role) {
    q.run('UPDATE members SET role = ? WHERE conversation_id = ? AND user_id = ?', role, conv.id, req.params.userId);
    const tu = q.get('SELECT display_name FROM users WHERE id = ?', req.params.userId);
    announceSystem(conv.id, req.user.id, role === 'admin' ? `${req.user.display_name} made ${tu?.display_name || 'a member'} an admin` : `${req.user.display_name} removed admin rights from ${tu?.display_name || 'a member'}`);
  }
  res.json({ conversation: summary(conv.id, req.user.id) });
}));

/* POST /api/conversations/:id/invite — enable or disable invite link */
router.post('/:id/invite', rateLimit('invite', 30, 60_000), ah(async (req, res) => {
  const { conv, membership } = requireConversationMember(req.params.id, req.user.id);
  if (conv.type !== 'group') throw new HttpError(400, 'NOT_GROUP', 'Invite links are for groups.');
  if (membership.role !== 'admin') throw new HttpError(403, 'ADMIN_ONLY', 'Only group admins can manage invite links.');
  const enabled = !!req.body?.enabled;
  let token = conv.invite_token;
  if (enabled && !token) token = crypto.randomBytes(18).toString('base64url');
  if (!enabled) token = null;
  q.run('UPDATE conversations SET invite_enabled = ?, invite_token = ? WHERE id = ?', enabled ? 1 : 0, token, conv.id);
  res.json({ enabled, inviteToken: enabled ? token : null });
}));

export default router;
