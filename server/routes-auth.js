'use strict';
const express = require('express');
const { db, now, audit, getSetting } = require('./db');
const { hashPassword, verifyPassword, randomToken } = require('./security');
const { createSession, deviceFromRequest, revokeOtherSessions, revokeAllSessions, requireAuth } = require('./auth');
const { normalizePhone, isValidPhone } = require('./phone');

const router = express.Router();

/* simple in-memory throttle: 8 failed attempts per email+ip per 10 minutes */
const attempts = new Map();
function throttled(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > 10 * 60_000) { attempts.delete(key); return false; }
  return rec.count >= 8;
}
function noteFailure(key) {
  const rec = attempts.get(key) || { first: Date.now(), count: 0 };
  rec.count += 1; attempts.set(key, rec);
}

function publicUser(u) {
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, status: u.status,
    payment_status: u.payment_status, year_id: u.year_id || null, created_at: u.created_at,
  };
}

function payInfo() {
  const methods = db.prepare(
    `SELECT key, label, kind, value, note FROM payment_methods WHERE active = 1 ORDER BY sort_order, label`
  ).all();
  return { amount_note: getSetting('amount_note'), contact_note: getSetting('contact_note'), methods };
}

router.post('/register', (req, res) => {
  const { name, email, password, phone } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanName.length < 2) return res.status(400).json({ error: 'invalid_name', message: 'الاسم مطلوب' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) return res.status(400).json({ error: 'invalid_email', message: 'البريد الإلكتروني غير صحيح' });
  if (String(password || '').length < 8) return res.status(400).json({ error: 'weak_password', message: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل' });
  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (exists) return res.status(409).json({ error: 'email_taken', message: 'هذا البريد مسجل بالفعل' });

  // the mobile is optional, but if it is given it must be usable and belong to nobody else
  const rawPhone = String(phone || '').trim();
  let cleanPhone = null;
  if (rawPhone) {
    cleanPhone = normalizePhone(rawPhone);
    if (!isValidPhone(cleanPhone)) {
      return res.status(400).json({ error: 'invalid_phone', message: 'رقم الموبايل غير صحيح' });
    }
    if (db.prepare('SELECT id FROM users WHERE phone = ?').get(cleanPhone)) {
      return res.status(409).json({ error: 'phone_taken', message: 'الرقم ده مسجل على حساب تاني، استخدم رقم مختلف أو كلم المشرف' });
    }
  }

  const t = now();
  const info = db.prepare(`INSERT INTO users(name,email,phone,password_hash,role,status,payment_status,created_at,updated_at)
                           VALUES(?,?,?,?,'member','active','unpaid',?,?)`)
    .run(cleanName, cleanEmail, cleanPhone, hashPassword(String(password)), t, t);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  audit(user.id, 'register', cleanEmail);

  const dev = deviceFromRequest(req);
  const session = createSession({ user, ...dev, jti: randomToken() });
  res.status(201).json({ token: session.token, user: publicUser(user), pay: payInfo() });
});

router.post('/login', (req, res) => {
  const body = req.body || {};
  // one field takes either: an email, or a mobile number in any of the usual shapes
  const identifier = String(body.identifier != null ? body.identifier : (body.email || '')).trim();
  const password = String(body.password || '');
  const key = `${identifier.toLowerCase()}|${req.ip}`;
  if (throttled(key)) return res.status(429).json({ error: 'too_many_attempts', message: 'محاولات كثيرة، جرب بعد شوية' });

  const user = identifier.includes('@')
    ? db.prepare('SELECT * FROM users WHERE email = ?').get(identifier.toLowerCase())
    : (() => {
      const phone = normalizePhone(identifier);
      return phone ? db.prepare('SELECT * FROM users WHERE phone = ?').get(phone) : null;
    })();
  if (!user || !verifyPassword(password, user.password_hash)) {
    noteFailure(key);
    return res.status(401).json({ error: 'bad_credentials', message: 'البريد أو الموبايل أو كلمة المرور غير صحيحة' });
  }
  if (user.status !== 'active') return res.status(403).json({ error: 'account_suspended', message: 'الحساب موقوف، كلم المشرف' });

  const dev = deviceFromRequest(req);
  const jti = randomToken();
  // 1) create the new session, 2) revoke every other live session server-side.
  const session = createSession({ user, ...dev, jti });
  const kicked = revokeOtherSessions(user.id, session.id, 'new_device');
  if (kicked > 0) audit(user.id, 'session_replaced', `kicked=${kicked} new=${dev.label}`);
  attempts.delete(key);

  res.json({ token: session.token, user: publicUser(user), pay: payInfo(), kicked_sessions: kicked });
});

router.post('/logout', requireAuth, (req, res) => {
  db.prepare('UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ?').run(now(), 'logout', req.session.id);
  audit(req.user.id, 'logout', req.session.device_label);
  res.json({ ok: true });
});

router.post('/logout-all', requireAuth, (req, res) => {
  const n = revokeAllSessions(req.user.id, 'logout_all');
  audit(req.user.id, 'logout_all', `revoked=${n}`);
  res.json({ ok: true, revoked: n });
});

/* The member sets, changes or clears their own mobile. The mobile is optional, and it is
   what the watermark prints and what they can sign in with, so it must stay unique. */
router.put('/me/phone', requireAuth, (req, res) => {
  const raw = String((req.body || {}).phone == null ? '' : (req.body || {}).phone).trim();
  let clean = null;
  if (raw) {
    clean = normalizePhone(raw);
    if (!isValidPhone(clean)) return res.status(400).json({ error: 'invalid_phone', message: 'رقم الموبايل غير صحيح' });
    const owner = db.prepare('SELECT id FROM users WHERE phone = ? AND id <> ?').get(clean, req.user.id);
    if (owner) return res.status(409).json({ error: 'phone_taken', message: 'الرقم ده مسجل على حساب تاني' });
  }
  db.prepare('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?').run(clean, now(), req.user.id);
  audit(req.user.id, clean ? 'phone_updated' : 'phone_cleared', clean || '');
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, user: publicUser(fresh) });
});

router.get('/me', requireAuth, (req, res) => {
  const devices = db.prepare(`SELECT id, device_label, device_fingerprint, ip, created_at, last_seen_at, revoked_at, revoked_reason
                              FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`).all(req.user.id);
  const payment = db.prepare(`SELECT id, method_key, method_label, amount, reference, note, status, admin_note, reviewed_at, created_at
                              FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`).get(req.user.id) || null;
  res.json({
    user: publicUser(req.user),
    session: {
      id: req.session.id, device_label: req.session.device_label,
      device_fingerprint: req.session.device_fingerprint, created_at: req.session.created_at,
      last_seen_at: req.session.last_seen_at,
    },
    devices: devices.map((d) => ({ ...d, current: d.id === req.session.id })),
    payment,
    pay: payInfo(),
  });
});

module.exports = { router, payInfo, publicUser };
