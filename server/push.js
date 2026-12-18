import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { config } from './config.js';
import { q } from './db.js';

let vapid = null;
let enabled = false;
let lastError = '';

export function initPush() {
  let pub = process.env.VAPID_PUBLIC_KEY;
  let priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    const file = path.join(config.dataDir, 'vapid.json');
    if (fs.existsSync(file)) {
      ({ publicKey: pub, privateKey: priv } = JSON.parse(fs.readFileSync(file, 'utf8')));
    } else {
      const keys = webpush.generateVAPIDKeys();
      pub = keys.publicKey;
      priv = keys.privateKey;
      fs.writeFileSync(file, JSON.stringify({ publicKey: pub, privateKey: priv }), { mode: 0o600 });
    }
  }
  vapid = { publicKey: pub };
  try {
    webpush.setVapidDetails(config.pushContact, pub, priv);
    enabled = true;
  } catch (e) {
    enabled = false;
    lastError = e.message;
    console.error('[push] VAPID setup failed:', e.message);
  }
}

export function getVapidPublicKey() {
  return vapid ? vapid.publicKey : null;
}

/** Send a privacy-safe push to every device of a user. Payload never includes message text. */
export async function sendPush(userId, payload) {
  if (!enabled) return { sent: 0, failed: 0 };
  const subs = q.all('SELECT * FROM push_subscriptions WHERE user_id = ?', userId);
  let sent = 0, failed = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: payload.type === 'call' ? 60 : 3600, urgency: payload.type === 'call' ? 'high' : 'normal' },
      );
      sent++;
    } catch (e) {
      failed++;
      const code = e && e.statusCode;
      if (code === 404 || code === 410) q.run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
      else lastError = String(e.message || e).slice(0, 200);
    }
  }
  return { sent, failed };
}

export function pushStatus() {
  return { enabled, error: lastError || null };
}
