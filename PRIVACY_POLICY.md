# VYRO Privacy Policy (Draft)

> **Draft — not legal advice.** Replace every `[placeholder]` with real details (legal entity, address, contact email, jurisdiction, effective date) and have qualified counsel review this document before you publish VYRO or list it in an app store. The technical statements below describe how the software in this repository behaves by default.

Effective date: [DATE]
Controller: [LEGAL NAME], [ADDRESS], contact: [EMAIL]

## 1. What VYRO is

VYRO is a messaging service with end-to-end encrypted private and group chats, media sharing, calls, status updates and message translation. You create an account with a username and password; no phone number or email address is required by the software.

## 2. Information we store

**Account data:** username, display name, bio, profile photo (if you add one), your public encryption key, your encrypted (wrapped) private key, your recovery-code verification hash, password hash, account settings and privacy preferences, role and account status, creation time and last-seen time.

**Content and metadata:**
- Messages, captions, reactions, replies and forwarded references. Message text, media, voice notes and files are **end-to-end encrypted on your device** before they reach our server; we store only ciphertext, nonces, per-member key envelopes, and metadata such as sender, conversation, time, size and type. We cannot read your message content.
- Group membership, group name, description and photo.
- Status updates (text, photo or video) and who viewed them. Unlike chats, status content is **not end-to-end encrypted** and is visible to our server; it expires after 24 hours and is deleted.
- Attachments you upload: encrypted chat files (we cannot read them) and status media (not encrypted).
- Call records: who called whom, type (voice/video), time, duration and outcome. Call media is peer-to-peer (WebRTC) and is not recorded or relayed by us beyond connection signaling.
- Push notification subscriptions (browser push endpoint and keys) if you enable notifications. Push messages never contain message text ("New message", "Missed call").
- Reports you submit (reason and details you write) and moderation records (suspension reasons, internal notes, audit log of staff actions).

**Technical data:** IP address and request metadata may be logged by the server or hosting provider for security and operations, depending on configuration (`LOG_REQUESTS`). Session tokens are stored as hashes; the device label you see in Settings comes from your browser's user agent.

## 3. What we can and cannot see

We **cannot** read the text of chats, media, voice notes or files, or the content of your translation source beyond the moment of translation (see below). We **can** see account data, who talks to whom, when, how often, message sizes, group membership, status content, reactions, and moderation data. We cannot guarantee anonymity to other users: your username, display name and photo are visible to people you chat with, and your status may be visible to your contacts or everyone depending on your settings.

## 4. How we use information

- Operate the service: deliver messages and calls, store chats, sync across your devices, show unread counts and read receipts.
- Authenticate you, protect accounts and the service (rate limiting, abuse prevention, moderation of reports).
- Send notifications you enabled.
- Translate messages **when you ask for a translation** (or if you switch on automatic translation, which is off by default).
- Comply with legal obligations.

We do not sell personal data and we do not use message content for advertising (we cannot read it).

## 5. Translation

When you translate a message, your browser sends the decrypted text of that message to our translation endpoint, which forwards it to the configured translation provider — by default **Google Translate** (`translate.googleapis.com`). If you enable "Translate incoming messages automatically", text messages you receive are sent for translation automatically. The text is processed to return a translation and is not stored by us beyond a short in-memory cache. If the operator configures a self-hosted LibreTranslate instance, translation stays with that instance. See Google's privacy policy for its processing: https://policies.google.com/privacy. You can avoid translation entirely by not using the feature and keeping the setting off.

## 6. Calls

Voice and video calls use WebRTC; audio/video travels directly between the participants or through relays if configured, and is encrypted in transit with DTLS-SRTP. Our server handles only signaling and records the call metadata listed above.

## 7. Sharing

- With other users: your username, display name, bio, photo, public key, online/last-seen status (per your privacy settings), messages you send, status updates (per audience), and whether you read a message (if read receipts are on).
- With service providers: hosting provider (serves the app and stores data), push service of your browser (to deliver notifications, without message content), translation provider when you use translation.
- With authorities: only when legally required and only data we hold (we cannot provide message content we do not have). We will state this in transparency reports if we publish them.
- In a merger/acquisition or reorganisation, data may transfer subject to this policy.

## 8. Retention and deletion

- Messages stay in your account and in recipients' copies until you or the sender delete them for everyone, or a conversation is deleted for you. Delete-for-everyone removes ciphertext, attachments, reactions and receipts from our server.
- Status updates are deleted 24 hours after posting.
- Messages uploaded but never sent are removed after 6 hours.
- You can delete your account in Settings. Deletion removes your account, sessions, uploads you own, statuses and push subscriptions; messages you sent in other people's chats are removed with their attachments or shown as deleted/unknown where required for the other participants' history, depending on the implementation.
- Backups may retain copies for a limited backup cycle.

## 9. Security

Messages and files are encrypted in your browser using libsodium (X25519, XSalsa20-Poly1305, sealed boxes) with Argon2id-derived key wrapping. Passwords are hashed with scrypt. Sessions use random tokens stored as hashes. No method of transmission or storage is completely secure; see SECURITY.md for the threat model and known limitations, including that a compromised password or device can expose your messages.

## 10. Your choices and rights

- Edit your profile, privacy settings and notification settings at any time.
- Control who sees your last seen/online status, read receipts, typing indicator, status audience and who can add you to groups.
- Block users; report messages or users.
- Export is not built in; you can request a copy of the data we hold about you at [EMAIL].
- Depending on your jurisdiction (e.g. GDPR/UK GDPR, CCPA/CPRA), you may have rights of access, correction, deletion, restriction, portability and objection, and the right to complain to a supervisory authority. Contact [EMAIL].
- Deleting the account removes the encrypted keys and account data; because content is end-to-end encrypted, losing your password **and** recovery code means your messages cannot be recovered by us.

## 11. Children

VYRO is not directed to children under [13/16 depending on jurisdiction]. We do not knowingly collect data from children. Contact [EMAIL] to request removal.

## 12. International transfers

Data is stored on servers located in [REGION/COUNTRY]. If you use the service from another country, your data will be transferred there. Translation requests go to the translation provider's servers, which may be in other countries.

## 13. Changes

We will notify users of material changes in the app or by other reasonable means before they take effect and update the effective date above.

## 14. Contact

[LEGAL NAME], [ADDRESS], [EMAIL]
