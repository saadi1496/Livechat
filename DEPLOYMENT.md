# VYRO — Deployment

VYRO is a single Node.js process serving the API, Socket.IO and the built PWA, backed by a local SQLite database and two data directories. This guide covers a real single-node production deployment, plus what is required to ship to app stores afterwards.

## 1. Build

```bash
npm ci --omit=dev        # server runtime deps
npm ci --prefix client   # client build deps
npm run build            # tsc --noEmit && vite build → client/dist
```

`client/dist` must exist before `npm start`; without it the server prints "VYRO API is running. Build the client with: npm run build" at `/`.

Requirements on the host: Node.js ≥ 22.5 (tested on Node 24), a persistent disk for `data/`, and a reverse proxy providing HTTPS/WSS.

## 2. Configuration (environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP listen port (server binds `0.0.0.0`) |
| `DATA_DIR` | `./data` | Directory for the database, uploads, avatars and VAPID keys |
| `DB_FILE` | `<DATA_DIR>/vyro.db` | Override SQLite file path |
| `UPLOAD_DIR` | `<DATA_DIR>/uploads` | Override attachment blob directory |
| `NODE_ENV` | `development` | Set `production` on a live server |
| `PUBLIC_BASE_URL` | empty | Public origin (e.g. `https://chat.example.com`), used for links and push |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | auto-generated to `<DATA_DIR>/vapid.json` | Web Push keys; set explicitly to keep them stable across hosts/redeploys, or persist `data/vapid.json` |
| `PUSH_CONTACT` | `mailto:admin@vyro.app` | VAPID subject (must be a real contact for push services) |
| `ICE_SERVERS` | `stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302` | Comma-separated ICE server URLs for WebRTC. Add `turn:…` entries for reliable calls |
| `TRANSLATE_PROVIDER` | `google` | `google` (keyless public endpoint) or `libretranslate` |
| `TRANSLATE_URL` | empty | LibreTranslate base URL (e.g. `https://lt.example.com`) |
| `TRANSLATE_API_KEY` | empty | LibreTranslate API key if required |
| `LOG_REQUESTS` | off | `1` logs `method url status ms` per request (no bodies) |

Put these in an environment file or process manager unit, not in the repository.

## 3. Reverse proxy (HTTPS + WebSocket)

Example with Caddy (automatic TLS):

```
chat.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

Caddy forwards WebSocket upgrades automatically. With nginx:

```nginx
server {
    listen 443 ssl http2;
    server_name chat.example.com;
    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 32m;

    location /socket.io/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 120s;
    }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
server { listen 80; server_name chat.example.com; return 301 https://$host$request_uri; }
```

TLS is mandatory in production: service workers, Web Push, camera/microphone (`getUserMedia`) and secure WebSocket all require a secure context (HTTPS or localhost).

## 4. Process manager (systemd example)

```ini
[Unit]
Description=VYRO messaging server
After=network.target

[Service]
WorkingDirectory=/srv/vyro
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=DATA_DIR=/var/lib/vyro
Environment=PUBLIC_BASE_URL=https://chat.example.com
Environment=PUSH_CONTACT=mailto:admin@example.com
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3
User=vyro
Group=vyro
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/vyro

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` must contain `server/` and `client/dist`. `ReadWritePaths` must include the whole `DATA_DIR` (database + WAL files, uploads, avatars, `vapid.json`).

## 5. First admin

Register the account through the UI, then on the server host:

```bash
DATA_DIR=/var/lib/vyro node scripts/make-admin.js <username> admin
# or: moderator / user
```

The script edits the SQLite file directly; it does **not** require stopping the server (SQLite WAL + busy timeout). Afterwards roles can be managed from Settings → Open console.

## 6. Data, backups and upgrades

- Back up the entire `DATA_DIR` (or at least `vyro.db*`, `uploads/`, `avatars/`, `vapid.json`). SQLite in WAL mode can be copied safely with `sqlite3 vyro.db ".backup '/backup/vyro-$(date +%F).db'"` or by stopping the process; copying only the main `.db` file while running may miss WAL contents.
- Restoring a backup restores accounts, wrapped keys, chats, media and push subscriptions. Losing `vapid.json` without setting env keys invalidates existing push subscriptions (clients must resubscribe).
- Upgrade flow: pull new code → `npm ci --omit=dev && npm ci --prefix client && npm run build` → restart the service. No schema migrations exist; changes to tables require a manual SQL migration.
- Scaling: presence, rate-limit buckets and call/socket state live in the Node process, and SQLite is a single file. For more than one instance you would need a shared database, a Socket.IO adapter (e.g. Redis) with sticky sessions, and shared rate limiting. That work is not done.

## 7. Operational checks

- `GET /api/health` → `{"ok":true}`; use it for uptime monitoring.
- `GET /api/config` → confirm `vapidPublicKey` is non-null and `iceServers` is what you expect.
- Admin console → stats card "Push service: Ready / Not configured" and storage usage.
- Cleanup job runs every 10 minutes: removes expired/deleted statuses and their media, and chat uploads older than 6 hours that no message references.
- Optional external TURN (e.g. coturn) for calls: add `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp` to `ICE_SERVERS` and configure credentials in your TURN deployment (the current `ICE_SERVERS` parser takes URLs only, so credential-bearing TURN URLs need the parser extended in `server/config.js`).


## 8. Deploying to a Node-friendly host (Render / Railway / Fly.io)

The repository ships a `Dockerfile` and host config files (`render.yaml`, `railway.json`, `fly.toml`, `docker-compose.yml`) so VYRO can run on any host that supports Docker and a persistent volume. The image builds the client and runs the Node server; SQLite, uploads, avatars and `vapid.json` live on the mounted `/data` volume.

### 8.1 Before you deploy

1. Pick a host and create an account (Render, Railway or Fly.io). Free tiers usually do not include a persistent disk; use a paid tier or attach a volume, otherwise the database and media are lost on redeploy.
2. Set these environment variables on the host (names match `server/config.js`):
   - `NODE_ENV=production`
   - `DATA_DIR=/data` (must match the volume mount path)
   - `PUBLIC_BASE_URL=https://your-domain` (the public HTTPS origin; used for links and push)
   - `PUSH_CONTACT=mailto:admin@your-domain` (a real contact address for VAPID)
   - Optional: `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (generate once and keep them; otherwise the server generates and stores them in `/data/vapid.json` — keep that file in backups)
   - Optional: `ICE_SERVERS` (add TURN entries for reliable calls)
   - Optional: `TRANSLATE_PROVIDER` / `TRANSLATE_URL` / `TRANSLATE_API_KEY`
3. Make sure the host exposes port 3000 (or sets `PORT`); the server binds `0.0.0.0` and reads `PORT`.

### 8.2 Render

- Connect the repository, choose "Blueprint" and point at `render.yaml`, or create a Web Service with runtime Docker.
- Add a Disk mounted at `/data` (Starter plan or higher). Free instances have no disk.
- Set the secrets/env vars listed above in the Render dashboard (Render does not read `render.yaml` env values marked `sync: false` from the repo).
- Health check path: `/api/health`. Deploy. First build takes a few minutes.
- Public URL: `https://vyro-xxxx.onrender.com` (or your custom domain).

### 8.3 Railway

- New project → Deploy from repo. Railway detects `railway.json` and builds the `Dockerfile`.
- Add a Volume mounted at `/data`.
- Set env vars in the service Variables tab.
- Public URL: generated by Railway; attach a custom domain in Settings.

### 8.4 Fly.io

```bash
fly launch --no-deploy          # creates app from fly.toml
fly volumes create vyro_data --region iad --size 10
fly secrets set PUBLIC_BASE_URL=https://vyro.fly.dev PUSH_CONTACT=mailto:admin@your-domain
fly deploy
```

Edit `app = "vyro"` in `fly.toml` to a unique name first.

### 8.5 After deploy (any host)

1. Open the public URL; register the first account.
2. Make that account admin from the host shell (or `fly ssh console` / Railway shell / Render shell):
   ```bash
   DATA_DIR=/data node scripts/make-admin.js <username> admin
   ```
3. Verify `GET https://your-domain/api/health` → `{"ok":true}` and `GET /api/config` shows a VAPID public key.
4. Test registration, E2EE chat, file upload, and Web Push on a real device (HTTPS is required for push and camera/mic).
5. Back up the whole `/data` volume regularly (database + WAL files + uploads + `vapid.json`).

### 8.6 Limits of this path

- Single Node process + single SQLite file: do not run more than one instance against the same volume, and do not scale horizontally without a shared database and a Socket.IO adapter (see §6).
- Calls need a TURN server for users behind restrictive NATs; the default config only ships STUN.
- Web Push on iOS requires the PWA to be added to the Home Screen.


## 9. Publishing to Google Play / Apple App Store (not done here)

The repository builds a PWA, not a store package. A PWA can be listed on Play Store via a Trusted Web Activity and on iOS via a wrapped WebView app, but both need accounts and tooling that were not available in the build environment. Remaining human steps:

**Common**
1. Deploy the server on a stable public HTTPS domain with a privacy policy and terms URL (drafts in this repo).
2. Install and test on a real phone (Add to Home Screen), including push (iOS requires the PWA to be added to the Home Screen for Web Push; on Android Chrome, push works after install/A2HS or with notification permission granted).
3. Provide store assets: 512×512 icon (`client/public/icons/icon-512.png` exists), feature graphic 1024×500 (not made), screenshots for phone and tablet (some phone-sized captures exist in `shots/`, retake on a device or emulator at store-required sizes), short/full description (draft in `STORE_LISTING.md`).

**Android (recommended path: Trusted Web Activity with Bubblewrap)**
4. Install JDK 17 and Android SDK command-line tools, a Google Play Console account (one-time fee), and a signing keystore (`keytool -genkeypair …`, keep it safe; never commit it).
5. `npm i -g @bubblewrap/cli` → `bubblewrap init --manifest https://chat.example.com/manifest.webmanifest` → adjust `assetlinks.json` (served at `https://chat.example.com/.well-known/assetlinks.json` with your signing key SHA-256 fingerprint) → `bubblewrap build` → upload the `.aab` to Play Console (internal testing, then production).
6. Play Console requires: app content questionnaire (data safety form — declare account data, messages, photos/media, identifiers; state that messages are E2EE and not readable by the developer), privacy policy URL, content rating, target audience, closed testing with real testers before production.

**iOS (needs a Mac with Xcode and an Apple Developer account, 99 USD/year)**
7. Either wrap the PWA in a `WKWebView` host app (push and background audio require extra native entitlements) or keep it as a Home Screen PWA and skip the App Store. App Store review commonly rejects thin web wrappers (guideline 4.2); a store-grade iOS app would need native capabilities beyond this scope.

**Alternative (preferred original stack): native Flutter + Firebase**
8. Install Flutter SDK, Android SDK + JDK 17 + Xcode, create a Firebase project with your Google account (Blaze plan for FCM/Storage), enable Phone/Email auth, Cloud Firestore, Storage and FCM.
9. Port the client screens to Flutter and the server logic to Firebase Functions/Firestore, or keep this server and use Flutter with FCM for push. For background call ringing you need FCM high-priority data messages plus native CallKit/ConnectionService integration and a TURN/SFU provider. None of this can be completed or verified without those accounts and SDKs.

**What cannot be delivered from this environment**: app store submissions, signing keys, store accounts, TWA/Apple builds, FCM server keys, and load testing at production scale.
