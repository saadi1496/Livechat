import { Server } from 'socket.io';
import { q } from './db.js';
import { config } from './config.js';
import { sessionFromToken, canSeeLastSeen, publicUser, parseJson, DEFAULT_PRIVACY } from './auth.js';
import { sendPush } from './push.js';
import { getConversation, getMembership, memberIds, memberRows, findDirectConversation } from './helpers.js';

let io = null;
const socketsByUser = new Map(); // userId -> Set<socketId>
const userBySocket = new Map(); // socketId -> userId
const activeCalls = new Map(); // callId -> call state

/* ---------------- presence ---------------- */
export function isOnline(userId) {
  const s = socketsByUser.get(userId);
  return !!s && s.size > 0;
}
export function onlineCount() {
  return socketsByUser.size;
}
function relatedUserIds(userId) {
  return q.all(
    `SELECT DISTINCT m2.user_id AS id FROM members m1 JOIN members m2 ON m1.conversation_id = m2.conversation_id
     WHERE m1.user_id = ? AND m2.user_id != ?`, userId, userId,
  ).map((r) => r.id);
}
function presencePayload(userId, viewerId) {
  const u = q.get('SELECT id, status, last_seen_at, privacy FROM users WHERE id = ?', userId);
  if (!u) return null;
  const online = isOnline(userId);
  const show = canSeeLastSeen(u, viewerId) && u.privacy ? parseJson(u.privacy, DEFAULT_PRIVACY).lastSeen !== 'nobody' : false;
  const p = parseJson(u.privacy, DEFAULT_PRIVACY);
  const visible = p.lastSeen === 'everyone' || (p.lastSeen === 'contacts');
  return { userId, online: visible ? online : undefined, lastSeen: show && !online ? u.last_seen_at : (online ? null : undefined) };
}
function broadcastPresence(userId) {
  if (!io) return;
  for (const other of relatedUserIds(userId)) {
    const payload = presencePayload(userId, other);
    if (payload) io.to('user:' + other).emit('presence:update', payload);
  }
}

/* ---------------- emitters ---------------- */
export function emitToUser(userId, event, payload) {
  if (io) io.to('user:' + userId).emit(event, payload);
}
export function emitToUsers(userIds, event, payload) {
  if (!io) return;
  for (const id of userIds) io.to('user:' + id).emit(event, payload);
}
export function emitToConversation(convId, event, payload, excludeUserId = null) {
  if (!io) return;
  for (const id of memberIds(convId)) {
    if (id === excludeUserId) continue;
    io.to('user:' + id).emit(event, payload);
  }
}

/**
 * Deliver a newly stored message to every other member.
 * Online members get it over the socket and are marked "delivered".
 * Offline members get a privacy-safe push (no message content).
 */
export function deliverMessage(convId, msg) {
  const conv = getConversation(convId);
  const rows = memberRows(convId);
  const sender = q.get('SELECT id, username, display_name FROM users WHERE id = ?', msg.senderId);
  const now = Date.now();
  for (const m of rows) {
    if (m.user_id === msg.senderId) continue;
    if (!m.id) continue; // deleted user
    if (isOnline(m.user_id)) {
      q.run('UPDATE message_receipts SET delivered_at = ? WHERE message_id = ? AND user_id = ? AND delivered_at IS NULL', now, msg.id, m.user_id);
      q.run('UPDATE members SET hidden = 0 WHERE conversation_id = ? AND user_id = ? AND hidden = 1', convId, m.user_id);
      io.to('user:' + m.user_id).emit('message:new', { ...msg });
      emitToConversation(convId, 'receipt', { conversationId: convId, userId: m.user_id, upToSeq: msg.seq, kind: 'delivered', at: now }, m.user_id);
    } else if (msg.kind !== 'system') {
      const prefs = parseJson(m.privacy, DEFAULT_PRIVACY);
      const settings = parseJson(q.get('SELECT settings FROM users WHERE id = ?', m.user_id)?.settings, { notifyMessages: true });
      if (settings.notifyMessages === false) continue;
      if (m.muted_until && m.muted_until > now) continue;
      sendPush(m.user_id, {
        type: 'message',
        title: conv.type === 'group' ? conv.name : (sender ? sender.display_name : 'VYRO'),
        body: conv.type === 'group' ? 'New message in group' : 'New message',
        conversationId: convId,
        tag: 'conv-' + convId,
        url: '/?c=' + convId,
      }).catch(() => {});
    }
  }
}

/* ---------------- calls ---------------- */
function finishCall(callId, status, extra = {}) {
  const call = activeCalls.get(callId);
  if (!call) return null;
  clearTimeout(call.timer);
  activeCalls.delete(callId);
  const now = Date.now();
  q.run('UPDATE calls SET status = ?, ended_at = ? WHERE id = ?', status, now, callId);
  return { ...call, ...extra, status, endedAt: now };
}
function callDuration(callId) {
  const row = q.get('SELECT answered_at FROM calls WHERE id = ?', callId);
  if (!row || !row.answered_at) return 0;
  return Math.max(0, Math.round((Date.now() - row.answered_at) / 1000));
}
function busyFor(userId) {
  for (const c of activeCalls.values()) {
    if ((c.calleeId === userId || c.callerId === userId) && (c.state === 'ringing' || c.state === 'accepted')) return true;
  }
  return false;
}

function registerCallHandlers(socket, userId) {
  socket.on('call:invite', (data = {}, ack) => {
    const reply = (r) => { if (typeof ack === 'function') ack(r); };
    try {
      const { to, conversationId, kind, sdp } = data || {};
      if (!to || to === userId) return reply({ ok: false, code: 'BAD_REQUEST' });
      if (kind !== 'voice' && kind !== 'video') return reply({ ok: false, code: 'BAD_REQUEST' });
      const me = q.get('SELECT * FROM users WHERE id = ?', userId);
      const callee = q.get('SELECT * FROM users WHERE id = ?', to);
      if (!me || !callee) return reply({ ok: false, code: 'NOT_FOUND' });
      if (me.status === 'suspended') return reply({ ok: false, code: 'SUSPENDED' });
      if (callee.status === 'suspended') return reply({ ok: false, code: 'UNAVAILABLE' });
      if (q.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', userId, to, to, userId)) {
        return reply({ ok: false, code: 'BLOCKED' });
      }
      const conv = conversationId ? getConversation(conversationId) : findDirectConversation(userId, to);
      if (!conv || conv.type !== 'direct' || !getMembership(conv.id, userId) || !getMembership(conv.id, to)) {
        return reply({ ok: false, code: 'BAD_CONVERSATION' });
      }
      if (busyFor(to)) {
        const id = 'busy-' + Date.now();
        return reply({ ok: false, code: 'BUSY' });
      }
      if (busyFor(userId)) return reply({ ok: false, code: 'BUSY' });
      const callId = 'call_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      const now = Date.now();
      const offline = !isOnline(to);
      q.run('INSERT INTO calls (id, conversation_id, caller_id, callee_id, kind, status, created_at) VALUES (?,?,?,?,?,?,?)',
        callId, conv.id, userId, to, kind, offline ? 'missed' : 'ringing', now);
      if (offline) {
        sendPush(to, { type: 'missed_call', title: 'Missed call', body: (me.display_name || 'Someone') + ' tried to call you', conversationId: conv.id, tag: 'call-' + callId, url: '/?tab=calls' }).catch(() => {});
        return reply({ ok: false, code: 'OFFLINE', callId });
      }
      const state = { callId, callerId: userId, calleeId: to, kind, conversationId: conv.id, state: 'ringing', timer: null };
      state.timer = setTimeout(() => {
        if (!activeCalls.has(callId) || state.state !== 'ringing') return;
        finishCall(callId, 'missed');
        emitToUser(userId, 'call:ended', { callId, reason: 'no_answer', status: 'missed' });
        emitToUser(to, 'call:ended', { callId, reason: 'missed', status: 'missed' });
        sendPush(to, { type: 'missed_call', title: 'Missed call', body: (me.display_name || 'Someone') + ' called you', conversationId: conv.id, tag: 'call-' + callId, url: '/?tab=calls' }).catch(() => {});
      }, config.callRingMs);
      state.timer.unref?.();
      activeCalls.set(callId, state);
      const from = publicUser(me, to, { online: true });
      io.to('user:' + to).emit('call:incoming', { callId, conversationId: conv.id, from, kind, sdp });
      sendPush(to, { type: 'call', title: 'Incoming ' + kind + ' call', body: (me.display_name || 'Someone') + ' is calling you', conversationId: conv.id, tag: 'call-' + callId, url: '/?call=' + callId }).catch(() => {});
      reply({ ok: true, callId, conversationId: conv.id });
    } catch (e) {
      reply({ ok: false, code: 'ERROR', message: String(e.message || e) });
    }
  });

  socket.on('call:answer', (data = {}, ack) => {
    const reply = (r) => { if (typeof ack === 'function') ack(r); };
    const call = activeCalls.get(data.callId);
    if (!call || call.calleeId !== userId || call.state !== 'ringing') return reply({ ok: false, code: 'NO_CALL' });
    clearTimeout(call.timer);
    call.state = 'accepted';
    call.calleeSocketId = socket.id;
    q.run('UPDATE calls SET status = ?, answered_at = ? WHERE id = ?', 'accepted', Date.now(), call.callId);
    emitToUser(call.callerId, 'call:answered', { callId: call.callId, sdp: data.sdp });
    socket.to('user:' + userId).emit('call:ended', { callId: call.callId, reason: 'answered_elsewhere' });
    reply({ ok: true });
  });

  socket.on('call:reject', (data = {}, ack) => {
    const call = activeCalls.get(data.callId);
    if (call && call.calleeId === userId && call.state === 'ringing') {
      finishCall(call.callId, 'declined');
      emitToUser(call.callerId, 'call:ended', { callId: call.callId, reason: 'declined', status: 'declined' });
      emitToUser(userId, 'call:ended', { callId: call.callId, reason: 'declined', status: 'declined' });
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('call:cancel', (data = {}, ack) => {
    const call = activeCalls.get(data.callId);
    if (call && call.callerId === userId && call.state === 'ringing') {
      finishCall(call.callId, 'cancelled');
      emitToUser(call.calleeId, 'call:ended', { callId: call.callId, reason: 'cancelled', status: 'cancelled' });
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('call:end', (data = {}, ack) => {
    const call = activeCalls.get(data.callId);
    if (call && (call.callerId === userId || call.calleeId === userId)) {
      const duration = callDuration(call.callId);
      const status = call.state === 'accepted' ? 'ended' : (call.callerId === userId ? 'cancelled' : 'declined');
      finishCall(call.callId, status);
      const other = call.callerId === userId ? call.calleeId : call.callerId;
      emitToUser(other, 'call:ended', { callId: call.callId, reason: status === 'ended' ? 'ended' : status, status, duration });
      emitToUser(userId, 'call:ended', { callId: call.callId, reason: status === 'ended' ? 'ended' : status, status, duration });
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('call:ice', (data = {}) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    if (call.callerId !== userId && call.calleeId !== userId) return;
    const other = call.callerId === userId ? call.calleeId : call.callerId;
    emitToUser(other, 'call:ice', { callId: call.callId, candidate: data.candidate, from: userId });
  });
}

function cleanupCallsOnDisconnect(userId) {
  if (isOnline(userId)) return;
  for (const call of [...activeCalls.values()]) {
    if (call.state === 'ringing' && call.callerId === userId) {
      finishCall(call.callId, 'cancelled');
      emitToUser(call.calleeId, 'call:ended', { callId: call.callId, reason: 'cancelled', status: 'cancelled' });
    } else if (call.state === 'ringing' && call.calleeId === userId) {
      finishCall(call.callId, 'missed');
      emitToUser(call.callerId, 'call:ended', { callId: call.callId, reason: 'no_answer', status: 'missed' });
    } else if (call.state === 'accepted' && (call.callerId === userId || call.calleeId === userId)) {
      const duration = callDuration(call.callId);
      finishCall(call.callId, 'ended');
      const other = call.callerId === userId ? call.calleeId : call.callerId;
      emitToUser(other, 'call:ended', { callId: call.callId, reason: 'ended', status: 'ended', duration });
    }
  }
}

/* ---------------- init ---------------- */
export function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: true, credentials: true }, maxHttpBufferSize: 1e6 });

  io.use((socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const s = sessionFromToken(token);
    if (!s) return next(new Error('unauthorized'));
    const user = q.get('SELECT id, status FROM users WHERE id = ?', s.user_id);
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    next();
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    socket.join('user:' + userId);
    let set = socketsByUser.get(userId);
    const wasOffline = !set || set.size === 0;
    if (!set) { set = new Set(); socketsByUser.set(userId, set); }
    set.add(socket.id);
    userBySocket.set(socket.id, userId);
    q.run('UPDATE users SET last_seen_at = ? WHERE id = ?', Date.now(), userId);
    if (wasOffline) broadcastPresence(userId);

    socket.on('presence:query', (data = {}, ack) => {
      const ids = Array.isArray(data.userIds) ? data.userIds.slice(0, 200) : [];
      const list = ids.map((id) => presencePayload(id, userId)).filter(Boolean);
      if (typeof ack === 'function') ack(list);
    });

    socket.on('typing', (data = {}) => {
      const convId = data.conversationId;
      if (!convId || !getMembership(convId, userId)) return;
      const u = q.get('SELECT privacy FROM users WHERE id = ?', userId);
      if (parseJson(u?.privacy, DEFAULT_PRIVACY).showTyping === false) return;
      emitToConversation(convId, 'typing', { conversationId: convId, userId, at: Date.now() }, userId);
    });

    socket.on('read', (data = {}, ack) => {
      const convId = data.conversationId;
      const upToSeq = Number(data.upToSeq) || 0;
      const mem = convId ? getMembership(convId, userId) : null;
      if (!mem) return typeof ack === 'function' && ack({ ok: false });
      const now = Date.now();
      const u = q.get('SELECT privacy FROM users WHERE id = ?', userId);
      const privacy = parseJson(u?.privacy, DEFAULT_PRIVACY);
      if (upToSeq > mem.last_read_seq) {
        q.run('UPDATE members SET last_read_seq = ? WHERE conversation_id = ? AND user_id = ?', upToSeq, convId, userId);
      }
      if (privacy.readReceipts !== false) {
        q.run(
          `UPDATE message_receipts SET read_at = ?, delivered_at = COALESCE(delivered_at, ?)
           WHERE user_id = ? AND read_at IS NULL AND message_id IN
             (SELECT id FROM messages WHERE conversation_id = ? AND seq <= ? AND sender_id != ?)`,
          now, now, userId, convId, upToSeq, userId,
        );
        emitToConversation(convId, 'receipt', { conversationId: convId, userId, upToSeq, kind: 'read', at: now }, userId);
      }
      if (typeof ack === 'function') ack({ ok: true });
    });

    registerCallHandlers(socket, userId);

    socket.on('disconnect', () => {
      const s = socketsByUser.get(userId);
      if (s) { s.delete(socket.id); if (s.size === 0) socketsByUser.delete(userId); }
      userBySocket.delete(socket.id);
      if (!isOnline(userId)) {
        q.run('UPDATE users SET last_seen_at = ? WHERE id = ?', Date.now(), userId);
        cleanupCallsOnDisconnect(userId);
        broadcastPresence(userId);
      }
    });
  });

  return io;
}

export function getActiveCallCount() {
  return activeCalls.size;
}
