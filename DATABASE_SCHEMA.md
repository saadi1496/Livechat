# VYRO — Database Schema

Engine: SQLite through Node's built-in `node:sqlite` (`DatabaseSync`), file `data/vyro.db` (override with `DB_FILE`). WAL journal mode, `synchronous=NORMAL`, `busy_timeout=5000`. Schema is created idempotently in `server/db.js` on startup. IDs are 12-byte random base64url strings (`newId()`); timestamps are Unix epoch milliseconds (`INTEGER`); JSON columns are `TEXT`.

## users

Account, credentials and wrapped encryption keys.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `username` | TEXT UNIQUE NOT NULL | lowercase `a-z0-9_.`, 3–20 chars, reserved names blocked |
| `display_name` | TEXT NOT NULL | 1–40 chars |
| `bio` | TEXT NOT NULL DEFAULT '' | max 200 |
| `avatar` | TEXT | public URL path `/api/avatars/<random>.<ext>` or NULL |
| `password_hash` / `password_salt` | TEXT NOT NULL | scrypt (N=16384, r=8, p=1, 64-byte hash, hex salt) |
| `kdf_salt` | TEXT NOT NULL | Argon2id salt for the password-wrapped key (hex) |
| `public_key` | TEXT NOT NULL | base64 X25519 public key |
| `enc_private_key` / `enc_nonce` | TEXT NOT NULL | private key sealed with password-derived KEK (base64) |
| `recovery_salt` / `recovery_nonce` | TEXT NOT NULL | Argon2id salt / secretbox nonce for the recovery-wrapped key |
| `enc_private_key_recovery` | TEXT NOT NULL | private key sealed with recovery-code-derived KEK |
| `recovery_hash` | TEXT NOT NULL | server-side scrypt hash of the client SHA-256 of the normalized recovery code |
| `role` | TEXT NOT NULL DEFAULT 'user' | `user` \| `moderator` \| `admin` |
| `status` | TEXT NOT NULL DEFAULT 'active' | `active` \| `suspended` |
| `suspended_reason` | TEXT | shown to the suspended user |
| `created_at` | INTEGER NOT NULL | |
| `last_seen_at` | INTEGER | updated on disconnect / activity |
| `privacy` | TEXT NOT NULL DEFAULT '{}' | JSON: `{lastSeen:'contacts', readReceipts:true, statusPrivacy:'contacts', addToGroups:'contacts', showTyping:true}` |
| `settings` | TEXT NOT NULL DEFAULT '{}' | JSON: `{theme:'system', language:'en', autoTranslate:false, notifyMessages:true, notifyCalls:true, notifyStatus:true}` |

## sessions

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `user_id` | TEXT NOT NULL | → users.id (no FK constraint; deleted with user) |
| `token_hash` | TEXT UNIQUE NOT NULL | SHA-256 of the bearer token; plaintext token only returned once |
| `device` | TEXT NOT NULL DEFAULT '' | user agent / client label |
| `created_at`, `last_active_at`, `expires_at` | INTEGER NOT NULL | 30-day TTL |

Index: `idx_sessions_user (user_id)`.

## conversations

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `type` | TEXT NOT NULL | `direct` \| `group` |
| `name`, `description` | TEXT NOT NULL DEFAULT '' | group only |
| `avatar` | TEXT | group photo URL |
| `created_by` | TEXT | user id |
| `created_at`, `updated_at` | INTEGER NOT NULL | `updated_at` bumped on new message |
| `invite_token` | TEXT | random token for group invite links |
| `invite_enabled` | INTEGER NOT NULL DEFAULT 0 | boolean |

## members

Membership plus per-user conversation settings.

| Column | Type | Notes |
| --- | --- | --- |
| `conversation_id`, `user_id` | TEXT | composite PK |
| `role` | TEXT NOT NULL DEFAULT 'member' | group: `admin` \| `member` |
| `joined_at` | INTEGER NOT NULL | |
| `last_read_seq` | INTEGER NOT NULL DEFAULT 0 | read watermark for receipts/unread |
| `hidden_before_seq` | INTEGER NOT NULL DEFAULT 0 | messages at or below this seq are hidden for this user (delete chat / leave) |
| `hidden` | INTEGER NOT NULL DEFAULT 0 | conversation hidden from this user's list until a new message arrives |
| `pinned`, `archived` | INTEGER NOT NULL DEFAULT 0 | per-user flags |
| `muted_until` | INTEGER NOT NULL DEFAULT 0 | epoch ms; 0 = not muted |

Index: `idx_members_user (user_id)`.

## messages

| Column | Type | Notes |
| --- | --- | --- |
| `seq` | INTEGER PK AUTOINCREMENT | global monotonic ordering and pagination cursor |
| `id` | TEXT UNIQUE NOT NULL | public message id |
| `conversation_id` | TEXT NOT NULL | |
| `sender_id` | TEXT NOT NULL | |
| `kind` | TEXT NOT NULL DEFAULT 'text' | `text` \| `media` \| `system` |
| `cipher` | TEXT | base64 ciphertext; NULL for system/deleted. Direct: ciphertext to peer. Group: secretbox ciphertext |
| `nonce` | TEXT | base64 24-byte nonce |
| `envelopes` | TEXT | JSON. Direct: `[{userId: sender, key: selfCipher, nonce: selfNonce}]`. Group: `[{userId, key: sealedKey}]` per member at send time |
| `attachment_ids` | TEXT | JSON array of attachment ids (max 10) |
| `reply_to` | TEXT | message id in the same conversation |
| `forwarded_from` | TEXT | display name of the original sender, max 60 chars |
| `created_at` | INTEGER NOT NULL | |
| `edited_at` | INTEGER | set on edit |
| `deleted_at` | INTEGER | set on delete-for-everyone; cipher, envelopes, attachments, reactions and receipts are cleared |

Indexes: `idx_messages_conv (conversation_id, seq)`, `idx_messages_sender (sender_id)`.

## message_reactions

| Column | Type | Notes |
| --- | --- | --- |
| `message_id`, `user_id`, `emoji` | TEXT | composite PK (one row per user/emoji/message) |
| `created_at` | INTEGER NOT NULL | |

Max 10 reactions per user per message (enforced in the route). Plaintext emoji only.

## message_receipts

Per-recipient delivery/read tracking (one row per non-sender member per message).

| Column | Type | Notes |
| --- | --- | --- |
| `message_id`, `user_id` | TEXT | composite PK |
| `delivered_at` | INTEGER | set on socket delivery or when the user fetches messages |
| `read_at` | INTEGER | set when the user reads up to that message |

Index: `idx_receipts_user (user_id, message_id)`.

## attachments

Ciphertext blobs (chat) and unencrypted status media.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `owner_id` | TEXT NOT NULL | uploader |
| `conversation_id` | TEXT | chat attachments only; NULL for status media |
| `kind` | TEXT NOT NULL | `image` \| `video` \| `audio` \| `file` \| `status` |
| `name` | TEXT NOT NULL DEFAULT '' | client-provided name (for chat uploads the real name is inside the encrypted payload; this column holds a sanitized label) |
| `mime` | TEXT NOT NULL DEFAULT 'application/octet-stream' | |
| `size` | INTEGER NOT NULL DEFAULT 0 | bytes |
| `blob_key` | TEXT NOT NULL | random 32-hex filename in `data/uploads/` |
| `encrypted` | INTEGER NOT NULL DEFAULT 1 | 0 for status media/avatars-style inline content |
| `created_at` | INTEGER NOT NULL | |

Index: `idx_attachments_conv (conversation_id)`. Orphaned chat uploads older than 6 hours that are not referenced by any message are garbage-collected every 10 minutes together with expired statuses.

## statuses

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `user_id` | TEXT NOT NULL | author |
| `kind` | TEXT NOT NULL | `text` \| `image` \| `video` |
| `text` | TEXT | text status (max 700) |
| `caption` | TEXT | media caption (max 200) |
| `bg` | TEXT | background key for text statuses |
| `attachment_id` | TEXT | for image/video statuses (unencrypted, access-controlled) |
| `created_at`, `expires_at` | INTEGER NOT NULL | TTL 24 hours |
| `privacy` | TEXT NOT NULL DEFAULT 'contacts' | `contacts` \| `everyone` |
| `deleted_at` | INTEGER | soft delete, cleaned up by the cleanup job |

Index: `idx_statuses_user (user_id, expires_at)`.

## status_views

| Column | Type | Notes |
| --- | --- | --- |
| `status_id`, `viewer_id` | TEXT | composite PK |
| `viewed_at` | INTEGER NOT NULL | |

## status_mutes

| Column | Type | Notes |
| --- | --- | --- |
| `user_id`, `muted_id` | TEXT | composite PK: `user_id` muted status updates from `muted_id` |
| `created_at` | INTEGER NOT NULL | |

## calls

Call history and signaling bookkeeping.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | also the call id used in signaling |
| `conversation_id` | TEXT | direct conversation |
| `caller_id`, `callee_id` | TEXT NOT NULL | |
| `kind` | TEXT NOT NULL | `voice` \| `video` |
| `status` | TEXT NOT NULL | `ringing` \| `answered` \| `missed` \| `rejected` \| `cancelled` \| `ended` |
| `created_at` | INTEGER NOT NULL | |
| `answered_at`, `ended_at` | INTEGER | |

Indexes: `idx_calls_caller (caller_id, created_at)`, `idx_calls_callee (callee_id, created_at)`.

## blocks

| Column | Type | Notes |
| --- | --- | --- |
| `blocker_id`, `blocked_id` | TEXT | composite PK |
| `created_at` | INTEGER NOT NULL | |

A block in either direction prevents direct messages and calls between the two users.

## reports

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `reporter_id`, `target_user_id` | TEXT NOT NULL | |
| `message_id` | TEXT | reference only; content stays encrypted |
| `reason` | TEXT NOT NULL | `spam` \| `abuse` \| `harassment` \| `impersonation` \| `scam` \| `other` |
| `details` | TEXT NOT NULL DEFAULT '' | free text from reporter, max 1000 |
| `status` | TEXT NOT NULL DEFAULT 'open' | `open` \| `reviewing` \| `resolved` \| `dismissed` |
| `note` | TEXT NOT NULL DEFAULT '' | internal resolution note |
| `created_at` | INTEGER NOT NULL | |
| `resolved_by`, `resolved_at` | TEXT / INTEGER | staff user id and time |

Index: `idx_reports_status (status, created_at)`.

## push_subscriptions

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `user_id` | TEXT NOT NULL | |
| `endpoint` | TEXT UNIQUE NOT NULL | push service endpoint |
| `p256dh`, `auth` | TEXT NOT NULL | subscription keys |
| `ua` | TEXT NOT NULL DEFAULT '' | user agent label |
| `created_at` | INTEGER NOT NULL | |

Index: `idx_push_user (user_id)`.

## admin_actions

Append-only audit trail of moderation actions.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | |
| `admin_id` | TEXT NOT NULL | staff user id |
| `action` | TEXT NOT NULL | `report:<status>`, `user:suspend`, `user:unsuspend`, `user:role` |
| `target` | TEXT NOT NULL DEFAULT '' | report id or user id |
| `details` | TEXT NOT NULL DEFAULT '' | note / role / reason, max 500 |
| `created_at` | INTEGER NOT NULL | |

## Files on disk

```
data/
  vyro.db (+ -wal, -shm)   SQLite database
  uploads/<32-hex>          attachment blobs: encrypted chat media and unencrypted status media
  avatars/<random>.<ext>    public avatar images (max 5 MB, re-encoded to bounded size)
  vapid.json                generated VAPID key pair for Web Push (keep secret, persist across deploys)
```

## Notes

- No foreign-key constraints are declared; referential integrity is enforced in application code and cleanup jobs (account deletion removes the user's sessions, messages are kept as "Deleted user" placeholders where needed, attachments are removed).
- The schema has no migration framework; `CREATE TABLE IF NOT EXISTS` only. Changing columns later needs a manual migration script.
