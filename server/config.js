import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(import.meta.dirname, '..');
const dataDir = process.env.DATA_DIR || path.join(ROOT, 'data');

export const config = {
  root: ROOT,
  clientDist: path.join(ROOT, 'client', 'dist'),
  port: Number(process.env.PORT || 3000),
  dataDir,
  dbFile: process.env.DB_FILE || path.join(dataDir, 'vyro.db'),
  uploadDir: process.env.UPLOAD_DIR || path.join(dataDir, 'uploads'),
  publicBaseUrl: process.env.PUBLIC_BASE_URL || '',
  env: process.env.NODE_ENV || 'development',
  sessionTtlMs: 30 * 24 * 3600 * 1000,
  maxUploadBytes: 30 * 1024 * 1024,
  maxAvatarBytes: 5 * 1024 * 1024,
  callRingMs: 35_000,
  statusTtlMs: 24 * 3600 * 1000,
  translateProvider: process.env.TRANSLATE_PROVIDER || 'google',
  translateUrl: process.env.TRANSLATE_URL || '',
  translateKey: process.env.TRANSLATE_API_KEY || '',
  iceServers: (process.env.ICE_SERVERS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302')
    .split(',').map((s) => s.trim()).filter(Boolean).map((urls) => ({ urls })),
  pushContact: process.env.PUSH_CONTACT || 'mailto:admin@vyro.app',
  logRequests: process.env.LOG_REQUESTS === '1',
};

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });
