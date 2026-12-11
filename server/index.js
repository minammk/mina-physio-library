'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const { ensureSeed } = require('./seed');
const { db } = require('./db');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const WEB_DIR = path.join(__dirname, '..', 'web', 'dist');

ensureSeed();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// baseline security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self'; connect-src 'self'; object-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'");
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

/* The Android build, served by the app itself: the member taps one link in Chrome instead of
   fetching an APK out of a chat, and the file is never behind the member login. */
const APK_PATH = path.join(__dirname, '..', 'assets', 'app', 'mina-physio-library.apk');
app.get('/app.apk', (req, res) => {
  if (!fs.existsSync(APK_PATH)) return res.status(404).json({ error: 'apk_missing' });
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="mina-physio-library.apk"');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.sendFile(APK_PATH);
});

app.use('/api/auth', require('./routes-auth').router);
app.use('/api/admin', require('./routes-admin').router);
app.use('/api', require('./routes-member').router);

app.use(express.static(WEB_DIR, { index: false, maxAge: '1h', setHeaders: (res, p) => {
  if (p.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
} }));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(WEB_DIR, 'index.html'));
});

app.use((req, res) => res.status(404).json({ error: 'not_found', path: req.path }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'file_too_large', message: 'الملف أكبر من 80 ميجا' });
  if (err && (err.message === 'unsupported_type' || err.code === 'LIMIT_UNEXPECTED_FILE')) {
    return res.status(415).json({ error: 'unsupported_type', message: 'نوع الملف غير مدعوم' });
  }
  console.error('[error]', err && err.stack || err);
  res.status(500).json({ error: 'server_error' });
});

const server = app.listen(PORT, () => {
  console.log(`[server] http://localhost:${PORT}  (admin: ${process.env.ADMIN_EMAIL || 'admin@mina-physio.local'})`);
});

process.on('SIGTERM', () => { server.close(() => { db.close(); process.exit(0); }); });
module.exports = app;
