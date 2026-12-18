// VYRO backend API + realtime integration tests.
// Each run starts a real server process on a temporary data directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { io as ioClient } from 'socket.io-client';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4400 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyro-test-'));
let proc, db;

const b64 = (n) => crypto.randomBytes(n).toString('base64');
const hex = (n) => crypto.randomBytes(n).toString('hex');
function makeKeys() {
  return {
    publicKey: b64(32), encPrivateKey: b64(80), nonce: b64(24), kdfSalt: hex(16),
    encPrivateKeyRecovery: b64(80), recoveryNonce: b64(24), recoverySalt: hex(16), recoveryCodeHash: b64(32),
  };
}

async function api(method, p, token, body, raw = false) {
  const isForm = body instanceof FormData;
  const r = await fetch(BASE + p, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  if (raw) return { status: r.status, res: r };
  let json = null;
  try { json = await r.json(); } catch { /* non-json */ }
  return { status: r.status, json, res: r };
}

const state = {};

async function register(username, displayName = username) {
  const keys = makeKeys();
  const r = await api('POST', '/api/auth/register', null, { username, password: 'Password123!', displayName, keys });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return { ...r.json, keys, password: 'Password123!' };
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const s = ioClient(BASE, { auth: { token }, transports: ['websocket'], reconnection: false });
    const t = setTimeout(() => reject(new Error('socket connect timeout')), 5000);
    s.on('connect', () => { clearTimeout(t); resolve(s); });
    s.on('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
}
function waitFor(socket, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for ' + event)), timeout);
    socket.once(event, (d) => { clearTimeout(t); resolve(d); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, LOG_REQUESTS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) break;
    } catch { /* not up yet */ }
    await sleep(100);
    if (i === 59) throw new Error('server did not start: ' + log);
  }
  db = new DatabaseSync(path.join(dataDir, 'vyro.db'));
  db.exec('PRAGMA busy_timeout = 5000');
});

after(async () => {
  try { db?.close(); } catch { /* ignore */ }
  try { proc?.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(150);
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('config, health and username validation', async () => {
  const cfg = await api('GET', '/api/config');
  assert.equal(cfg.status, 200);
  assert.ok(Array.isArray(cfg.json.iceServers));
  assert.ok(cfg.json.vapidPublicKey);
  assert.ok(cfg.json.languages.en);
  assert.equal((await api('GET', '/api/auth/check-username?u=ab')).json.available, false);
  assert.equal((await api('GET', '/api/auth/check-username?u=admin')).json.available, false);
  const ok = await api('GET', '/api/auth/check-username?u=Alice.One');
  assert.equal(ok.json.available, true);
});

test('registration rules and duplicate usernames', async () => {
  state.alice = await register('alice', 'Alice');
  assert.equal(state.alice.user.username, 'alice');
  assert.equal(state.alice.user.role, 'user');
  assert.equal((await api('GET', '/api/auth/check-username?u=alice')).json.available, false);
  const dup = await api('POST', '/api/auth/register', null, { username: 'ALICE', password: 'Password123!', displayName: 'Fake', keys: makeKeys() });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error, 'USERNAME_TAKEN');
  const badName = await api('POST', '/api/auth/register', null, { username: 'x', password: 'Password123!', displayName: 'X', keys: makeKeys() });
  assert.equal(badName.status, 400);
  const weak = await api('POST', '/api/auth/register', null, { username: 'weakpw', password: 'short', displayName: 'X', keys: makeKeys() });
  assert.equal(weak.status, 400);
  const noKeys = await api('POST', '/api/auth/register', null, { username: 'nokeys', password: 'Password123!', displayName: 'X', keys: {} });
  assert.equal(noKeys.status, 400);
  state.bob = await register('bob', 'Bob');
  state.carol = await register('carol', 'Carol');
});

test('login, sessions and authentication protection', async () => {
  const wrong = await api('POST', '/api/auth/login', null, { username: 'alice', password: 'nope-nope' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.error, 'INVALID_CREDENTIALS');
  const login = await api('POST', '/api/auth/login', null, { username: 'alice', password: 'Password123!', device: 'test-phone' });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);
  assert.ok(login.json.keys.encPrivateKey);
  assert.ok(login.json.keys.kdfSalt);
  assert.equal(login.json.keys.recoveryCodeHash, undefined);
  assert.equal((await api('GET', '/api/conversations')).status, 401);
  assert.equal((await api('GET', '/api/conversations', 'garbage-token')).status, 401);
  const sessions = await api('GET', '/api/me/sessions', login.json.token);
  assert.equal(sessions.json.sessions.length, 2);
  const other = sessions.json.sessions.find((s) => !s.current);
  await api('DELETE', '/api/me/sessions/' + other.id, login.json.token);
  assert.equal((await api('GET', '/api/me', state.alice.token)).status, 401, 'revoked device token stops working');
  assert.equal((await api('GET', '/api/me', login.json.token)).status, 200, 'current session stays valid');
  state.alice.token = login.json.token;
  // logout revokes the session
  const tmpLogin = await api('POST', '/api/auth/login', null, { username: 'bob', password: 'Password123!' });
  assert.equal((await api('POST', '/api/auth/logout', tmpLogin.json.token)).status, 200);
  assert.equal((await api('GET', '/api/me', tmpLogin.json.token)).status, 401);
});

test('discover users and never expose private fields', async () => {
  const r = await api('GET', '/api/users/search?q=bo', state.alice.token);
  assert.equal(r.status, 200);
  assert.ok(r.json.users.some((u) => u.username === 'bob'));
  for (const u of r.json.users) {
    for (const forbidden of ['password_hash', 'password_salt', 'enc_private_key', 'recovery_hash', 'kdf_salt', 'token']) {
      assert.equal(u[forbidden], undefined);
    }
  }
  assert.ok(!r.json.users.some((u) => u.username === 'alice'), 'search must exclude self');
  const prof = await api('GET', '/api/users/' + state.bob.user.id, state.alice.token);
  assert.equal(prof.json.user.username, 'bob');
  assert.equal(prof.json.user.encPrivateKey, undefined);
});

test('profile editing and privacy controls', async () => {
  const upd = await api('PATCH', '/api/me', state.alice.token, { displayName: 'Alice A.', bio: 'Hello there' });
  assert.equal(upd.json.user.displayName, 'Alice A.');
  assert.equal(upd.json.user.bio, 'Hello there');
  // before any conversation exists, bob sees lastSeen only under "contacts" privacy when they share a chat
  const priv = await api('PATCH', '/api/me/privacy', state.alice.token, { lastSeen: 'nobody' });
  assert.equal(priv.json.user.privacy.lastSeen, 'nobody');
  const p1 = await api('GET', '/api/users/' + state.alice.user.id, state.bob.token);
  assert.equal(p1.json.user.lastSeen, undefined);
  await api('PATCH', '/api/me/privacy', state.alice.token, { lastSeen: 'everyone' });
  const p2 = await api('GET', '/api/users/' + state.alice.user.id, state.bob.token);
  assert.ok('lastSeen' in p2.json.user);
  const bad = await api('PATCH', '/api/me/privacy', state.alice.token, { lastSeen: 'aliens' });
  assert.equal(bad.status, 400);
});

test('direct conversation, realtime delivery, receipts, typing and presence', async () => {
  const conv = await api('POST', '/api/conversations/direct', state.alice.token, { userId: state.bob.user.id });
  assert.equal(conv.status, 200);
  state.dm = conv.json.conversation;
  assert.equal(state.dm.type, 'direct');
  assert.equal(state.dm.members.length, 2);
  // idempotent: asking again returns the same chat
  const again = await api('POST', '/api/conversations/direct', state.alice.token, { userId: state.bob.user.id });
  assert.equal(again.json.conversation.id, state.dm.id);

  const sa = await connect(state.alice.token);
  const sb = await connect(state.bob.token);
  state.sa = sa; state.sb = sb;
  await sleep(150);

  const presence = await new Promise((resolve) => sa.emit('presence:query', { userIds: [state.bob.user.id] }, resolve));
  assert.equal(presence[0].online, true);

  const typingP = waitFor(sb, 'typing');
  sa.emit('typing', { conversationId: state.dm.id });
  const typing = await typingP;
  assert.equal(typing.userId, state.alice.user.id);

  const newP = waitFor(sb, 'message:new');
  const deliveredP = waitFor(sa, 'receipt');
  const sent = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.alice.token, { kind: 'text', cipher: b64(48), nonce: b64(24) });
  assert.equal(sent.status, 201);
  state.msg1 = sent.json.message;
  const got = await newP;
  assert.equal(got.id, state.msg1.id);
  assert.equal(got.cipher, state.msg1.cipher, 'server must relay ciphertext unchanged');
  const delivered = await deliveredP;
  assert.equal(delivered.kind, 'delivered');
  assert.equal(delivered.userId, state.bob.user.id);

  const readP = waitFor(sa, 'receipt');
  await new Promise((resolve) => sb.emit('read', { conversationId: state.dm.id, upToSeq: got.seq }, resolve));
  const read = await readP;
  assert.equal(read.kind, 'read');
  assert.equal(read.userId, state.bob.user.id);

  const hist = await api('GET', `/api/conversations/${state.dm.id}/messages`, state.bob.token);
  assert.equal(hist.status, 200);
  const m = hist.json.messages.find((x) => x.id === state.msg1.id);
  assert.equal(m.cipher, state.msg1.cipher);
  assert.ok(m.deliveredBy.includes(state.bob.user.id));
  assert.ok(m.readBy.includes(state.bob.user.id));
  const forAlice = await api('GET', `/api/conversations/${state.dm.id}/messages`, state.alice.token);
  assert.equal(forAlice.json.messages.find((x) => x.id === state.msg1.id).readBy.includes(state.bob.user.id), true);

  // non-member cannot read the chat
  const intruder = await api('GET', `/api/conversations/${state.dm.id}/messages`, state.carol.token);
  assert.equal(intruder.status, 403);
  const intrudeSend = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.carol.token, { kind: 'text', cipher: b64(48), nonce: b64(24) });
  assert.equal(intrudeSend.status, 403);
});

test('edit, delete, reactions, read receipts privacy and blocking', async () => {
  const edited = await api('PATCH', `/api/messages/${state.msg1.id}`, state.alice.token, { cipher: b64(60), nonce: b64(24) });
  assert.equal(edited.status, 200);
  assert.ok(edited.json.message.editedAt);
  const notMine = await api('PATCH', `/api/messages/${state.msg1.id}`, state.bob.token, { cipher: b64(60), nonce: b64(24) });
  assert.equal(notMine.status, 403);

  const reactP = waitFor(state.sa, 'message:reaction');
  const react = await api('POST', `/api/messages/${state.msg1.id}/reactions`, state.bob.token, { emoji: '🔥' });
  assert.equal(react.status, 200);
  assert.equal(react.json.reactions.length, 1);
  const ev = await reactP;
  assert.equal(ev.reactions[0].emoji, '🔥');
  await api('POST', `/api/messages/${state.msg1.id}/reactions`, state.bob.token, { emoji: '🔥' });
  assert.equal((await api('POST', `/api/messages/${state.msg1.id}/reactions`, state.bob.token, { emoji: 'x'.repeat(30) })).status, 400);

  // Bob turns off read receipts: Alice must not get a read receipt
  await api('PATCH', '/api/me/privacy', state.bob.token, { readReceipts: false });
  const sent2 = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.alice.token, { kind: 'text', cipher: b64(48), nonce: b64(24) });
  let gotRead = null;
  state.sa.on('receipt', (r) => { if (r.kind === 'read' && r.upToSeq >= sent2.json.message.seq) gotRead = r; });
  await new Promise((resolve) => state.sb.emit('read', { conversationId: state.dm.id, upToSeq: sent2.json.message.seq }, resolve));
  await sleep(200);
  assert.equal(gotRead, null, 'no read receipt when receipts are off');
  const bobList = await api('GET', '/api/conversations', state.bob.token);
  assert.equal(bobList.json.conversations.find((c) => c.id === state.dm.id).unread, 0);
  await api('PATCH', '/api/me/privacy', state.bob.token, { readReceipts: true });

  // Blocking stops messages and reports are accepted
  assert.equal((await api('POST', '/api/users/blocks', state.bob.token, { userId: state.alice.user.id })).status, 200);
  const blocked = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.alice.token, { kind: 'text', cipher: b64(48), nonce: b64(24) });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error, 'BLOCKED');
  const blockList = await api('GET', '/api/users/blocks/list', state.bob.token);
  assert.equal(blockList.json.users[0].username, 'alice');
  await api('DELETE', `/api/users/blocks/${state.alice.user.id}`, state.bob.token);
  assert.equal((await api('POST', `/api/conversations/${state.dm.id}/messages`, state.alice.token, { kind: 'text', cipher: b64(48), nonce: b64(24) })).status, 201);

  // Delete message wipes content for everyone
  const delP = waitFor(state.sb, 'message:updated');
  const del = await api('DELETE', `/api/messages/${sent2.json.message.id}`, state.alice.token);
  assert.equal(del.status, 200);
  assert.equal(del.json.message.cipher, null);
  assert.ok(del.json.message.deletedAt);
  const delEv = await delP;
  assert.equal(delEv.message.cipher, null);
  const hist = await api('GET', `/api/conversations/${state.dm.id}/messages`, state.bob.token);
  assert.equal(hist.json.messages.find((x) => x.id === sent2.json.message.id).cipher, null);
});

test('attachments: upload, access control and deletion', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([crypto.randomBytes(2048)], { type: 'application/octet-stream' }), 'note.bin');
  fd.append('conversationId', state.dm.id);
  fd.append('kind', 'file');
  fd.append('name', 'secret.bin');
  fd.append('mime', 'application/octet-stream');
  fd.append('encrypted', '1');
  const up = await api('POST', '/api/attachments', state.alice.token, fd);
  assert.equal(up.status, 201, JSON.stringify(up.json));
  assert.equal(up.json.size, 2048);
  const dl = await api('GET', '/api/attachments/' + up.json.id, state.bob.token, null, true);
  assert.equal(dl.status, 200);
  assert.equal((await dl.res.arrayBuffer()).byteLength, 2048);
  assert.equal(dl.res.headers.get('content-type'), 'application/octet-stream');
  assert.equal(dl.res.headers.get('x-content-type-options'), 'nosniff');
  const outsider = await api('GET', '/api/attachments/' + up.json.id, state.carol.token, null, true);
  assert.equal(outsider.status, 403);
  assert.equal((await api('GET', '/api/attachments/' + up.json.id, null)).status, 401);

  const msg = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.alice.token, { kind: 'media', cipher: b64(80), nonce: b64(24), attachmentIds: [up.json.id] });
  assert.equal(msg.status, 201);
  assert.equal(msg.json.message.attachments.length, 1);
  // deleting the message removes the stored file
  await api('DELETE', `/api/messages/${msg.json.message.id}`, state.alice.token);
  const gone = await api('GET', '/api/attachments/' + up.json.id, state.alice.token, null, true);
  assert.equal(gone.status, 404);
  // attachments of another conversation cannot be attached to this one
  const fd2 = new FormData();
  fd2.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
  fd2.append('conversationId', state.dm.id); fd2.append('kind', 'file');
  const up2 = await api('POST', '/api/attachments', state.alice.token, fd2);
  const cross = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.carol.token, { kind: 'media', cipher: b64(80), nonce: b64(24), attachmentIds: [up2.json.id] });
  assert.equal(cross.status, 403);
});

test('groups: creation, roles, membership, invites and leaving', async () => {
  // By default only contacts can be added to groups. Carol opens her account to everyone.
  await api('PATCH', '/api/me/privacy', state.carol.token, { addToGroups: 'everyone' });
  const g = await api('POST', '/api/conversations/group', state.alice.token, { name: 'Design Team', description: 'Sprint chat', memberIds: [state.bob.user.id] });
  assert.equal(g.status, 201, JSON.stringify(g.json));
  state.group = g.json.conversation;
  assert.equal(state.group.type, 'group');
  assert.equal(state.group.myRole, 'admin');
  assert.equal(state.group.memberCount, 2);

  const sys = await api('GET', `/api/conversations/${state.group.id}/messages`, state.bob.token);
  assert.equal(sys.json.messages[0].kind, 'system');
  // only admins add members
  const notAdmin = await api('POST', `/api/conversations/${state.group.id}/members`, state.bob.token, { userIds: [state.carol.user.id] });
  assert.equal(notAdmin.status, 403);
  const addedP = waitFor(state.sb, 'message:new');
  const add = await api('POST', `/api/conversations/${state.group.id}/members`, state.alice.token, { userIds: [state.carol.user.id] });
  assert.equal(add.status, 200);
  assert.equal(add.json.conversation.memberCount, 3);
  await addedP;
  // new member cannot read messages from before joining
  const carolHist = await api('GET', `/api/conversations/${state.group.id}/messages`, state.carol.token);
  assert.ok(carolHist.json.messages.every((m) => m.kind === 'system'));

  // group message with key envelopes reaches everyone
  const newP = waitFor(state.sb, 'message:new');
  const envelopes = [{ userId: state.alice.user.id, key: b64(48) }, { userId: state.bob.user.id, key: b64(48) }, { userId: state.carol.user.id, key: b64(48) }];
  const gm = await api('POST', `/api/conversations/${state.group.id}/messages`, state.alice.token, { kind: 'text', cipher: b64(96), nonce: b64(24), envelopes });
  assert.equal(gm.status, 201);
  const ev = await newP;
  assert.equal(ev.envelopes.length, 3);

  // promote, demote and protect last admin
  assert.equal((await api('PATCH', `/api/conversations/${state.group.id}/members/${state.bob.user.id}`, state.alice.token, { role: 'admin' })).status, 200);
  assert.equal((await api('PATCH', `/api/conversations/${state.group.id}/members/${state.alice.user.id}`, state.alice.token, { role: 'member' })).status, 200);
  const lastAdmin = await api('PATCH', `/api/conversations/${state.group.id}/members/${state.bob.user.id}`, state.bob.token, { role: 'member' });
  assert.equal(lastAdmin.status, 400);
  assert.equal(lastAdmin.json.error, 'LAST_ADMIN');

  // invite link: only admins, join by token
  assert.equal((await api('POST', `/api/conversations/${state.group.id}/invite`, state.carol.token, { enabled: true })).status, 403);
  const inv = await api('POST', `/api/conversations/${state.group.id}/invite`, state.bob.token, { enabled: true });
  assert.equal(inv.json.enabled, true);
  const token = inv.json.inviteToken;
  const preview = await api('GET', '/api/invites/' + token, state.carol.token);
  assert.equal(preview.status, 200);
  const joined = await api('POST', '/api/invites/' + token + '/join', state.alice.token);
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.equal(joined.json.conversation.memberCount, 3, 'already a member joins idempotently');
  await api('POST', `/api/conversations/${state.group.id}/invite`, state.bob.token, { enabled: false });
  assert.equal((await api('POST', '/api/invites/' + token + '/join', state.carol.token)).status, 404);

  // Carol leaves; Bob removes nobody else; Alice re-joins? (Alice is still a member)
  await api('DELETE', `/api/conversations/${state.group.id}/members/${state.carol.user.id}`, state.carol.token);
  assert.equal((await api('GET', `/api/conversations/${state.group.id}/messages`, state.carol.token)).status, 403);
});

test('pinning, archiving, muting and chat deletion', async () => {
  const pin = await api('PATCH', `/api/conversations/${state.dm.id}/me`, state.alice.token, { pinned: true, archived: true, mutedUntil: Date.now() + 60000 });
  assert.equal(pin.json.conversation.pinned, true);
  assert.equal(pin.json.conversation.archived, true);
  assert.ok(pin.json.conversation.mutedUntil > Date.now());
  const list = await api('GET', '/api/conversations', state.alice.token);
  assert.ok(list.json.conversations.find((c) => c.id === state.dm.id).archived);
  // deleting a direct chat hides it for Alice only, until a new message arrives
  await api('DELETE', `/api/conversations/${state.dm.id}`, state.alice.token);
  assert.ok(!(await api('GET', '/api/conversations', state.alice.token)).json.conversations.some((c) => c.id === state.dm.id));
  assert.ok((await api('GET', '/api/conversations', state.bob.token)).json.conversations.some((c) => c.id === state.dm.id));
  const fresh = await api('POST', `/api/conversations/${state.dm.id}/messages`, state.bob.token, { kind: 'text', cipher: b64(48), nonce: b64(24) });
  assert.equal(fresh.status, 201);
  const back = (await api('GET', '/api/conversations', state.alice.token)).json.conversations.find((c) => c.id === state.dm.id);
  assert.ok(back, 'new message brings the chat back');
  assert.equal(back.unread, 1);
  const hist = await api('GET', `/api/conversations/${state.dm.id}/messages`, state.alice.token);
  assert.equal(hist.json.messages.length, 1, 'messages from before deletion stay hidden');
});

test('status: create, privacy, viewers, mute and expiry', async () => {
  const text = await api('POST', '/api/statuses', state.alice.token, { kind: 'text', text: 'Hello VYRO', bg: 'violet' });
  assert.equal(text.status, 201, JSON.stringify(text.json));
  const stId = text.json.status.id;
  // Bob shares a chat with Alice, so he sees a "contacts" status; Carol does not
  const bobView = await api('GET', '/api/statuses', state.bob.token);
  assert.ok(bobView.json.others.some((o) => o.user.username === 'alice'));
  const carolView = await api('GET', '/api/statuses', state.carol.token);
  assert.ok(!carolView.json.others.some((o) => o.user.username === 'alice'));
  assert.equal((await api('POST', `/api/statuses/${stId}/view`, state.carol.token)).status, 404);
  const viewEvP = waitFor(state.sa, 'status:view');
  assert.equal((await api('POST', `/api/statuses/${stId}/view`, state.bob.token)).status, 200);
  const viewEv = await viewEvP;
  assert.equal(viewEv.viewer.username, 'bob');
  const viewers = await api('GET', `/api/statuses/${stId}/viewers`, state.alice.token);
  assert.equal(viewers.json.viewers.length, 1);
  assert.equal((await api('GET', `/api/statuses/${stId}/viewers`, state.bob.token)).status, 403);
  // mute + unmute
  const muted = await api('POST', '/api/statuses/mute', state.bob.token, { userId: state.alice.user.id, muted: true });
  assert.equal(muted.json.muted, true);
  assert.ok(!(await api('GET', '/api/statuses', state.bob.token)).json.others.some((o) => o.user.username === 'alice'));
  await api('POST', '/api/statuses/mute', state.bob.token, { userId: state.alice.user.id, muted: false });
  // expiry: move expires_at into the past
  db.prepare('UPDATE statuses SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, stId);
  assert.ok(!(await api('GET', '/api/statuses', state.bob.token)).json.others.some((o) => o.user.username === 'alice'));
  // image status with access control
  const fd = new FormData();
  fd.append('file', new Blob([crypto.randomBytes(512)], { type: 'image/png' }), 'pic.png');
  fd.append('purpose', 'status'); fd.append('mime', 'image/png'); fd.append('name', 'pic.png');
  const up = await api('POST', '/api/attachments', state.alice.token, fd);
  assert.equal(up.status, 201, JSON.stringify(up.json));
  const st2 = await api('POST', '/api/statuses', state.alice.token, { kind: 'image', attachmentId: up.json.id, caption: 'Photo' });
  assert.equal(st2.status, 201);
  const imgBob = await api('GET', up.json.url, state.bob.token, null, true);
  assert.equal(imgBob.status, 200);
  assert.equal(imgBob.res.headers.get('content-type'), 'image/png');
  assert.equal((await api('GET', up.json.url, state.carol.token, null, true)).status, 403);
  const delSt = await api('DELETE', `/api/statuses/${st2.json.status.id}`, state.alice.token);
  assert.equal(delSt.status, 200);
  assert.equal((await api('GET', up.json.url, state.alice.token, null, true)).status, 404);
});

test('calls: history, signalling validation and missed-call flow', async () => {
  const sc = await connect(state.carol.token);
  state.sc = sc;
  // cannot call a user outside a direct conversation
  const bad = await new Promise((resolve) => state.sa.emit('call:invite', { to: state.carol.user.id, kind: 'voice', sdp: 'x' }, resolve));
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'BAD_CONVERSATION');

  const incomingP = waitFor(state.sb, 'call:incoming');
  const inv = await new Promise((resolve) => state.sa.emit('call:invite', { to: state.bob.user.id, conversationId: state.dm.id, kind: 'voice', sdp: 'v=0 fake-offer' }, resolve));
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const incoming = await incomingP;
  assert.equal(incoming.callId, inv.callId);
  assert.equal(incoming.from.username, 'alice');
  assert.equal(incoming.sdp, 'v=0 fake-offer');
  // busy while ringing
  const busy = await new Promise((resolve) => state.sa.emit('call:invite', { to: state.bob.user.id, conversationId: state.dm.id, kind: 'voice', sdp: 'x' }, resolve));
  assert.equal(busy.ok, false);
  assert.equal(busy.code, 'BUSY');

  const answeredP = waitFor(state.sa, 'call:answered');
  const ans = await new Promise((resolve) => state.sb.emit('call:answer', { callId: inv.callId, sdp: 'v=0 fake-answer' }, resolve));
  assert.equal(ans.ok, true);
  const answered = await answeredP;
  assert.equal(answered.sdp, 'v=0 fake-answer');

  const iceP = waitFor(state.sb, 'call:ice');
  state.sa.emit('call:ice', { callId: inv.callId, candidate: { candidate: 'candidate:1 1 UDP 1 127.0.0.1 9 typ host' } });
  const ice = await iceP;
  assert.equal(ice.candidate.candidate.includes('candidate:1'), true);

  const endedP = waitFor(state.sb, 'call:ended');
  await new Promise((resolve) => state.sa.emit('call:end', { callId: inv.callId }, resolve));
  const ended = await endedP;
  assert.equal(ended.status, 'ended');

  // declined and cancelled calls
  const incoming2 = waitFor(state.sb, 'call:incoming');
  const inv2 = await new Promise((resolve) => state.sa.emit('call:invite', { to: state.bob.user.id, conversationId: state.dm.id, kind: 'video', sdp: 'o2' }, resolve));
  await incoming2;
  const declinedP = waitFor(state.sa, 'call:ended');
  state.sb.emit('call:reject', { callId: inv2.callId });
  assert.equal((await declinedP).status, 'declined');

  const history = await api('GET', '/api/calls', state.alice.token);
  assert.equal(history.status, 200);
  const first = history.json.calls.find((c) => c.id === inv.callId);
  assert.equal(first.direction, 'outgoing');
  assert.equal(first.status, 'ended');
  assert.ok(first.duration >= 0);
  assert.equal(history.json.calls.find((c) => c.id === inv2.callId).status, 'declined');
  const bobHistory = await api('GET', '/api/calls', state.bob.token);
  assert.equal(bobHistory.json.calls.find((c) => c.id === inv.callId).direction, 'incoming');
});

test('reports and admin RBAC', async () => {
  const rep = await api('POST', '/api/users/reports', state.bob.token, { targetUserId: state.carol.user.id, reason: 'spam', details: 'Sends ads' });
  assert.equal(rep.status, 201);
  assert.equal((await api('POST', '/api/users/reports', state.bob.token, { targetUserId: state.bob.user.id, reason: 'spam' })).status, 400);
  assert.equal((await api('POST', '/api/users/reports', state.bob.token, { targetUserId: state.carol.user.id, reason: 'nonsense' })).status, 400);

  // normal users have no admin access
  assert.equal((await api('GET', '/api/admin/stats', state.alice.token)).status, 403);
  assert.equal((await api('GET', '/api/admin/reports', state.alice.token)).status, 403);
  assert.equal((await api('PATCH', '/api/admin/reports/' + rep.json.id, state.alice.token, { status: 'resolved' })).status, 403);

  // promote Alice to admin directly in the database (same as the make-admin script)
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(state.alice.user.id);
  const stats = await api('GET', '/api/admin/stats', state.alice.token);
  assert.equal(stats.status, 200);
  assert.ok(stats.json.users.total >= 3);
  assert.ok(stats.json.messages.total >= 1);
  const reports = await api('GET', '/api/admin/reports?status=open', state.alice.token);
  assert.ok(reports.json.reports.length >= 1);
  const first = reports.json.reports[0];
  assert.equal(first.reporter.username, 'bob');
  assert.equal(first.target.username, 'carol');
  // admin views never include message content
  assert.equal(first.cipher, undefined);
  assert.equal(JSON.stringify(reports.json).includes('"cipher"'), false);
  const resolved = await api('PATCH', '/api/admin/reports/' + rep.json.id, state.alice.token, { status: 'resolved', note: 'Warned user' });
  assert.equal(resolved.status, 200);

  // suspend Carol -> sessions revoked, login works but actions are blocked
  const sus = await api('POST', '/api/admin/users/' + state.carol.user.id + '/suspend', state.alice.token, { suspend: true, reason: 'Spam' });
  assert.equal(sus.status, 200);
  assert.equal((await api('GET', '/api/me', state.carol.token)).status, 401);
  const relog = await api('POST', '/api/auth/login', null, { username: 'carol', password: 'Password123!' });
  assert.equal(relog.json.user.status, 'suspended');
  const carolConv = await api('POST', '/api/conversations/direct', relog.json.token, { userId: state.bob.user.id });
  assert.equal(carolConv.status, 403);
  // moderator cannot suspend an admin
  db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(state.bob.user.id);
  db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(state.carol.user.id);
  const modOnAdmin = await api('POST', '/api/admin/users/' + state.alice.user.id + '/suspend', state.bob.token, { suspend: true });
  assert.equal(modOnAdmin.status, 403);
  assert.equal((await api('POST', '/api/admin/users/' + state.carol.user.id + '/role', state.bob.token, { role: 'admin' })).status, 403);
  await api('POST', '/api/admin/users/' + state.carol.user.id + '/suspend', state.alice.token, { suspend: false });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(state.alice.user.id);
  const actions = await api('GET', '/api/admin/actions', state.alice.token);
  assert.ok(actions.json.actions.some((a) => a.action === 'user:suspend'));
});

test('translation is explicit and returns detected language', async () => {
  const t = await api('POST', '/api/translate', state.alice.token, { text: 'Hello world, how are you?', target: 'es' });
  assert.ok([200].includes(t.status), JSON.stringify(t.json));
  if (t.status === 200) {
    assert.equal(t.json.detected, 'en');
    assert.ok(/hola/i.test(t.json.translated));
  }
  assert.equal((await api('POST', '/api/translate', state.alice.token, { text: 'hi', target: 'xx-nope' })).status, 400);
  assert.equal((await api('POST', '/api/translate', null, { text: 'hi', target: 'es' })).status, 401);
  assert.equal((await api('POST', '/api/translate', state.alice.token, { text: '', target: 'es' })).status, 400);
});

test('password change, recovery code and account deletion', async () => {
  const bcrypt = state.bob.password;
  const chErr = await api('POST', '/api/me/password', state.bob.token, { currentPassword: 'wrong', newPassword: 'NewPassword123!', keys: { encPrivateKey: b64(80), nonce: b64(24), kdfSalt: hex(16) } });
  assert.equal(chErr.status, 401);
  const ch = await api('POST', '/api/me/password', state.bob.token, { currentPassword: bcrypt, newPassword: 'NewPassword123!', keys: { encPrivateKey: b64(80), nonce: b64(24), kdfSalt: hex(16) } });
  assert.equal(ch.status, 200);
  assert.equal((await api('POST', '/api/auth/login', null, { username: 'bob', password: bcrypt })).status, 401);
  const login2 = await api('POST', '/api/auth/login', null, { username: 'bob', password: 'NewPassword123!' });
  assert.equal(login2.status, 200);

  // recovery: wrong code fails, correct code returns the recovery-wrapped key and resets
  const bad = await api('POST', '/api/auth/recover/begin', null, { username: 'bob', codeHash: b64(32) });
  assert.equal(bad.status, 401);
  const begin = await api('POST', '/api/auth/recover/begin', null, { username: 'bob', codeHash: state.bob.keys.recoveryCodeHash });
  assert.equal(begin.status, 200);
  assert.equal(begin.json.wrappedKey, state.bob.keys.encPrivateKeyRecovery);
  const newKeys = makeKeys();
  newKeys.publicKey = state.bob.keys.publicKey;
  const comp = await api('POST', '/api/auth/recover/complete', null, { username: 'bob', codeHash: state.bob.keys.recoveryCodeHash, password: 'Recovered123!', keys: newKeys });
  assert.equal(comp.status, 200, JSON.stringify(comp.json));
  assert.equal((await api('GET', '/api/me', state.bob.token)).status, 401, 'old sessions revoked after recovery');
  assert.equal((await api('POST', '/api/auth/login', null, { username: 'bob', password: 'Recovered123!' })).status, 200);

  // account deletion: wrong password rejected, then removed and login fails
  const carolToken = (await api('POST', '/api/auth/login', null, { username: 'carol', password: 'Password123!' })).json.token;
  assert.equal((await api('DELETE', '/api/me', carolToken, { password: 'nope' })).status, 401);
  const del = await api('DELETE', '/api/me', carolToken, { password: 'Password123!' });
  assert.equal(del.status, 200);
  assert.equal((await api('GET', '/api/me', carolToken)).status, 401);
  assert.equal((await api('POST', '/api/auth/login', null, { username: 'carol', password: 'Password123!' })).status, 401);
  assert.equal((await api('GET', '/api/users/search?q=carol', state.alice.token)).json.users.length, 0);
});

test('unauthenticated socket connections are rejected', async () => {
  await assert.rejects(() => connect('not-a-real-token'));
});

test.after(async () => {
  for (const k of ['sa', 'sb', 'sc']) { try { state[k]?.disconnect(); } catch { /* ignore */ } }
});
