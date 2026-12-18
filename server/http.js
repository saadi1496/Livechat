import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const blobsDir = path.join(config.uploadDir, 'blobs');
export const avatarsDir = path.join(config.uploadDir, 'avatars');
export const avatarNameRe = /^[a-zA-Z0-9_-]{16,64}\.(jpg|png|webp|gif)$/;
export const blobNameRe = /^[a-zA-Z0-9_-]{16,64}$/;
fs.mkdirSync(blobsDir, { recursive: true });
fs.mkdirSync(avatarsDir, { recursive: true });

export const IMAGE_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

export function saveAvatar(buffer, mime) {
  const ext = IMAGE_MIME[mime] || 'jpg';
  const name = crypto.randomBytes(16).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(avatarsDir, name), buffer);
  return '/api/avatars/' + name;
}
export function removeAvatar(url) {
  const name = String(url || '').split('/').pop();
  if (name && avatarNameRe.test(name)) fs.rm(path.join(avatarsDir, name), { force: true }, () => {});
}
export function blobPath(key) {
  return path.join(blobsDir, key);
}
export function writeBlob(key, buffer) {
  fs.writeFileSync(blobPath(key), buffer);
}
export function removeBlob(key) {
  if (key && blobNameRe.test(key)) fs.rm(blobPath(key), { force: true }, () => {});
}
export function removeAttachmentBlob(att) {
  if (att && att.blob_key) removeBlob(att.blob_key);
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
