# VYRO — private messaging for everyone

VYRO is a working global messaging app: accounts with unique usernames, realtime end-to-end encrypted private and group chats, voice/video calling, translation, 24-hour status updates, files and voice notes, moderation, and an installable progressive web app (PWA). It runs from one Node.js process and one SQLite database, with no third-party accounts required to start.

This repository contains a **built and browser-tested** application. It does **not** contain native Android/iOS store packages, and it has not been load-tested at scale. Those limits, and the exact remaining steps, are listed in [PROGRESS.md](PROGRESS.md).

## Quick start

Requirements: Node.js 22.5 or newer (developed and tested on Node 24), npm, and a modern browser.

```bash
npm run setup     # installs server + client deps and builds the PWA
npm start         # http://localhost:3000
```

Useful commands:

| Command | What it does |
| --- | --- |
| `npm start` | Run the server (REST API + Socket.IO + serves `client/dist`) |
| `npm run dev` | Same, with `node --watch` on the server |
| `npm run build` | Type-check and build the client (`client/dist`) |
| `npm test` | Run the 16 integration tests (uses a temporary data dir) |
| `npm run make-admin -- <username> [admin\|moderator\|user]` | Grant or change a role directly in the local database |

Open the app in two browser windows (or two profiles) to try it with one account each.

## Features

- **Accounts** — unique `@username` (3–20 chars), display name, bio, avatar, Argon2id-derived key wrapping, password login, recovery code, multi-device session list with revoke, account deletion.
- **End-to-end encrypted chats** — 1:1 and group messages, replies, edits, delete-for-everyone, reactions, forwarding, typing indicators, delivery/read receipts, unread badges, pin/archive/mute/delete chat.
- **Encrypted media** — images, video, any file up to 30 MB, and voice messages are encrypted in the browser before upload. The server stores ciphertext only.
- **Groups** — create with members, add/remove/promote/demote (admin/member roles), group photo, description, invite link, leave group.
- **Voice and video calls** — real WebRTC calls in 1:1 chats with Socket.IO signaling, plus call history. No TURN server is configured by default (STUN only).
- **Translation** — explicit per-message translation (Google Translate by default, LibreTranslate supported via env), with an opt-in auto-translate setting and clear disclosure.
- **Status** — text or photo/video updates that expire after 24 hours, viewer list, privacy audience (contacts/everyone), mute.
- **Discover** — search users by username or display name and start a chat.
- **Privacy controls** — last seen/online visibility, read receipts, typing indicator, status audience, who can add you to groups, blocking.
- **Notifications** — Web Push (VAPID) with content-free payloads ("New message"), in-app sound/toasts while open.
- **Moderation** — user reports, report queue, account suspend/reinstate, role management, audit log, service statistics. Staff never see message plaintext.
- **PWA** — installable on Android/iOS/desktop, offline app shell, responsive mobile/desktop layouts, light and dark themes.
- **Message translation** — the interface is in English; the translation language in Settings (see `/api/config` for the supported list) applies to translating messages, not to the UI labels.

## Technology

- **Server:** Node.js, Express 4, Socket.IO 4, `node:sqlite` (built-in), `web-push`, `multer`. See `server/`.
- **Client:** React 18 + TypeScript + Vite PWA in `client/`, styled with hand-written CSS in `client/src/styles.css`.
- **Cryptography:** `libsodium-wrappers-sumo` in the browser (X25519 + XSalsa20-Poly1305, sealed boxes, Argon2id). The server never performs message cryptography.
- **Storage:** SQLite (`data/vyro.db`) + encrypted upload blobs (`data/uploads/`) + generated VAPID keys (`data/vapid.json`).

### Why not Flutter + Firebase?

The original preference was Flutter with Firebase. The build environment for this project had no Flutter, Dart, Java, Android SDK, Firebase CLI or Firebase account credentials, so a native build could not be produced or verified here. The PWA delivers the same user-facing feature set in a single codebase that installs on phones from the browser, and it was verified end-to-end in a real browser. The server is provider-neutral (any VPS + HTTPS). Packaging the same client with Capacitor for Play/App Store, or porting to Flutter + Firebase, remains a human-led step — see [DEPLOYMENT.md](DEPLOYMENT.md).

## Repository layout

```
server/                 Node.js API, Socket.IO gateway, push, translation, SQLite schema
  routes/               auth, me, users, conversations (+ invites), messages, media (attachments/avatars/statuses), misc (config, translate, calls, admin)
client/                 React + Vite PWA
  src/lib/              crypto.ts (all E2EE), api.ts, types.ts, util.ts, conv.ts
  src/state.tsx         app state: auth, socket, messages, media, calls, translation, push
  src/screens/          Auth, Chats, Thread, Status, Discover, Calls, Settings, Admin
  src/components/       UI primitives, CallOverlay
  public/               manifest, service worker, icons, logo
scripts/                make-admin.js, gen-icons.mjs
tests/api.test.js       16 integration tests (HTTP + Socket.IO)
shots/                  browser verification screenshots (not part of the app)
docs: README.md, PROJECT_ARCHITECTURE.md, DATABASE_SCHEMA.md, API_DOCUMENTATION.md,
      SECURITY.md, TESTING.md, DEPLOYMENT.md, ENVIRONMENT_SETUP.md, PROGRESS.md,
      PRIVACY_POLICY.md, TERMS_OF_SERVICE.md, STORE_LISTING.md
```

## Documentation

| Document | Contents |
| --- | --- |
| [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md) | Components, data flow, encryption design, realtime and call flows |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | Every table, column and index |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | REST endpoints, payloads, Socket.IO events, error format |
| [SECURITY.md](SECURITY.md) | Threat model, crypto details, auth/RBAC, rate limits, known limitations |
| [TESTING.md](TESTING.md) | Automated tests, browser verification log, what was not verified |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Production hosting, TLS/reverse proxy, backups, push, store packaging steps |
| [ENVIRONMENT_SETUP.md](ENVIRONMENT_SETUP.md) | Setup, environment variables, scripts, troubleshooting |
| [PROGRESS.md](PROGRESS.md) | Built / verified / not done, and remaining human-only steps |
| [PRIVACY_POLICY.md](PRIVACY_POLICY.md), [TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md) | Draft legal texts to review before public launch |
| [STORE_LISTING.md](STORE_LISTING.md) | Draft Play Store / App Store listing copy and asset checklist |

## License and ownership

Original VYRO branding, name, logo and code were produced for this project. No license file is included; add one before distributing.

## Honest status

- Automated: 16/16 integration tests pass (`npm test`); client `tsc --noEmit` and production build pass.
- Browser-verified with two isolated sessions: registration + recovery code, E2EE 1:1 messaging, receipts/typing, replies, reactions, edit, delete, translation, encrypted image, group create + E2EE messaging, status post/view/viewers, admin report handling, forwarding, dark mode, mobile layout (390×844, no horizontal overflow).
- **Not verified:** live voice/video call media and voice-note recordings (the test browser had no camera/microphone), actual Web Push delivery to a device, real phone installation, load/soak behavior, and native store builds. Details in [TESTING.md](TESTING.md) and [PROGRESS.md](PROGRESS.md).
