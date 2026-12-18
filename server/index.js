import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { HttpError } from './auth.js';
import { initPush } from './push.js';
import { initRealtime } from './realtime.js';
import authRoutes from './routes/auth.js';
import meRoutes from './routes/me.js';
import userRoutes from './routes/users.js';
import conversationRoutes, { inviteRouter } from './routes/conversations.js';
import messageRoutes from './routes/messages.js';
import { attachmentsRouter, avatarsRouter, statusesRouter, cleanupStorage } from './routes/media.js';
import { miscRouter, adminRouter } from './routes/misc.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

if (config.logRequests) {
  app.use((req, res, next) => {
    const t = Date.now();
    res.on('finish', () => console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - t}ms`));
    next();
  });
}

/* security headers for the app shell and API */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  if (!req.path.startsWith('/api/attachments') && !req.path.startsWith('/api/avatars')) {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss: https://translate.googleapis.com; font-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'");
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/me', meRoutes);
app.use('/api/users', userRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/invites', inviteRouter);
app.use('/api/attachments', attachmentsRouter);
app.use('/api/avatars', avatarsRouter);
app.use('/api/statuses', statusesRouter);
app.use('/api/admin', adminRouter);
app.use('/api', miscRouter);
app.use('/api', messageRoutes);

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'API route not found.')));

/* serve the built PWA */
const dist = config.clientDist;
if (fs.existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js') || filePath.endsWith('index.html') || filePath.endsWith('manifest.webmanifest')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/api') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => res.status(200).type('text/plain').send('VYRO API is running. Build the client with: npm run build'));
}

/* error handler */
app.use((err, req, res, _next) => {
  if (res.headersSent) return;
  let status = err.status || 500;
  let code = err.code || 'SERVER_ERROR';
  let message = err.message || 'Something went wrong.';
  if (err.type === 'entity.parse.failed') { status = 400; code = 'BAD_JSON'; message = 'Request body is not valid JSON.'; }
  if (err.type === 'entity.too.large') { status = 413; code = 'TOO_LARGE'; message = 'Request is too large.'; }
  if (err.name === 'MulterError') { status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400; code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR'; message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : 'Upload failed.'; }
  if (!(err instanceof HttpError) && status >= 500) console.error('[error]', req.method, req.originalUrl, err);
  if (res.headersSent) return;
  if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
  res.status(status).json({ error: code, message });
});

const server = http.createServer(app);
initRealtime(server);
initPush();

const cleanupTimer = setInterval(() => {
  try { cleanupStorage(); } catch (e) { console.error('[cleanup]', e.message); }
}, 10 * 60 * 1000);
cleanupTimer.unref();
try { cleanupStorage(); } catch (e) { console.error('[cleanup]', e.message); }

server.listen(config.port, '0.0.0.0', () => {
  console.log(`VYRO server listening on http://0.0.0.0:${config.port} (${config.env})`);
});

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

export { app, server };
