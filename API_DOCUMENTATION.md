# VYRO — API Documentation

Base URL: the server origin (default `http://localhost:3000`). All request and response bodies are JSON unless noted. Authentication uses `Authorization: Bearer <token>` where the token comes from register / login / recover. Errors use a consistent body:

```json
{ "error": "ERROR_CODE", "message": "Human readable text." }
```

or `{ "error": "NOT_FOUND", "message": "..." }`. Common statuses: `400` validation, `401` unauthenticated, `403` forbidden/suspended/blocked, `404` not found, `409` conflict, `413` too large, `415` bad media type, `429` rate limited (with `Retry-After`), `502` translation upstream failure. Rate limits below are per user (or IP before login), in-memory.

## Public

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | `{ok:true, time}` |
| GET | `/api/config` | `{iceServers, vapidPublicKey, maxUploadBytes (30 MB), maxAvatarBytes (5 MB), languages, version}` |
| GET | `/api/manifest.webmanifest`, `/sw.js`, `/icons/*`, `/logo.svg` | PWA assets served from `client/dist` |
| GET | `/api/avatars/:file` | Public avatar image (random filename, image MIME, `nosniff`, cache 1 day) |

## Auth

| Method | Path | Body | Result / notes |
| --- | --- | --- | --- |
| GET | `/api/auth/check-username?u=<name>` | — | `{available, reason}`. Rate: 120/min |
| POST | `/api/auth/register` | `{username, displayName, password, device?, keys:{publicKey, kdfSalt, encPrivateKey, nonce, recoverySalt, recoveryNonce, encPrivateKeyRecovery, recoveryCodeHash}}` | `201 {token, user, keys:{encPrivateKey, nonce, kdfSalt}}`. Username regex `^[a-z0-9_.]{3,20}$`, password 8–128 chars. Rate: 10 / 10 min |
| POST | `/api/auth/login` | `{username, password, device?}` | `{token, user, keys}` or `401 INVALID_CREDENTIALS`. Rate: 20 / 10 min |
| POST | `/api/auth/recover/begin` | `{username, codeHash}` | `{wrappedKey, nonce, salt, publicKey}` for the recovery-wrapped private key. Rate: 15 / 15 min |
| POST | `/api/auth/recover/complete` | `{username, codeHash, password, keys:{...withRecovery fields, publicKey}}` | Verifies the recovery code hash, requires the same `publicKey`, stores new password hash and re-wrapped keys, deletes all sessions, returns `{token, user, keys}`. Rate: 15 / 15 min |
| POST | `/api/auth/logout` | — (auth) | Deletes the current session. `{ok:true}` |

`user` is the private account view: `{id, username, displayName, bio, avatar, publicKey, role?, lastSeen, status, privacy, settings}`.

## Current user (`/api/me`, auth required)

| Method | Path | Body / notes |
| --- | --- | --- |
| GET | `/api/me` | `{user}` (private view, fresh from DB) |
| GET | `/api/me/keys` | Wrapped key bundle for re-unlocking on this device |
| PATCH | `/api/me` | `{displayName?, bio?, avatar?}` (display name 1–40, bio ≤200; `avatar:null` removes) |
| POST | `/api/me/avatar` | multipart `file` image/jpeg\|png\|webp\|gif ≤ 5 MB → `{user}`. Rate: 20/min |
| PATCH | `/api/me/privacy` | `{lastSeen?, readReceipts?, statusPrivacy?, addToGroups?, showTyping?}` |
| PATCH | `/api/me/settings` | `{theme?, language?, autoTranslate?, notifyMessages?, notifyCalls?, notifyStatus?}` |
| POST | `/api/me/password` | `{currentPassword, newPassword, keys:{encPrivateKey, nonce, kdfSalt}}`; re-wrapped key replaces the old; other sessions deleted. Rate: 10 / 15 min |
| GET | `/api/me/sessions` | `{sessions:[{id, device, createdAt, lastActiveAt, current}]}` |
| DELETE | `/api/me/sessions/:id` | Revoke one session |
| DELETE | `/api/me/sessions` | Revoke all other sessions |
| POST | `/api/me/push` | `{subscription:{endpoint, keys:{p256dh, auth}}}` — store Web Push subscription. Rate: 30/min |
| DELETE | `/api/me/push` | `{endpoint}` — remove subscription |
| DELETE | `/api/me` | `{password}` — permanently delete account, sessions, uploads. Rate: 10 / 15 min |

Suspended accounts may only call `GET/DELETE /api/me`, `/api/auth/logout`, `/api/me/sessions*`, `/api/me/push*`, `POST /api/me/password`; everything else returns `403 SUSPENDED`.

## Users

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/users/search?q=` | Public user objects matching username or display name (max 20), privacy-filtered. Rate: 120/min |
| GET | `/api/users/:id` | Public profile + `blockedByMe` / `blocksMe` flags |
| GET | `/api/users/blocks/list` | `{users}` blocked by me |
| POST | `/api/users/blocks` | `{userId}` |
| DELETE | `/api/users/blocks/:userId` | |
| POST | `/api/users/reports` | `{targetUserId, messageId?, reason, details?}`. Rate: 10/hour |

Public user view: `{id, username, displayName, bio, avatar, publicKey, role?, lastSeen? (privacy), online? (privacy/contacts), blockedByMe?, blocksMe?}`. Email is never stored or exposed. Only public keys are exposed, never private keys or wrapped private keys of other users.

## Conversations (`/api/conversations`, auth required)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/conversations` | `{conversations:[...]}` with members (including `publicKey`), last message preview metadata (ciphertext/envelopes, decrypted client-side), unread count, `lastReadSeq`, pinned/archived/muted, invite token (group admins). Direct chats appear only when a message exists or the chat was explicitly started |
| POST | `/api/conversations/direct` | `{userId}` → existing or new direct conversation. Rate: 60/min |
| POST | `/api/conversations/group` | `{name, description?, memberIds:[...]}` → group with caller as admin. Members must allow being added (privacy `addToGroups`, or share a chat). Rate: 20/min |
| PATCH | `/api/conversations/:id` | Group admin: `{name?, description?}` |
| POST | `/api/conversations/:id/avatar` | Group admin: multipart `file` image ≤5 MB. Rate: 20/min |
| PATCH | `/api/conversations/:id/me` | `{pinned?, archived?, mutedUntil?, hidden?}` per-user settings |
| DELETE | `/api/conversations/:id` | Direct: hides the chat for me (`hidden`, `hidden_before_seq`). Group: leave (removes membership; last admin leaving promotes another member) |
| POST | `/api/conversations/:id/members` | Group admin/member per rules: `{userIds:[...]}` add members (emit system message). Rate: 60/min |
| DELETE | `/api/conversations/:id/members/:userId` | Group admin removes a member, or a member removes themselves |
| PATCH | `/api/conversations/:id/members/:userId` | Group admin: `{role:'admin'\|'member'}` (demoting the last admin is rejected) |
| POST | `/api/conversations/:id/invite` | Group admin: `{enabled:boolean}` → `{inviteToken, enabled}`. Rate: 30/min |

### Invites (`/api/invites`, auth required)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/invites/:token` | `{info:{id?, name, description, avatar, memberCount, alreadyMember}}` for active invite |
| POST | `/api/invites/:token/join` | Joins the group (privacy and block rules apply), returns the conversation. Rate: 30/min |

Invite links look like `/?invite=<token>`; the client shows a join dialog when signed in (or after auth).

## Messages

| Method | Path | Body / notes |
| --- | --- | --- |
| GET | `/api/conversations/:id/messages?before=<seq>&limit=<1..100>` | `{messages:[...], hasMore}` in ascending `seq`. Marks incoming messages delivered and emits a `receipt` |
| POST | `/api/conversations/:id/messages` | `{kind:'text'\|'media', cipher, nonce, envelopes?, attachmentIds?, replyTo?, forwardedFrom?}` → `201 {message}`. `cipher` and `nonce` must be base64; blocks are enforced for direct chats; rate 150/min |
| PATCH | `/api/messages/:id` | Sender only: `{cipher, nonce, envelopes?}` → `{message}` with `editedAt`. Rate: 120/min |
| DELETE | `/api/messages/:id` | Sender only: delete for everyone; clears ciphertext, attachments, reactions, receipts → `{message}` (deleted placeholder) |
| POST | `/api/messages/:id/reactions` | `{emoji}` — toggle; returns `{reactions:[{userId, emoji}]}`. Max 10 per user per message. Rate: 120/min |

Message shape:

```json
{
  "id": "K86PjzrHwFW_5wM1",
  "seq": 12,
  "conversationId": "…",
  "senderId": "…",
  "kind": "text",                    // text | media | system
  "cipher": "base64 or null",
  "nonce": "base64 or null",
  "envelopes": [{ "userId": "…", "key": "…", "nonce": "…?" }],
  "attachmentIds": ["…"] | null,
  "replyTo": "messageId" | null,
  "forwardedFrom": "Leo Park" | null,
  "createdAt": 1797550799123,
  "editedAt": null,
  "deletedAt": null,
  "reactions": [{ "userId": "…", "emoji": "❤️" }],
  "receipts": { "delivered": 1, "read": 1 },
  "system": { "type": "group_created", "actorId": "…", "text": "Maya Chen created the group" } // kind=system only
}
```

Plaintext `text` in `system.text` is generated on the server for structural events only (group created, member added/removed/left, role change, group renamed/photo); user-written content is never present in system messages.

## Attachments

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/attachments` | multipart: `file` (≤30 MB), `purpose=chat\|status`, `conversationId` (chat), `kind=image\|video\|audio\|file`, `name`, `mime`. Chat uploads: membership required, stored encrypted by the client (`encrypted=1` default) → `201 {id, kind, name, mime, size}`. Status uploads: MIME whitelist (jpeg/png/webp/gif/mp4/webm/quicktime), stored as-is, `encrypted=0`, `{id, url}`. Rate: 40/min |
| GET | `/api/attachments/:id` | Owner or conversation member (or allowed status viewer). Encrypted chat files: `application/octet-stream`, `Content-Disposition: attachment`. Status media: inline with real MIME, `nosniff` |

## Statuses

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/statuses` | `{mine, others:[{user, statuses, hasUnviewed, latestAt}], muted}`; only active, unexpired, visible statuses |
| POST | `/api/statuses` | `{kind:'text'\|'image'\|'video', text?, bg?, attachmentId?, caption?, privacy?}` → `201 {status}`. TTL 24 h; notifies eligible contacts (`status:new`, push). Rate: 20/min |
| POST | `/api/statuses/mute` | `{userId, muted}` |
| POST | `/api/statuses/:id/view` | Records a view (not for own status); emits `status:view` |
| GET | `/api/statuses/:id/viewers` | Author only: `{viewers:[{user, viewedAt}]}` |
| DELETE | `/api/statuses/:id` | Author only; deletes the row and its media |

## Calls & translation

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/calls` | `{calls:[{id, conversationId, direction, other, kind, status, createdAt, answeredAt, endedAt, duration}]}` latest 100 |
| POST | `/api/translate` | `{text, target, source?}` → `{translated, detected, target, provider, sameLanguage, cached}`. Rate: 40/min. The client sends already-decrypted text only on explicit user action (or the opt-in auto-translate setting). |

## Admin (`/api/admin`, auth + role `moderator` or `admin`; rate 300/min)

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| GET | `/api/admin/stats` | staff | Users, online, messages, groups, calls, reports, storage, push status, uptime |
| GET | `/api/admin/reports?status=open\|reviewing\|resolved\|dismissed` | staff | Reports with reporter/target public views and `messageId` reference only (no content) |
| PATCH | `/api/admin/reports/:id` | staff | `{status, note?}`; logs `report:<status>` |
| GET | `/api/admin/users?q=` | staff | User list with counts, role, status, online |
| POST | `/api/admin/users/:id/suspend` | staff (admin for staff targets; never admins) | `{suspend, reason?}` → deletes sessions on suspend, emits `account:suspended`, logs action |
| POST | `/api/admin/users/:id/role` | admin | `{role:'user'\|'moderator'\|'admin'}`; cannot change own role |
| GET | `/api/admin/actions` | staff | Latest 50 audit log entries |

## Socket.IO

URL: same origin, path `/socket.io`. Connect with:

```js
io(origin, { auth: { token: "<session token>" } })
```

Unauthenticated or suspended sessions are rejected (`connect_error`). There is no anonymous socket access.

### Client → server

| Event | Payload | Ack / effect |
| --- | --- | --- |
| `presence:query` | `{userIds:[...]}` | ack `{presence:{userId:{online, lastSeen?}}}` filtered by privacy |
| `typing` | `{conversationId, typing:boolean}` | broadcast `typing` to other members |
| `read` | `{conversationId, upToSeq}` | ack; updates `members.last_read_seq`, receipts, emits `receipt` (`kind:'read'`) to other members (only if the reader has read receipts enabled) |
| `call:invite` | `{conversationId, kind:'voice'\|'video', sdp}` | ack `{callId}`; emits `call:incoming` to the other member; creates a `calls` row; rings 35 s |
| `call:answer` | `{callId, sdp}` | ack; emits `call:answered` to caller |
| `call:reject` | `{callId}` | ack; call `rejected`, `call:ended` to caller |
| `call:cancel` | `{callId}` | ack; `cancelled`, `call:ended` to callee |
| `call:end` | `{callId}` | ack; `ended`, `call:ended` to both |
| `call:ice` | `{callId, candidate}` | relayed to the other participant (`call:ice`) |

### Server → client

| Event | Payload |
| --- | --- |
| `message:new` | `{message}` (ciphertext/envelopes; delivered to every member's sockets, including the sender's other devices) |
| `message:updated` | `{message}` (edit, delete, system update) |
| `message:reaction` | `{messageId, conversationId, reactions}` |
| `receipt` | `{conversationId, userId, upToSeq, kind:'delivered'\|'read', at}` |
| `typing` | `{conversationId, userId, typing}` |
| `presence:update` | `{userId, online, lastSeen?}` |
| `conversation:added` | `{conversation}` (new chat/group/invite join) |
| `conversation:updated` | `{conversation}` |
| `conversation:removed` | `{conversationId}` |
| `status:new` | `{userId}` |
| `status:view` | `{statusId, viewer}` (to the status author) |
| `call:incoming` | `{callId, conversationId, from, kind, sdp}` |
| `call:answered` | `{callId, sdp}` |
| `call:ended` | `{callId, reason}` |
| `call:ice` | `{callId, candidate}` |
| `account:suspended` | `{reason}`; the client signs the user out with a notice |

## Rate limit reference

`register` 10/10 min · `login` 20/10 min · `recover` 15/15 min · `check-username` 120/min · `search` 120/min · `sendmsg` 150/min · `editmsg` 120/min · `react` 120/min · `upload` 40/min · `avatar` 20/min · `gavatar` 20/min · `newchat` 60/min · `newgroup` 20/min · `addmember` 60/min · `invite` 30/min · `join` 30/min · `status` 20/min · `report` 10/h · `translate` 40/min · `push` 30/min · `chpw` 10/15 min · `deleteacct` 10/15 min · `admin` 300/min.

All 4xx responses include `{error, message}`; `429` responses include `Retry-After`.
