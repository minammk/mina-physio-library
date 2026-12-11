'use strict';
const crypto = require('crypto');

const SECRET = process.env.SESSION_SECRET || 'dev-only-secret-change-me';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/* ---------- password hashing: scrypt, per-user salt, constant-time compare ---------- */
function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(plain, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(plain, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(plain, salt, expected.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

/* ---------- signed session tokens ----------
   token = base64url(JSON payload) + "." + base64url(HMAC-SHA256)
   The signature proves the server issued the token. The session row is the authority:
   a token whose session row is revoked is rejected even though it is validly signed.
   That is what makes "sign in on device B kicks device A" a server-side decision. */
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', SECRET).update(data).digest();

function issueToken({ sid, uid, jti, ttlMs }) {
  const payload = { sid, uid, jti, iat: Date.now(), exp: Date.now() + ttlMs };
  const body = b64u(JSON.stringify(payload));
  return `${body}.${b64u(sign(body))}`;
}
function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = sign(body);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
  return payload;
}

function newId() { return crypto.randomUUID(); }
function randomToken(n = 24) { return crypto.randomBytes(n).toString('base64url'); }
function sha256(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }

module.exports = { hashPassword, verifyPassword, issueToken, verifyToken, newId, randomToken, sha256 };
