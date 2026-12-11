'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_id INTEGER NOT NULL REFERENCES years(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  price INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  year_id INTEGER REFERENCES years(id),
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid','pending','approved','rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  jti TEXT NOT NULL,
  device_fingerprint TEXT,
  device_label TEXT,
  user_agent TEXT,
  ip TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS content (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('pdf','image','video','audio','link','pages')),
  section TEXT NOT NULL DEFAULT 'library' CHECK (section IN ('library','exams')),
  sensitive INTEGER NOT NULL DEFAULT 0,
  year_id INTEGER REFERENCES years(id),
  subject_id INTEGER REFERENCES subjects(id),
  stored_name TEXT,
  original_name TEXT,
  mime_type TEXT,
  size_bytes INTEGER,
  url TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_methods (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'wallet' CHECK (kind IN ('link','wallet')),
  value TEXT NOT NULL,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content_id INTEGER NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  stored_name TEXT NOT NULL,
  original_name TEXT,
  mime_type TEXT,
  size_bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pages_content ON content_pages(content_id, position);

CREATE TABLE IF NOT EXISTS entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'subject' CHECK (scope IN ('subject','year','all')),
  year_id INTEGER REFERENCES years(id) ON DELETE CASCADE,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE CASCADE,
  payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  granted_by INTEGER REFERENCES users(id),
  granted_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ent_user ON entitlements(user_id);

CREATE TABLE IF NOT EXISTS exam_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year_id INTEGER NOT NULL REFERENCES years(id) ON DELETE CASCADE,
  granted_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, year_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method_key TEXT NOT NULL,
  method_label TEXT,
  requested_subjects TEXT,
  amount TEXT,
  reference TEXT,
  note TEXT,
  proof_name TEXT,
  proof_mime TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  admin_note TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL, actor_id INTEGER, action TEXT NOT NULL, detail TEXT
);
`);

/* lightweight migrations so an older data/app.db keeps working */
function columns(table) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name); } catch { return []; }
}
if (!columns('users').includes('year_id')) db.exec('ALTER TABLE users ADD COLUMN year_id INTEGER REFERENCES years(id)');
if (!columns('content').includes('year_id')) db.exec('ALTER TABLE content ADD COLUMN year_id INTEGER REFERENCES years(id)');
if (!columns('content').includes('subject_id')) db.exec('ALTER TABLE content ADD COLUMN subject_id INTEGER REFERENCES subjects(id)');
if (!columns('content').includes('section')) db.exec("ALTER TABLE content ADD COLUMN section TEXT NOT NULL DEFAULT 'library'");
if (!columns('subjects').includes('price')) db.exec('ALTER TABLE subjects ADD COLUMN price INTEGER');
if (!columns('payments').includes('requested_subjects')) db.exec('ALTER TABLE payments ADD COLUMN requested_subjects TEXT');
if (!columns('content').includes('sensitive')) db.exec('ALTER TABLE content ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS idx_content_year ON content(year_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_subjects_year ON subjects(year_id)');

/* Mobile numbers are stored in one canonical form so a number can be used to sign in and
   can't be claimed by two accounts. Older rows are normalised once here. */
try {
  const { normalizePhone } = require('./phone');
  for (const row of db.prepare("SELECT id, phone FROM users WHERE phone IS NOT NULL AND phone <> ''").all()) {
    const canon = normalizePhone(row.phone);
    if (!canon || canon === row.phone) continue;
    const taken = db.prepare('SELECT id FROM users WHERE phone = ? AND id <> ?').get(canon, row.id);
    if (!taken) db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(canon, row.id);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_phone_unique ON users(phone) WHERE phone IS NOT NULL AND phone <> ''");
} catch (e) {
  console.error('[db] phone normalisation skipped:', e && e.message);
}

const now = () => new Date().toISOString();

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, value);
}
function audit(actorId, action, detail) {
  db.prepare('INSERT INTO audit(ts,actor_id,action,detail) VALUES(?,?,?,?)')
    .run(now(), actorId || null, action, detail ? String(detail) : null);
}

module.exports = { db, now, DATA_DIR, UPLOAD_DIR, getSetting, setSetting, audit };
