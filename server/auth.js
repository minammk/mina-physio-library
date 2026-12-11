'use strict';
const { db, now, audit } = require('./db');
const { verifyToken } = require('./security');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function readToken(req, allowQuery) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  if (allowQuery && typeof req.query.token === 'string' && req.query.token) return req.query.token;
  return '';
}

/* Resolves the signed token to a live session row. The row, not the token, decides access. */
function authenticate(req, opts = {}) {
  const token = readToken(req, !!opts.allowQueryToken);
  if (!token) return { error: { status: 401, code: 'no_token', message: 'مطلوب تسجيل الدخول' } };
  const payload = verifyToken(token);
  if (!payload) return { error: { status: 401, code: 'bad_token', message: 'الجلسة غير صالحة' } };

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(payload.sid);
  if (!session) return { error: { status: 401, code: 'session_revoked', reason: 'unknown', message: 'تم إنهاء الجلسة' } };
  if (session.jti !== payload.jti) {
    return { error: { status: 401, code: 'session_revoked', reason: 'replaced', revoked_at: session.revoked_at, message: 'تم إنهاء الجلسة' } };
  }
  if (session.revoked_at) {
    return { error: { status: 401, code: 'session_revoked', reason: session.revoked_reason || 'revoked', revoked_at: session.revoked_at, message: 'تم إنهاء الجلسة' } };
  }
  if (new Date(session.expires_at).getTime() < Date.now()) {
    return { error: { status: 401, code: 'session_expired', message: 'انتهت صلاحية الجلسة' } };
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id);
  if (!user) return { error: { status: 401, code: 'no_user', message: 'الحساب غير موجود' } };
  if (user.status !== 'active') return { error: { status: 403, code: 'account_suspended', message: 'الحساب موقوف' } };

  // touch last_seen at most once a minute to keep writes cheap
  if (Date.now() - new Date(session.last_seen_at).getTime() > 60_000) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now(), session.id);
  }
  return { user, session };
}

function requireAuth(req, res, next) {
  const out = authenticate(req);
  if (out.error) return res.status(out.error.status).json(out.error);
  req.user = out.user; req.session = out.session;
  next();
}
function requireAuthWithQueryToken(req, res, next) {
  const out = authenticate(req, { allowQueryToken: true });
  if (out.error) return res.status(out.error.status).json(out.error);
  req.user = out.user; req.session = out.session;
  next();
}
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden', code: 'admin_only', message: 'هذه الصفحة للمشرفين فقط' });
  next();
}

/* Ends every other live session of a user. reason: new_device | suspended | password_change | logout_all */
function revokeOtherSessions(userId, keepSessionId, reason) {
  const info = db.prepare(
    `UPDATE sessions SET revoked_at = ?, revoked_reason = ?
     WHERE user_id = ? AND revoked_at IS NULL AND id <> ?`
  ).run(now(), reason, userId, keepSessionId || '');
  return info.changes;
}
function revokeAllSessions(userId, reason) {
  const info = db.prepare(`UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL`)
    .run(now(), reason, userId);
  return info.changes;
}

function createSession({ user, fingerprint, label, userAgent, ip, jti }) {
  const { newId } = require('./security');
  const { issueToken } = require('./security');
  const id = newId();
  const t = now();
  db.prepare(`INSERT INTO sessions(id,user_id,jti,device_fingerprint,device_label,user_agent,ip,created_at,last_seen_at,expires_at)
              VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(id, user.id, jti, fingerprint || null, label || 'جهاز غير معروف', userAgent || null, ip || null,
         t, t, new Date(Date.now() + SESSION_TTL_MS).toISOString());
  audit(user.id, 'session_created', `${label || 'unknown device'} fp=${(fingerprint || '').slice(0, 12)}`);
  const token = issueToken({ sid: id, uid: user.id, jti, ttlMs: SESSION_TTL_MS });
  return { id, token };
}

function deviceFromRequest(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const d = body.device && typeof body.device === 'object' ? body.device : {};
  const ua = req.headers['user-agent'] || '';
  const fp = typeof d.fingerprint === 'string' ? d.fingerprint.slice(0, 128) : null;
  const label = typeof d.label === 'string' && d.label.trim() ? d.label.trim().slice(0, 80) : guessDeviceLabel(ua);
  return { fingerprint: fp, label, userAgent: ua.slice(0, 300), ip: (req.ip || '').replace('::ffff:', '') };
}

function guessDeviceLabel(ua) {
  const s = String(ua);
  const os = /Android/i.test(s) ? 'Android' : /iPhone|iPad|iOS/i.test(s) ? 'iOS' : /Windows/i.test(s) ? 'Windows'
    : /Mac OS X/i.test(s) ? 'macOS' : /Linux/i.test(s) ? 'Linux' : 'جهاز';
  const br = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox'
    : /Safari\//.test(s) ? 'Safari' : 'متصفح';
  const mobile = /Mobile|Android|iPhone/i.test(s) ? ' - موبايل' : '';
  return `${br} على ${os}${mobile}`;
}

module.exports = {
  requireAuth, requireAuthWithQueryToken, requireAdmin, revokeOtherSessions, revokeAllSessions,
  createSession, deviceFromRequest, guessDeviceLabel, SESSION_TTL_MS, authenticate,
};
