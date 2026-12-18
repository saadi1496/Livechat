# VYRO — Testing

This file records exactly what was executed and observed, and what was not. Nothing below is projected or assumed.

## 1. Automated integration tests

Command: `npm test` → `node --test --test-concurrency=1 tests/*.test.js` (Node 24). The suite starts its own server on a temporary port with a temporary data directory, so it does not touch `data/`.

Result at last run: **16 pass, 0 fail**.

Coverage (all through real HTTP requests and a real Socket.IO client):

1. Auth basics: register, duplicate username (case-insensitive), invalid username/password, login, logout, session listing, bad token rejection.
2. Username availability and reserved names.
3. Login/session lifecycle: `GET /api/me`, token validity, revoke session, password change invalidates other sessions.
4. User discovery/search and privacy: search hides email/password fields, never returns private keys or wrapped keys of others; last-seen/online respect privacy; `publicKey` is present.
5. Direct conversation creation, message send/fetch/list, ciphertext-only storage.
6. Realtime delivery over Socket.IO (recipient receives `message:new`), receipts, typing indicator, presence query/update.
7. Edit, delete-for-everyone, reactions (toggle, limits), blocks (block prevents direct messages in both directions).
8. Attachments: encrypted upload, member-only download, non-member denied, owner-only reuse in a message, oversize/type checks.
9. Groups: create, roles (promote/demote/remove), last-admin protections, invite link create/toggle/get/join, member add with privacy `addToGroups`, private system messages, group E2EE envelopes for members.
10. Per-chat settings: pin, archive, mute, hide/delete chat, unread counts and last-read watermark.
11. Statuses: text/photo posting, contact visibility, view recording, viewer list (author only), expiry enforcement, mute.
12. Calls signaling: invite/incoming/answer/answered/ICE/end/ended events, call history rows, reject/cancel paths, ring timeout handling.
13. Reports and admin RBAC: user report, non-staff denied, moderator can view/resolve, audit log, role change admin-only, suspension revokes sessions and blocks sending, moderator cannot suspend admin/staff, self-protection.
14. Translation endpoint: explicit translation of Spanish text to English (network to Google translate endpoint required; test asserts the response shape and content; if the network is blocked, this test would fail rather than silently pass).
15. Password change and recovery flow: recovery begins with the hashed code, complete re-wraps the same public key, old sessions revoked, wrong code rejected.
16. Account deletion and socket authentication: deleted account cannot log in, sockets without valid tokens are rejected, suspended user can still read the notice and delete the account.

Run the same command after any server change. The tests do not cover the client UI (covered separately below), Web Push delivery, or real WebRTC media.

## 2. Client static checks and build

- `cd client && npx tsc --noEmit` — passes.
- `npm --prefix client run build` (runs `tsc --noEmit && vite build`) — passes; production bundle ≈ 914 KB JS (gzip ≈ 299 KB), 55 KB CSS.
- PWA assets served by the running server: `/manifest.webmanifest` (200, `application/manifest+json`), `/sw.js` (200, JavaScript), `/icons/icon-192.png`, `/icons/icon-512.png`, `/logo.svg` (200).

## 3. Browser verification (Playwright, real headless Chromium, two isolated sessions)

Environment: server running on `http://0.0.0.0:3000` with a fresh `data/` directory; the cloud preview URL over HTTPS was used from the sandboxed browser. Two independent browser contexts were used so that two accounts have separate storage and sockets. Accounts created through the UI: `@maya` (Maya Chen) and `@leo` (Leo Park). All checks below were performed through the real UI and real backend; screenshots are in `shots/`.

| Area | What was done | Observed result | Screenshot |
| --- | --- | --- | --- |
| Auth screen | Opened fresh app, created account via "Create account" tab | Account created; `@maya is available` hint shown; no console errors | `shots/01-auth-desktop.png` |
| Recovery code | After registration, recovery panel shown | Code `VYRO-…` displayed, checkbox required; "Continue to VYRO" proceeds to the app | `shots/03-recovery.png` |
| Home (desktop) | First login at 1400×900 | Clean layout, chat list empty state, no overflow | `shots/04-home-desktop.png` |
| Two-user encrypted chat | Maya found Leo via "New chat" → Message, sent "Hey Leo! This message is end-to-end encrypted. 🔐"; Leo (separate context) logged in | Leo's list showed "Maya Chen" with preview and unread badge 1; opening the chat decrypted the exact text; Leo replied; Maya received the reply live; Leo sent a Spanish message and Maya translated it | `shots/06-maya-thread.png`, `shots/07-leo-thread.png` |
| Server-side E2EE check | Queried `data/vyro.db` directly for message rows | `hasPlaintextHello=false` for both messages; `cipher` holds base64 ciphertext, `envelopes` holds per-user keys only | — |
| Receipts & typing | Observed Maya's message ticks and Leo typing | Tick title "Read"; list preview "typing…" while Leo typed | `shots/06-maya-thread.png` |
| Translation | Spanish text "Hola Maya, ¿cómo estás hoy?" translated via message menu | Bubble showed "Hello Maya, how are you today?" with "Translated from Spanish · Show original"; not shown to Leo (per-user) | `shots/08-translation.png`, `shots/09-maya-actions.png` |
| Reply | Maya replied to the translated message | Leo's view showed the reply quote with the original text and author | (covered by deleted state; verified in DOM before deletion) |
| Reaction | Maya reacted ❤️ to Leo's message | Reaction appeared for Maya; arrived on Leo's copy of his own message (`❤️`) live | `shots/09-maya-actions.png`, `shots/10-leo-actions.png` |
| Edit | Maya edited her first message | Prefill shown; edited text stored (ciphertext replaced); "edited" marker on both sides; Leo saw the new text | `shots/09-maya-actions.png`, `shots/10-leo-actions.png` |
| Delete for everyone | Maya deleted her reply | Both sides showed "This message was deleted" | `shots/09-maya-actions.png`, `shots/10-leo-actions.png` |
| Encrypted image | Maya attached a 512×512 PNG | Sent encrypted; decrypted to a `blob:` URL on both sides with natural size 512×512; row preview "Photo" for Leo; server DB has no plaintext | `shots/09-maya-actions.png`, `shots/10-leo-actions.png` |
| Group chat | Maya created "Weekend crew" with Leo via "New group" | System line "Maya Chen created the group", "2 members"; group text delivered live and decrypted by Leo; Leo's reply decrypted by Maya | `shots/11-group-maya.png`, `shots/12-group-leo.png` |
| Status | Maya posted a text status; Leo opened the Status tab and viewed it; Maya checked viewers | Leo saw the status card, opened the viewer, text matched; unviewed ring cleared; Maya's viewer list showed "1 view" and "Leo Park @leo"; a second context saw "No status updates" for Leo's own | `shots/13-status-mine.png`, `shots/14-status-viewer.png`, `shots/15-status-viewers.png` |
| Voice/call failure handling (no devices) | Clicked voice-call button and record button in the sandbox browser | Call showed toast "No camera or microphone was found on this device."; voice record showed "No microphone was found on this device." toast; no crash, no console error | `shots/16-no-media.png` |
| Dark theme | Settings → Appearance → Dark | `html[data-theme="dark"]` applied; chat and settings re-rendered in dark palette | `shots/17-dark-group.png`, `shots/18-dark-settings.png` |
| Mobile layout (390×844) | iPhone-sized context, logged in as Leo; chats list, thread, status, calls, bottom nav | No horizontal overflow on any checked screen (`scrollWidth == innerWidth == 390`); bottom navigation visible, desktop rail hidden; layout fits | `shots/19-mobile-chats.png`, `shots/20-mobile-thread.png`, `shots/21-mobile-status.png`, `shots/22-mobile-calls.png` |
| Report flow | Leo reported Maya's edited message (Harassment) from the message menu | Toast "Report sent to the VYRO moderation team."; report appeared in admin queue for `@maya` with reason, details, reporter/target and "Message ref … (content is encrypted and not visible to staff)" | `shots/23-admin-reports.png` |
| Admin console | Granted Maya `admin` with `scripts/make-admin.js`; opened Settings → Open console | Header "Role: admin · private message content is never available here"; 12 stat cards populated; resolve-with-note worked; card moved to Resolved; audit log recorded the action; Users tab listed both accounts with roles; plaintext message text was absent from the admin view | `shots/23-admin-reports.png`, `shots/24-admin-users.png` |
| Forwarding | Maya forwarded Leo's group message to their direct chat | Toast "Forwarded to 1 chat."; direct chat showed "Forwarded · Leo Park" with the text | `shots/25-forwarded.png` |
| Console errors | Collected `pageerror` and console errors throughout all runs | None on the main flows | — |

### Bug found and fixed during browser verification

- **Conversation members had no public key** → the first attempt to send a direct message failed with "This contact has no encryption key yet." The member query in `server/helpers.js` now selects `u.public_key`. Verified by the successful two-way message flow above; `npm test` still passes 16/16.
- **Read-receipt render loop**: `markRead` always created new conversation objects and the thread effect depended on the whole conversation object, so marking a chat read re-triggered itself and saturated the page. Fixed by making `markRead` a no-op when nothing changes and limiting the effect dependencies to primitives (`client/src/state.tsx`, `client/src/screens/Thread.tsx`). Confirmed by normal responsive behaviour afterwards.

## 4. Not verified (and why)

| Item | Status | Reason / what would be needed |
| --- | --- | --- |
| Live audio/video call media between two peers | **Not verified** | The sandbox browser reports `NotFoundError: Requested device not found` for `getUserMedia` (no camera/microphone devices, no fake-device flags available through the preview tool). The server-side signaling events and call history are covered by automated tests; the UI failure path was verified. To verify end-to-end, run two browsers on machines with a microphone/camera (or Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`) against the running server and check `CallOverlay`. |
| Voice-note recording and playback | **Not verified** | Same missing microphone. The encrypted audio message pipeline shares code with encrypted file messages (verified), but `MediaRecorder` capture and waveform rendering were not exercised. |
| Web Push delivery to a real device/browser | **Not verified** | Needs a real push subscription and push service reachability; VAPID key generation and the subscription endpoint were exercised at the API level (`/api/config` returns a key; push routes tested), and push payloads are content-free by code inspection. |
| PWA install prompt and offline reload | **Not verified** | Manifest/service worker are served and registered by structure, but installation on a real Android/iOS device and offline behaviour were not exercised. |
| Group invite link end-to-end in the browser | **Partly verified** | Invite creation/toggle/get/join and privacy rules are covered by automated tests; the `?invite=` UI dialog was not clicked through in the browser. |
| Password change and recovery through the UI | **Not verified in UI** | Fully covered by automated tests (recovery with hashed code, re-wrap with same public key, session revocation). Browser UI path not re-run. |
| Account deletion through the UI | **Not verified in UI** | Covered by automated tests. |
| Avatars and group photo upload via UI | **Not verified in UI** | Endpoints are covered only partly by API tests; UI file check was not run. |
| Block/unblock through UI | **Not verified in UI** | API-level block behaviour is covered by tests. |
| Reports "Start reviewing" / Dismiss buttons | **Start reviewing / Resolve verified**; Dismiss not clicked (same handler as Resolve) | — |
| Load, soak, concurrency and large-group performance | **Not tested** | Single-process SQLite design; no load-test harness was run. |
| Native Android/iOS build | **Not produced** | No Flutter/Java/Android SDK/Xcode/signing credentials in the environment. |
| Accessibility audit (screen reader, keyboard-only) | **Not performed** | Labels and roles exist on controls, but no audit tool was run. |
| Cross-browser (Firefox/Safari) | **Not tested** | Verified in Chromium only. |

## 5. How to reproduce the checks

```bash
npm run setup                 # install + build
npm test                      # 16 integration tests on a temp data dir
cd client && npx tsc --noEmit # typecheck

# manual browser session
rm -rf data && npm start      # fresh database on :3000
# open two browser profiles/windows at http://localhost:3000, register two users
# tip: node scripts/make-admin.js <username> admin  (while the server can stay running)
```

Screenshots referenced above are in `shots/` (excluded from version control by `.gitignore`).
