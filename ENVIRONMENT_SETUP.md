# VYRO — Environment Setup

## 1. Requirements

| Tool | Version used / needed | Notes |
| --- | --- | --- |
| Node.js | 24 (developed/tested); ≥ 22.5 required | Uses the built-in `node:sqlite` module. `node --test` with glob patterns as used in `npm test` needs Node ≥ 22 |
| npm | Comes with Node | |
| OS | Linux, macOS, Windows | Paths use `node:path`; `scripts/make-admin.js` works cross-platform |
| Browser | Modern Chromium/Firefox/Safari | Camera/microphone/Web Push/service worker need HTTPS or localhost |
| Optional | `sqlite3` CLI | Not required; the app creates and migrates its own schema |

No external services are required to run VYRO. Translation uses the public Google translate endpoint by default (network access outbound on the server); everything else is local. An Android/iOS SDK, Flutter, Docker and Firebase CLI are **not** needed for the web app.

## 2. Install and run

```bash
git clone <repo> && cd vyro        # or use the existing checkout
npm run setup                      # npm install && npm --prefix client install && npm run build
npm start                          # http://localhost:3000
```

`npm run setup` installs server dependencies (express, multer, socket.io, web-push) and client dependencies (react, vite, libsodium-wrappers-sumo, socket.io-client, lucide-react, fonts) and builds the PWA into `client/dist`. The devDependencies include `sharp` (icon generation) and `socket.io-client` (integration tests).

## 3. Scripts

| Script | Command | Description |
| --- | --- | --- |
| `npm start` | `node server/index.js` | Production-style start; serves API + built client |
| `npm run dev` | `node --watch server/index.js` | Server auto-restart on file change (client not hot-reloaded; rebuild or run `npm --prefix client run dev` separately with a proxy) |
| `npm run build` | `npm --prefix client run build` | Type-check (`tsc --noEmit`) + Vite production build |
| `npm run setup` | see above | First-time install + build |
| `npm test` | `node --test --test-concurrency=1 tests/*.test.js` | Integration tests on a temporary port and data dir |
| `npm run make-admin -- <username> [role]` | `node scripts/make-admin.js` | Set role `admin`, `moderator` or `user` directly in the local DB |

Client-only commands (inside `client/`): `npx tsc --noEmit` for type-checking; `npm run build`; `npm run dev` for a Vite dev server on port 5173 (call `http://localhost:3000/api/...` explicitly or add a proxy in `client/vite.config.ts`; the built app served by Node is the tested path).

Icons regeneration (only if you change the logo): `node scripts/gen-icons.mjs` writes the PNG icons in `client/public/icons/` using `sharp`.

## 4. Environment variables

All are optional for local development. Create `.env`-like exports in your shell or process manager (the server reads `process.env`; there is no dotenv loader in the code, so export them or use a manager that injects env vars).

| Variable | Default | Used in |
| --- | --- | --- |
| `PORT` | `3000` | server listen port |
| `DATA_DIR` | `<repo>/data` | database, uploads, avatars, vapid.json |
| `DB_FILE` | `<DATA_DIR>/vyro.db` | SQLite file |
| `UPLOAD_DIR` | `<DATA_DIR>/uploads` | attachment blobs |
| `NODE_ENV` | `development` | shown at startup; used for production mode |
| `PUBLIC_BASE_URL` | (empty) | public origin |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | auto-generated | Web Push VAPID keys (persisted to `<DATA_DIR>/vapid.json` with mode 600) |
| `PUSH_CONTACT` | `mailto:admin@vyro.app` | VAPID subject; set a real contact |
| `ICE_SERVERS` | Google STUN ×2 | comma-separated ICE URLs for WebRTC |
| `TRANSLATE_PROVIDER` | `google` | `google` or `libretranslate` |
| `TRANSLATE_URL`, `TRANSLATE_API_KEY` | (empty) | LibreTranslate endpoint/key |
| `LOG_REQUESTS` | off (`1` enables) | request logging |

Local example:

```bash
PORT=3100 DATA_DIR=./data-dev LOG_REQUESTS=1 npm start
```

## 5. Data directory

Created automatically on first start:

```
data/
  vyro.db (+ -wal, -shm)   SQLite database (accounts, wrapped keys, chats, statuses, reports, …)
  uploads/                 attachment blobs (encrypted chat media + status media)
  avatars/                 avatar images
  vapid.json               Web Push key pair (auto-generated, keep private)
```

To start fresh: stop the server, delete the `data/` directory (this irreversibly deletes all local accounts and chats), and start again. `npm test` never touches `data/`; it uses a temporary directory created by the test file.

## 6. Tests and checks

```bash
npm test                         # 16 integration tests (network needed for the translation test)
cd client && npx tsc --noEmit    # typecheck
```

See [TESTING.md](TESTING.md) for what the tests cover and details of the manual browser verification.

## 7. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `GET /` says "VYRO API is running. Build the client…" | `client/dist` is missing. Run `npm run build`. |
| `node:sqlite` prints an ExperimentalWarning | Expected on Node 22/24; functionality is stable for this app. |
| `npm test` reports 0 tests or "Could not find …" | Use the glob form through `npm test` (not `node --test tests/`). |
| Registration takes 1–2 seconds | Argon2id key derivation runs twice in the browser (password wrap + recovery wrap). Expected. |
| "This contact has no encryption key yet." | The other user's client has no public key (very old account from before the member query fix, or a corrupted row). Rebuild/re-register; member queries now select `u.public_key`. |
| Push button says unsupported | Browser lacks Push API/service worker support, or the page is not a secure context (use HTTPS or localhost), or on iOS the PWA is not installed to the Home Screen. |
| Voice/call says no microphone/camera found | The device or browser has no media device or permission is blocked; allow camera/microphone for the site. |
| Calls connect but no audio across networks | STUN-only cannot traverse symmetric NAT; add a TURN server to `ICE_SERVERS` (see DEPLOYMENT.md). |
| Translation fails with `TRANSLATION_FAILED` | Server has no outbound network access to the provider; configure LibreTranslate or allow egress. |
| Port 3000 in use | Set `PORT` to another value. |
| Everyone is shown offline after a restart | Presence is in-memory; clients reconnect and re-query automatically. |

## 8. Development notes

- State lives in `client/src/state.tsx`; screens consume `useApp()`. Socket handlers read a mutable ref (`h.current`) so they always see the latest state.
- E2EE helpers live only in `client/src/lib/crypto.ts`. The server treats `cipher`, `nonce` and `envelopes` as opaque base64/JSON with length limits.
- `server/helpers.js` contains membership checks, message serialization, conversation summaries and `deliverMessage` (socket + push).
- API error convention: `{error: CODE, message}` with HTTP status; add new endpoints under `server/routes/*` and mount them in `server/index.js` before the `/api` 404 fallback.
- Never run `pkill -f` against the server in shared environments; stop it by PID.
