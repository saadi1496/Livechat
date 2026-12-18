# VYRO — Security

This document describes what VYRO protects, how, and what it does **not** protect. It reflects the code in this repository; no external security audit has been performed. Treat it as a careful engineering baseline, not a certification.

## 1. Threat model

**Protected against**

- The server operator or a database dump reading message text, media, voice notes, or translations. All of that is encrypted or proxied client-side; the server stores ciphertext and public keys only.
- Network attackers on HTTPS/WSS links (TLS handled by the reverse proxy).
- Password database theft: passwords are stored as salted scrypt hashes, never recoverable.
- Session token theft from the database: only SHA-256 hashes of tokens are stored.
- Unauthorized access to chats/files: every conversation, message, attachment, status and admin endpoint checks membership/ownership/role on the server.
- Spam/brute force: per-user/IP rate limits on sensitive endpoints.
- Moderation abuse: staff can act on reports and suspend accounts, but cannot read the content of the reported message; every moderation action is written to an audit log; only admins can change roles; staff accounts cannot be suspended by moderators; admins cannot be suspended through the console; nobody can change or suspend their own account.

**Not protected against (explicit limits)**

- **A malicious or compromised server serving modified JavaScript.** Like all browser-delivered E2EE, a hostile server could ship code that leaks keys or plaintext. Users must trust the code they load. Subresource integrity and reproducible builds are not implemented.
- **Compromised endpoints.** Malware, a malicious browser extension, or someone with access to an unlocked device/tab can read messages.
- **Password guessing against the server database.** The server stores the wrapped private key. An attacker with the database can attempt offline guesses of the user's password against the Argon2id wrap. Argon2id (interactive limits) raises the cost but does not eliminate weak passwords. The server itself could also try to guess at login time; VYRO does not implement PAKE.
- **Metadata.** The server sees who talks to whom, when, how often, message sizes, group membership, names, avatars, status text/media (status is not E2EE), reactions, reply/forward references, public keys, and IP addresses (if request logging is enabled).
- **Forward secrecy / post-compromise security.** There is no double ratchet. A single long-term identity key pair per account is used for all 1:1 and group-key envelopes. If a private key leaks, past and future messages that were stored can be decrypted. Each group message has a fresh random key, but that key is sealed to the same static identity keys.
- **Key verification.** There is no safety-number / QR verification UI and no key transparency log. A malicious server could substitute a public key during user lookup. The `publicKey` is included in user/conversation responses; the server never replaces a key through the API, but it controls what it returns.
- **Denial of service / resource exhaustion.** Rate limits are in-memory per process and reset on restart. There is no CAPTCHA, no upload scanning, no connection-level DDoS protection (rely on the reverse proxy/host).
- **Native clients absent.** Only the web client exists. Its security is bounded by the browser (XSS would break E2EE). React escapes rendered text; a strict CSP limits script sources to `self` and `wasm-unsafe-eval` (needed by libsodium's WebAssembly). Inline styles are allowed (`style-src 'unsafe-inline'`) for the UI; no inline scripts are used.
- **Push notifications.** Payloads are content-free ("New message", "Missed call") but the push service (browser vendor) sees subscription endpoints and timing. Message content is never placed in push bodies.
- **Calls.** Media uses WebRTC's built-in DTLS-SRTP; the server only relays signaling and sees call metadata (who called whom, when, duration, status). No TURN server is configured, so calls fail across restrictive NATs; a self-hosted TURN with TLS would be needed.

## 2. Cryptographic design

Library: `libsodium-wrappers-sumo` 0.8.x (compiled to WebAssembly, loaded in the browser). No cryptographic primitives are hand-written.

| Purpose | Primitive | Where |
| --- | --- | --- |
| Account identity | X25519 key pair for `crypto_box` (Curve25519 + XSalsa20-Poly1305) | Browser at registration (`crypto.ts: generateIdentity`) |
| Password → key-encryption key | Argon2id13 (`crypto_pwhash`, interactive ops/memory limits), 32-byte output, random 16-byte salt | Browser (`deriveKek`) |
| Private-key wrap | `crypto_secretbox_easy` (XSalsa20-Poly1305) with random 24-byte nonce | Browser, for both password and recovery wraps |
| Recovery code | 20 chars from a 32-char unambiguous alphabet (100 bits), formatted `VYRO-XXXXX-XXXXX-XXXXX-XXXXX`; normalized; client SHA-256 stored as server-side scrypt hash | Browser + server |
| 1:1 message | `crypto_box_easy` to recipient's public key + a self-copy to sender's own public key | Browser (`encryptDirect`) |
| Group message | Random 32-byte key; `crypto_secretbox_easy` for text; key sealed per member with `crypto_box_seal` (anonymous sealed box to each member's public key) | Browser (`encryptGroup`) |
| Attachments | Random 32-byte key; `crypto_secretbox_easy` over the raw bytes; key/nonce/MIME/name inside the encrypted message payload | Browser (`encryptBytes`) |
| Passwords (server auth) | scrypt N=16384, r=8, p=1, 64-byte hash, 16-byte random salt, constant-time compare | `server/auth.js` |
| Session tokens | 32 random bytes (256 bits), base64url; stored as SHA-256 | `server/auth.js` |
| Call media | WebRTC DTLS-SRTP | Browser |
| Web Push | VAPID (P-256 ECDSA, auto-generated to `data/vapid.json`), payload encryption by `web-push` (aes128gcm) | Server |

Trust boundary: the private key is unwrapped only in browser memory and is never sent to the server in plaintext. `GET /api/me/keys` returns only the wrapped key. There is no server-side password reset that can recover plaintext: recovery requires the user's recovery code to unwrap the recovery-wrapped copy.

Recovery flow details: `recover/begin` requires username + client recovery-code hash; returns the recovery-wrapped key so the browser can unwrap it with the code. `recover/complete` requires a valid hash, verifies the new bundle keeps the same `publicKey`, stores new wrapped keys, revokes all sessions and issues a new session.

## 3. Authentication and sessions

- Bearer token in `Authorization`; Socket.IO authenticates with the same token in `handshake.auth.token`.
- 30-day session TTL, `last_active_at` updated on use; per-session `device` label visible in Settings; users can revoke one or all other sessions.
- Password change requires the current password and revokes every other session.
- Login failures return the same message for unknown username and wrong password.
- Logout deletes only the current session.
- No cookies are used for API auth, so CSRF does not apply to the API. (Preview hosting adds its own cookie in this workspace; not part of the app.)

## 4. Authorization

- Every conversation-scoped operation calls `requireMembership`/`requireConversationMember`.
- Message edit/delete: sender only. Reactions: members, not on deleted messages. System messages: immutable.
- Attachments: owner or member of the conversation; status media only for users who can view that status (author, contacts when privacy=contacts, or everyone when privacy=everyone); blocked users cannot start or continue direct chats or calls.
- Group management (rename, photo, add/remove/promote/demote, invite toggle) is admin-only; the last admin cannot be removed or demoted; leaving as the last admin auto-promotes another member (and leaving as the only member deletes the group).
- Admin API requires role `moderator` or `admin` (`staffRequired`). Role changes and suspending staff require `admin`. Suspending an admin is rejected. Self-suspension and self-role-change are rejected.
- Suspension deletes all sessions and emits `account:suspended`; the API blocks everything except reading the notice, session/push management, sign-out, password change and account deletion.
- Status viewers list and status deletion are author-only.

## 5. Input validation and hardening

- Username: `^[a-z0-9_.]{3,20}$`, no leading/trailing/duplicate `.` or `_`, reserved-name list (`admin`, `vyro`, `support`, …).
- Password: 8–128 chars. Display name ≤ 40, bio ≤ 200, group name ≤ 60, description ≤ 200, status text ≤ 700, caption ≤ 200, report details ≤ 1000, resolution note ≤ 1000, suspension reason ≤ 300.
- Cipher/nonce are checked for base64 shape and length bounds before storage; envelope JSON is parsed and size-limited.
- Attachment IDs must belong to the sender and the conversation; at most 10 per message; each upload ≤ 30 MB (5 MB avatars); status media MIME whitelist.
- SQL uses prepared statements with bound parameters throughout. The admin user search escapes `LIKE` wildcards.
- HTML: React auto-escaping; no `dangerouslySetInnerHTML` is used.
- Security headers (all responses): `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`, `X-Powered-By` removed. Attachment responses drop CSP and use strict `Content-Disposition`/`nosniff`.
- Error handling: 500 responses do not leak stack traces; validation errors return the app error code and message.
- Web Push subscriptions are per session endpoint and removed on logout when the browser unsubscribes; log-out clears local key material from `sessionStorage`.

## 6. Operational hardening checklist (human steps)

1. Serve strictly over HTTPS/WSS (TLS at the reverse proxy). Set `NODE_ENV=production`, `PUBLIC_BASE_URL=https://your.domain`.
2. Keep `data/` (database, uploads, `vapid.json`) private and backed up, encrypted at rest if possible.
3. Put a reverse proxy in front for TLS termination, request size caps and per-IP rate limits; keep WebSocket upgrade enabled and long read timeouts.
4. Restrict access to the server host and to `scripts/make-admin.js` (it opens the SQLite file directly). Seed the first admin from the server, then manage roles in the console.
5. Configure a TURN server (`ICE_SERVERS`) for reliable calls if calls matter to your users.
6. Configure a self-hosted LibreTranslate (`TRANSLATE_PROVIDER=libretranslate`, `TRANSLATE_URL`, `TRANSLATE_API_KEY`) if you do not want decrypted text sent to Google.
7. Review `PRIVACY_POLICY.md` and `TERMS_OF_SERVICE.md` with qualified counsel and publish them with contact details before opening registration.
8. Monitor logs (`LOG_REQUESTS=1` only if you accept request logging; it logs URLs and timings, not bodies), disk space, and backups.

## 7. Vulnerability reporting

No security contact has been published yet. Before launch, add a security email or form to the privacy policy, terms and repository metadata.
