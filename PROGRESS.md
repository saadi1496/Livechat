# VYRO — Progress

Last updated after the browser verification run described in [TESTING.md](TESTING.md).

## Status summary

| Area | State | Evidence |
| --- | --- | --- |
| Backend API + realtime + SQLite | Built, tested | `npm test` → 16/16 pass |
| E2EE (1:1, groups, files) | Built, browser-verified with two isolated sessions | Ciphertext in DB confirmed; exact decrypted text matched on both sides; images decrypted to blob URLs |
| Client PWA (React + Vite + TS) | Built, browser-verified (desktop, dark, mobile 390×844) | `tsc --noEmit`, production build, screenshots in `shots/` |
| Documentation set | Written | README, architecture, schema, API, security, testing, deployment, env setup, progress, privacy, terms, store listing |
| Native Android/iOS packages | **Not built** | No Flutter/Java/Android SDK/Xcode/accounts in the environment |
| Production hosting / domain / TLS | **Not done** | No server credentials or domain provided; deployment guide is ready |
| Live call media & voice notes | **Not verified** | Test browser has no camera/microphone (`NotFoundError`); signaling and UI error path are verified |
| Web Push delivery to a real device | **Not verified** | Needs a real push subscription/device; payloads are content-free by code |
| Scale / load testing | **Not done** | Single-process SQLite design; no load harness run |

## Completed

**Backend (`server/`)**
- Express 4 app serving API + built PWA; security headers and CSP; consistent error format.
- Auth: register, login, logout, username availability, recovery (begin/complete), session list/revoke, password change, account deletion. scrypt password hashing; Argon2id-wrapped E2EE keys.
- Direct and group conversations, membership and roles, invite links, per-user pin/archive/mute/hide, unread/read watermark.
- Messages: ciphertext-only storage, edit, delete-for-everyone, reactions, replies, forwarding metadata, receipts, attachments linkage, system messages.
- Encrypted attachments (≤ 30 MB) with membership checks; status media; avatars; cleanup job for expired statuses and orphan uploads.
- Statuses: text/photo/video, 24 h TTL, audience control, views, viewers list, mute, push/socket notification.
- Calls: Socket.IO signaling (invite/answer/reject/cancel/end/ICE), ring timeout, call history.
- Moderation/admin: stats, reports queue, resolve/dismiss with notes, suspend/reinstate, roles, audit log, RBAC.
- Web Push with auto-generated VAPID keys; payloads contain no message text.
- In-memory rate limiting across sensitive routes.
- `scripts/make-admin.js` for bootstrapping staff; `scripts/gen-icons.mjs` for PWA icons.

**Client (`client/`)**
- `libsodium-wrappers-sumo` E2EE: identity keys, Argon2id wraps, recovery code, direct + group encryption/decryption, file encryption, media decryption.
- Full app shell: Auth, Chats, Thread, Status, Discover, Calls, Settings, Admin; CallOverlay; toasts, modals, emoji picker, lightbox, voice recorder UI (feature-gated on devices), in-chat search, forward, report.
- Themes light/dark/system; responsive from 380 px to desktop; bottom navigation on mobile; PWA manifest, service worker, icons.
- English UI; message translation language selector with 30+ languages; explicit-text auto-translate disclosure.

**Verification**
- 16 integration tests passing (`tests/api.test.js`): auth, usernames, sessions, discovery/privacy, direct messaging, realtime delivery/receipts/typing/presence, edit/delete/reactions/blocks, attachments access control, groups/roles/invites, chat settings, statuses + expiry, call signaling, reports/admin RBAC/suspend, translation, password change/recovery/deletion, socket auth.
- Browser E2E (two isolated Playwright contexts): registration with recovery-code gate, E2EE direct chat both directions, read receipts, typing, translation with disclosure, replies, reactions, edit with marker, delete-for-everyone, encrypted image both directions, group creation + E2EE group chat both directions, status post/view/viewers, admin report review + resolve + audit log + users tab, no plaintext in admin view or DB, forwarding across chats, dark mode, mobile layout with no horizontal overflow. Screenshots: `shots/01`–`shots/25`.
- Bugs found by browser testing and fixed: missing `u.public_key` in conversation member queries; mark-as-read render loop in the thread screen.

**Documentation** — all files listed in the README docs table, plus `.gitignore`.

## Not done / limitations (honest list)

1. **Native apps and stores** — no APK/AAB/IPA, no Play Console or App Store submission, no signing keys, no Firebase project or FCM. The app is a PWA; installing to a phone home screen works from the browser.
2. **Calls and voice messages not exercised with real media** — the sandbox Chromium has no audio/video devices. Signaling, history, permissions failure UI and the code path are in place; media capture/playback needs one manual test on real hardware.
3. **Web Push not delivered to a real endpoint** — logic, VAPID, subscription endpoints and no-content payloads exist and are unit/integration-exercised; real delivery and notification display on a phone were not observed.
4. **No TURN server** — calls work only when peers can traverse NAT with STUN. Credentialed TURN URLs are not parsed yet (URLs only in `ICE_SERVERS`).
5. **No key verification / safety numbers / key transparency** — a hostile server could substitute keys; documented in SECURITY.md.
6. **No forward secrecy / ratchet** — static identity keys with per-message group keys; private-key compromise exposes decryptable history.
7. **Wrapped private key stored on server** — necessary for multi-device restore; protects against DB theft only as far as password strength + Argon2id. Server-side offline guessing is possible.
8. **New group members cannot read older messages** — envelope-per-message design.
9. **Status text/media, avatars, group photos and reaction emoji are not E2EE** — stored readable server-side with access control; documented.
10. **Metadata** — membership, timing, sizes and IPs (if logging enabled) are visible to the server.
11. **Single-process architecture** — SQLite + in-memory presence/rate limits; no horizontal scaling, no Redis adapter, no schema migrations framework.
12. **Rate limiting is in-memory** — resets on restart; no CAPTCHA/DDoS layer of its own.
13. **No push ringing for closed-app calls** — calls ring only while the app is open; background call ringing would need native call integration + push data messages.
14. **UI is English only** — message translation is multilingual, but UI labels are not localized.
15. **Privacy policy / terms / store listing are drafts** — need legal review and real contact/company details before launch.
16. **Manual flows not re-run through the UI**: recovery, password change, account deletion, avatar/group-photo upload, block/unblock, invite-link join dialog, PWA install/offline reload (covered by API tests or code inspection only).
17. **Cross-browser and accessibility audits not done**.
18. **No git commit or deployment was made** — the user did not ask for a push/deploy; `.gitignore` is in place.

## Remaining human-only steps

1. Deploy the server on a host you control (HTTPS domain, reverse proxy with WebSocket, persistent `DATA_DIR`, backups) — see [DEPLOYMENT.md](DEPLOYMENT.md).
2. Register the first account in the browser, then create the first admin with `node scripts/make-admin.js <username> admin` on the server.
3. Set real values for `PUBLIC_BASE_URL`, `PUSH_CONTACT`, VAPID keys (or keep `data/vapid.json` safe), `TRANSLATE_*` (if self-hosting translation) and `ICE_SERVERS` (add TURN for calls).
4. Test on two real phones on different networks: encrypted chat, image/file, voice note, voice/video call, status, push notifications, PWA install.
5. Review and publish privacy policy and terms with real contact details; complete Google Play data-safety answers if publishing.
6. Decide the store path: Bubblewrap TWA for Android (needs JDK 17 + Android SDK + Play Console), or Flutter + Firebase port for native features such as background call ringing (needs Firebase project, Blaze billing, signing keys, Mac/Xcode for iOS).
7. Before public launch, address the security follow-ups you care about: key verification, TURN, centralized rate limiting / reverse-proxy limits, monitoring and a security contact.

## Credentials and secrets

- No third-party accounts, API keys, store credentials or domain names were created or embedded in this repository.
- VAPID keys are generated locally at first run into `data/vapid.json` (git-ignored). Do not commit `data/`.
