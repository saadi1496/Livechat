import { q, tx } from './db.js';
import { publicUser, parseJson, HttpError, newId } from './auth.js';

export function getConversation(id) {
  return q.get('SELECT * FROM conversations WHERE id = ?', id);
}
export function getMembership(convId, userId) {
  return q.get('SELECT * FROM members WHERE conversation_id = ? AND user_id = ?', convId, userId);
}
export function requireMembership(convId, userId) {
  const m = getMembership(convId, userId);
  if (!m) throw new HttpError(403, 'NOT_A_MEMBER', 'You are not a member of this chat.');
  return m;
}
export function requireConversation(convId) {
  const c = getConversation(convId);
  if (!c) throw new HttpError(404, 'NO_CONVERSATION', 'Conversation not found.');
  return c;
}
export function requireConversationMember(convId, userId) {
  const c = requireConversation(convId);
  const m = requireMembership(convId, userId);
  return { conv: c, membership: m };
}
export function memberIds(convId) {
  return q.all('SELECT user_id FROM members WHERE conversation_id = ?', convId).map((r) => r.user_id);
}
export function memberRows(convId) {
  return q.all(
    `SELECT m.user_id, m.role AS member_role, m.muted_until, m.hidden, m.pinned, m.archived, m.last_read_seq,
            u.id AS id, u.username, u.display_name, u.avatar, u.status, u.role, u.last_seen_at, u.created_at, u.bio, u.privacy, u.public_key
     FROM members m LEFT JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY m.joined_at ASC`,
    convId,
  );
}
export function pairKey(a, b) {
  return [a, b].sort().join('|');
}
export function findDirectConversation(a, b) {
  const key = pairKey(a, b);
  const rows = q.all(
    `SELECT c.id FROM conversations c
     JOIN members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
     JOIN members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
     WHERE c.type = 'direct' ORDER BY c.created_at ASC`,
    a, b,
  );
  for (const r of rows) {
    const cnt = q.get('SELECT COUNT(*) AS c FROM members WHERE conversation_id = ?', r.id).c;
    if (cnt === 2) return getConversation(r.id);
  }
  return null;
}

export function serializeMessage(row, _viewerId, opts = {}) {
  if (!row) return null;
  let envelopes = null, attachmentIds = null;
  try { envelopes = row.envelopes ? JSON.parse(row.envelopes) : null; } catch { envelopes = null; }
  try { attachmentIds = row.attachment_ids ? JSON.parse(row.attachment_ids) : []; } catch { attachmentIds = []; }
  const out = {
    id: row.id,
    seq: row.seq,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    kind: row.kind,
    cipher: row.cipher,
    nonce: row.nonce,
    envelopes,
    attachmentIds,
    replyTo: row.reply_to || null,
    forwardedFrom: row.forwarded_from || null,
    createdAt: row.created_at,
    editedAt: row.edited_at || null,
    deletedAt: row.deleted_at || null,
  };
  if (!opts.light) {
    out.reactions = q.all('SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at ASC', row.id)
      .map((r) => ({ userId: r.user_id, emoji: r.emoji }));
    out.deliveredBy = q.all('SELECT user_id FROM message_receipts WHERE message_id = ? AND delivered_at IS NOT NULL', row.id).map((r) => r.user_id);
    out.readBy = q.all('SELECT user_id FROM message_receipts WHERE message_id = ? AND read_at IS NOT NULL', row.id).map((r) => r.user_id);
    out.attachments = out.attachmentIds.length
      ? q.all(`SELECT id, kind, name, mime, size, encrypted, owner_id FROM attachments WHERE id IN (${out.attachmentIds.map(() => '?').join(',')})`, ...out.attachmentIds)
      : [];
  }
  return out;
}

export function conversationSummary(conv, userId, isOnline = null) {
  const mem = getMembership(conv.id, userId);
  const members = memberRows(conv.id).map((r) => {
    if (!r.user_id || !r.id) {
      return { id: r.user_id, username: 'deleted', displayName: 'Deleted user', avatar: null, deleted: true, memberRole: r.member_role };
    }
    const pu = publicUser(r, userId, { online: isOnline ? isOnline(r.id) : undefined });
    return { ...pu, memberRole: r.member_role };
  });
  const lastRow = q.get(
    `SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq DESC LIMIT 1`,
    conv.id, mem.hidden_before_seq,
  );
  const lastRead = Math.max(mem.last_read_seq, mem.hidden_before_seq);
  const unread = q.get(
    `SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND seq > ? AND sender_id != ? AND deleted_at IS NULL`,
    conv.id, lastRead, userId,
  ).c;
  const now = Date.now();
  const out = {
    id: conv.id,
    type: conv.type,
    name: conv.type === 'group' ? conv.name : '',
    description: conv.type === 'group' ? conv.description : '',
    avatar: conv.type === 'group' ? conv.avatar : null,
    createdBy: conv.created_by,
    createdAt: conv.created_at,
    updatedAt: conv.updated_at,
    members,
    memberCount: members.length,
    myRole: mem.role,
    lastReadSeq: mem.last_read_seq,
    pinned: !!mem.pinned,
    archived: !!mem.archived,
    mutedUntil: mem.muted_until || 0,
    hiddenBeforeSeq: mem.hidden_before_seq,
    unread,
    lastMessage: lastRow ? serializeMessage(lastRow, userId, { light: true }) : null,
  };
  if (conv.type === 'group' && conv.invite_enabled && mem.role === 'admin') out.inviteToken = conv.invite_token;
  return out;
}

export function touchConversation(convId) {
  q.run('UPDATE conversations SET updated_at = ? WHERE id = ?', Date.now(), convId);
}

export function createSystemMessage(convId, actorId, text) {
  const id = newId();
  const now = Date.now();
  q.run(
    `INSERT INTO messages (id, conversation_id, sender_id, kind, cipher, created_at) VALUES (?,?,?,?,?,?)`,
    id, convId, actorId, 'system', text, now,
  );
  touchConversation(convId);
  return q.get('SELECT * FROM messages WHERE id = ?', id);
}

export function publicUserById(id, viewerId, isOnline = null) {
  const u = q.get('SELECT * FROM users WHERE id = ?', id);
  return publicUser(u, viewerId, { online: isOnline ? isOnline(id) : undefined });
}

export function settingsOf(u) {
  return parseJson(u.settings, {});
}
export function privacyOf(u) {
  return parseJson(u.privacy, {});
}

export function attachmentAccess(att, userId) {
  if (!att) return false;
  if (att.owner_id === userId) return true;
  if (att.conversation_id) {
    return !!getMembership(att.conversation_id, userId);
  }
  if (att.kind === 'status') {
    const st = q.get('SELECT * FROM statuses WHERE attachment_id = ?', att.id);
    if (!st) return false;
    return canViewStatus(st, userId);
  }
  return false;
}
export function canViewStatus(st, viewerId) {
  if (!st || st.deleted_at || st.expires_at <= Date.now()) return false;
  if (st.user_id === viewerId) return true;
  if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', st.user_id, viewerId, viewerId, st.user_id)) return false;
  if (st.privacy === 'everyone') return true;
  // 'contacts' = users who share a conversation with the author
  return !!q.get(
    `SELECT 1 AS x FROM members m1 JOIN members m2 ON m1.conversation_id = m2.conversation_id
     WHERE m1.user_id = ? AND m2.user_id = ? LIMIT 1`, st.user_id, viewerId,
  );
}

export { tx };
