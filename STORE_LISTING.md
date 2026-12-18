# VYRO — Store Listing (Draft)

Draft copy for Google Play and the Apple App Store. Replace `[placeholders]` and confirm every claim against the actual build before publishing. VYRO is currently a PWA, not a submitted store package — see [DEPLOYMENT.md](DEPLOYMENT.md) §8.

## App identity

- **Name:** VYRO — Private Messenger (30 characters or fewer; short name "VYRO")
- **Package / bundle id (suggested):** `app.vyro.messenger` (must match the domain used for the Android TWA)
- **Category:** Communication (Play) / Social Networking (App Store)
- **Website:** `https://[your-domain]`
- **Privacy policy URL:** `https://[your-domain]/privacy` (publish `PRIVACY_POLICY.md` there)
- **Terms URL:** `https://[your-domain]/terms`
- **Support email:** `[support@your-domain]`

## Short description (Play, ≤ 80 chars)

`End-to-end encrypted chats, calls, groups and status — no phone number.`

## Full description (Play, ≤ 4000 chars)

```
VYRO is a private messenger built for everyday conversations across the world. No phone number is needed: pick a username, and start chatting.

PRIVATE BY DESIGN
• End-to-end encrypted private chats and group chats — messages and files are encrypted on your device with libsodium (X25519 + XSalsa20-Poly1305), so the VYRO server cannot read them.
• Photos, videos, voice notes and files up to 30 MB are encrypted before upload.
• Encrypted key backup wrapped with your password and a one-time recovery code, so you can sign in on a new device.

EVERYTHING YOU NEED TO STAY IN TOUCH
• Realtime private and group chats with replies, edits, reactions, forwarding, typing indicators and read receipts.
• Voice notes and encrypted file sharing.
• Voice and video calls (WebRTC) with call history.
• 24-hour status updates with text, photos or videos and a viewer list.
• Message translation in 30+ languages — only when you ask for it (translation sends the decrypted text of that message to the configured translation service).
• Discover people by @username and start a chat instantly.

YOUR CHATS, YOUR RULES
• Control who sees your last seen/online status, read receipts and typing indicator.
• Choose who can see your status and who can add you to groups.
• Block and report users; moderators can act on reports without reading anyone's encrypted messages.
• Light and dark themes; works on phones, tablets and computers as an installable web app.

GOOD TO KNOW
• No ads and no tracking analytics.
• Push notifications never show message text on the lock screen.
• You need a device with a modern browser to install the app; calls need a microphone/camera and an internet connection.
• Translation uses Google Translate by default or a self-hosted LibreTranslate server; automatic translation is off unless you turn it on.
• Group members added later cannot read messages sent before they joined.
```

## Keywords / tags

`messenger, private chat, encrypted chat, end-to-end encryption, secure messaging, voice call, video call, group chat, status, translation, no phone number, privacy`

## What's new (first release)

```
First release: end-to-end encrypted chats and groups, encrypted media and voice notes, voice/video calls, 24-hour status, message translation, dark mode and a responsive web app you can install on your phone.
```

## Screenshots needed

Phone (Play: 2–8 images, 16:9 or 9:16, min 1080 px; App Store: 6.7" and 6.5" required sets). Capture from the real app with demo accounts on a clean database:

1. Chats list with two conversations, light theme — caption: "Private chats and groups in one place"
2. Encrypted thread with a translated message and a reaction — caption: "Automatic translation when you need it"
3. Photo message decrypted in chat — caption: "Photos and files encrypted before upload"
4. Group chat with members — caption: "Encrypted group chats"
5. Status viewer — caption: "24-hour status updates"
6. Incoming or active call screen — caption: "Voice and video calls" (needs a device with camera/mic)
7. Dark theme settings — caption: "Light and dark themes"
8. Mobile chats list — caption: "No phone number needed"

Existing captures in `shots/` (1024×744 desktop and 780×1688 @2x mobile) can guide composition, but retake at store-required sizes on a clean build. Do not include third-party trademarks or real personal data in screenshots.

## Graphic assets checklist

| Asset | Requirement | Status |
| --- | --- | --- |
| App icon | 512×512 PNG (Play), 1024×1024 (App Store) | 512 available at `client/public/icons/icon-512.png`; Apple touch icon 180×180 exists; a 1024×1024 export is still needed for the App Store |
| Adaptive icon foreground/background (Android) | 432×432 foreground with safe zone | Not made — `icon-maskable-512.png` exists for PWA maskable use |
| Feature graphic (Play) | 1024×500 PNG/JPG, no alpha | Not made |
| Phone screenshots | See list above | Not made at store sizes (working captures exist in `shots/`) |
| Tablet screenshots | 7"/10" (optional for Play, required for iPad if supporting iPad) | Not made |
| Promo video | Optional | None |
| App Store 6.7" / 6.5" screenshots | Required if submitting to iOS | Not made |

## Data safety / privacy nutrition label answers (draft, verify before submitting)

- **Data collected:** Account info (username, display name, bio, photo, public key, encrypted private key), messages and media stored as ciphertext, status content (plaintext), contacts/group membership, app activity metadata (timestamps, sizes, call logs), diagnostics if request logging is enabled.
- **Data encrypted in transit:** Yes (HTTPS/WSS, DTLS-SRTP for calls).
- **Data encrypted at rest on server:** Message content and chat media only as ciphertext produced by the client (the server cannot decrypt); other data (status media, profile data, metadata) relies on host disk controls — see SECURITY.md.
- **Can users request deletion:** Yes, delete account in Settings; contact [EMAIL].
- **Data shared with third parties:** Translation provider (text of translated messages at user request), browser push service (notification endpoints, no message content), hosting provider.
- **Sold:** No.
- **Ads / tracking:** None.

## Review notes to provide the store

- Provide a working demo account or note that registration is open on the public server (`https://[your-domain]`). Two accounts are needed to see chat/call features.
- If submitting a Trusted Web Activity, ensure `https://[your-domain]/.well-known/assetlinks.json` is served and Digital Asset Links verification passes (`adb shell pm get-app-links app.vyro.messenger`).
- Explain encryption in review notes: messages are E2EE; moderators act on user reports and metadata only.
- Declare microphone/camera usage strings (iOS `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`) and Android `RECORD_AUDIO`/`CAMERA` permissions only if a native wrapper requests them.

## Honest store-readiness gaps

- No native package has been built or signed.
- Call and voice-note screenshots require a device with microphone/camera (not available in the build environment).
- Store accounts, signing keys, feature graphics and final screenshots are human-owned steps listed in [DEPLOYMENT.md](DEPLOYMENT.md) and [PROGRESS.md](PROGRESS.md).
