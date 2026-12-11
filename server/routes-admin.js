'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, now, audit, UPLOAD_DIR, getSetting, setSetting } = require('./db');
const { requireAuth, requireAdmin, revokeAllSessions } = require('./auth');
const { randomToken } = require('./security');
const { upload } = require('./upload');
const { normalizePhone, isValidPhone } = require('./phone');
const { contentRow } = require('./routes-member');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get('/overview', (req, res) => {
  const one = (sql, ...args) => db.prepare(sql).get(...args).n;
  res.json({
    members: one(`SELECT count(*) n FROM users WHERE role='member'`),
    approved: one(`SELECT count(*) n FROM users WHERE role='member' AND payment_status='approved'`),
    pending_payments: one(`SELECT count(*) n FROM payments WHERE status='pending'`),
    content: one(`SELECT count(*) n FROM content`),
    active_sessions: one(`SELECT count(*) n FROM sessions WHERE revoked_at IS NULL AND expires_at > ?`, now()),
    locked_members: one(`SELECT count(*) n FROM users WHERE role='member' AND payment_status<>'approved'`),
  });
});

/* ---------- payments ---------- */
router.get('/payments', (req, res) => {
  const status = String(req.query.status || 'pending');
  const rows = db.prepare(`SELECT p.*, u.name AS member_name, u.email AS member_email, u.payment_status AS member_payment_status
                           FROM payments p JOIN users u ON u.id = p.user_id
                           WHERE (? = 'all' OR p.status = ?)
                           ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.created_at DESC`).all(status, status);
  const subs = db.prepare('SELECT s.id, s.label, s.price, y.label AS year_label FROM subjects s JOIN years y ON y.id = s.year_id').all();
  res.json({
    items: rows.map((r) => {
      let ids = [];
      try { ids = r.requested_subjects ? JSON.parse(r.requested_subjects) : []; } catch { ids = []; }
      return {
        ...r,
        has_proof: !!r.proof_name,
        proof_url: r.proof_name ? `/api/admin/payments/${r.id}/proof` : null,
        proof_name: undefined,
        subjects: ids.map((id) => subs.find((x) => x.id === id)).filter(Boolean),
        all_subjects: subs,
      };
    }),
  });
});

router.get('/payments/:id/proof', (req, res) => {
  const row = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!row || !row.proof_name) return res.status(404).json({ error: 'not_found' });
  const abs = path.resolve(UPLOAD_DIR, row.proof_name);
  if (!abs.startsWith(path.resolve(UPLOAD_DIR) + path.sep) || !fs.existsSync(abs)) return res.status(404).json({ error: 'file_missing' });
  res.setHeader('Content-Type', row.proof_mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.sendFile(abs);
});

router.post('/payments/:id/approve', (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const t = now();
  const note = String((req.body || {}).admin_note || '').trim().slice(0, 500) || null;
  const yearId = Number((req.body || {}).year_id) || null;
  // the admin may correct the student's selection (the transfer can differ from what was requested)
  let subjectIds = null;
  if (Array.isArray((req.body || {}).subject_ids)) {
    subjectIds = req.body.subject_ids.map(Number).filter((n) => Number.isFinite(n));
  } else if (p.requested_subjects) {
    try { subjectIds = JSON.parse(p.requested_subjects).map(Number).filter((n) => Number.isFinite(n)); } catch { subjectIds = []; }
  }
  const expiresAt = String((req.body || {}).expires_at || '').trim() || null;
  db.transaction(() => {
    db.prepare(`UPDATE payments SET status='approved', admin_note=?, reviewed_by=?, reviewed_at=? WHERE id=?`)
      .run(note, req.user.id, t, id);
    db.prepare(`UPDATE users SET payment_status='approved', updated_at=? WHERE id=?`).run(t, p.user_id);
    if (yearId && db.prepare('SELECT id FROM years WHERE id = ?').get(yearId)) {
      db.prepare('UPDATE users SET year_id = ? WHERE id = ?').run(yearId, p.user_id);
    }
    if (subjectIds && subjectIds.length) {
      db.prepare('UPDATE payments SET requested_subjects = ? WHERE id = ?').run(JSON.stringify(subjectIds), id);
      for (const sid of subjectIds) {
        const sb = db.prepare('SELECT * FROM subjects WHERE id = ?').get(sid);
        if (!sb) continue;
        const dup = db.prepare('SELECT id FROM entitlements WHERE user_id = ? AND subject_id = ? AND revoked_at IS NULL').get(p.user_id, sid);
        if (dup) continue;
        db.prepare(`INSERT INTO entitlements(user_id,scope,year_id,subject_id,payment_id,granted_by,granted_at,expires_at)
                    VALUES(?,'subject',?,?,?,?,?,?)`)
          .run(p.user_id, sb.year_id, sid, id, req.user.id, t, expiresAt);
      }
    }
    audit(req.user.id, 'payment_approved', `payment=${id} user=${p.user_id}`);
  })();
  res.json({ ok: true, payment_id: id, user_id: p.user_id, payment_status: 'approved' });
});

router.post('/payments/:id/reject', (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const t = now();
  const note = String((req.body || {}).admin_note || '').trim().slice(0, 500) || null;
  db.transaction(() => {
    db.prepare(`UPDATE payments SET status='rejected', admin_note=?, reviewed_by=?, reviewed_at=? WHERE id=?`)
      .run(note, req.user.id, t, id);
    db.prepare(`UPDATE users SET payment_status='rejected', updated_at=? WHERE id=? AND payment_status<>'approved'`).run(t, p.user_id);
    audit(req.user.id, 'payment_rejected', `payment=${id} user=${p.user_id}`);
  })();
  res.json({ ok: true, payment_id: id, payment_status: 'rejected' });
});

/* ---------- members ---------- */
router.get('/members', (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.name, u.email, u.phone, u.role, u.status, u.payment_status, u.year_id, u.created_at,
      (SELECT y.label FROM years y WHERE y.id = u.year_id) AS year_label,
      (SELECT s.device_label FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 1) AS active_device,
      (SELECT s.device_fingerprint FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 1) AS active_fingerprint,
      (SELECT s.last_seen_at FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 1) AS active_last_seen,
      (SELECT count(*) FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at > ?) AS active_sessions,
      (SELECT count(*) FROM content c WHERE c.uploaded_by=u.id) AS uploads
    FROM users u ORDER BY u.role='member' DESC, u.created_at DESC`).all(now(), now(), now(), now());
  const grants = db.prepare('SELECT g.user_id, g.year_id, y.label FROM exam_grants g JOIN years y ON y.id = g.year_id').all();
  const ents = db.prepare(`SELECT e.*, s.label AS subject_label, y.label AS year_label
                           FROM entitlements e
                           LEFT JOIN subjects s ON s.id = e.subject_id
                           LEFT JOIN years y ON y.id = COALESCE(e.year_id, s.year_id)
                           WHERE e.revoked_at IS NULL`).all();
  res.json({
    items: rows.map((r) => ({
      ...r,
      exam_grants: grants.filter((g) => g.user_id === r.id).map((g) => ({ year_id: g.year_id, label: g.label })),
      entitlements: ents.filter((e) => e.user_id === r.id).map((e) => ({
        id: e.id, scope: e.scope, subject: e.subject_label, year: e.year_label,
        expires_at: e.expires_at,
        active: !e.expires_at || e.expires_at >= new Date().toISOString().slice(0, 10),
      })),
    })),
  });
});

router.get('/members/:id/entitlements', (req, res) => {
  const id = Number(req.params.id);
  const rows = db.prepare(`SELECT e.*, s.label AS subject_label, y.label AS year_label
                           FROM entitlements e
                           LEFT JOIN subjects s ON s.id = e.subject_id
                           LEFT JOIN years y ON y.id = COALESCE(e.year_id, s.year_id)
                           WHERE e.user_id = ? ORDER BY e.id DESC`).all(id);
  res.json({ items: rows.map((r) => ({ ...r, active: !r.revoked_at && (!r.expires_at || r.expires_at >= new Date().toISOString().slice(0, 10)) })) });
});

router.post('/members/:id/entitlements', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const scope = b.scope === 'all' || b.scope === 'year' ? b.scope : 'subject';
  const subjectId = Number(b.subject_id) || null;
  const yearId = Number(b.year_id) || null;
  const expiresAt = String(b.expires_at || '').trim() || null;
  if (scope === 'subject' && !db.prepare('SELECT id FROM subjects WHERE id = ?').get(subjectId)) {
    return res.status(400).json({ error: 'bad_subject', message: 'اختار المادة' });
  }
  if (scope === 'year' && !db.prepare('SELECT id FROM years WHERE id = ?').get(yearId)) {
    return res.status(400).json({ error: 'bad_year', message: 'اختار السنة' });
  }
  const info = db.prepare(`INSERT INTO entitlements(user_id,scope,year_id,subject_id,granted_by,granted_at,expires_at)
                           VALUES(?,?,?,?,?,?,?)`)
    .run(id, scope, scope === 'year' ? yearId : (scope === 'subject' ? (db.prepare('SELECT year_id FROM subjects WHERE id = ?').get(subjectId) || {}).year_id : null),
         scope === 'subject' ? subjectId : null, req.user.id, now(), expiresAt);
  audit(req.user.id, 'entitlement_added', `user=${id} scope=${scope} subject=${subjectId} year=${yearId} expires=${expiresAt || '-'}`);
  res.status(201).json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/members/:id/entitlements/:entId', (req, res) => {
  const id = Number(req.params.id);
  const entId = Number(req.params.entId);
  const row = db.prepare('SELECT * FROM entitlements WHERE id = ? AND user_id = ?').get(entId, id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  db.prepare('UPDATE entitlements SET revoked_at = ? WHERE id = ?').run(now(), entId);
  audit(req.user.id, 'entitlement_revoked', `user=${id} entitlement=${entId}`);
  res.json({ ok: true });
});

router.post('/members/:id/grants', (req, res) => {
  const id = Number(req.params.id);
  const yearId = Number((req.body || {}).year_id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const y = db.prepare('SELECT * FROM years WHERE id = ?').get(yearId);
  if (!u || !y) return res.status(400).json({ error: 'bad_request', message: 'العضو أو السنة غير موجودين' });
  const exists = db.prepare('SELECT id FROM exam_grants WHERE user_id = ? AND year_id = ?').get(id, yearId);
  if (!exists) {
    db.prepare('INSERT INTO exam_grants(user_id,year_id,granted_by,created_at) VALUES(?,?,?,?)')
      .run(id, yearId, req.user.id, now());
    audit(req.user.id, 'exam_grant_added', `user=${id} year=${yearId}`);
  }
  res.status(201).json({ ok: true, user_id: id, year_id: yearId });
});

router.delete('/members/:id/grants/:yearId', (req, res) => {
  const id = Number(req.params.id);
  const yearId = Number(req.params.yearId);
  const info = db.prepare('DELETE FROM exam_grants WHERE user_id = ? AND year_id = ?').run(id, yearId);
  audit(req.user.id, 'exam_grant_removed', `user=${id} year=${yearId}`);
  res.json({ ok: true, removed: info.changes });
});

router.post('/members/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = String((req.body || {}).status || '');
  if (!['active', 'suspended'].includes(status)) return res.status(400).json({ error: 'bad_status' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  if (u.role === 'admin') return res.status(400).json({ error: 'cannot_suspend_admin' });
  db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
  let revoked = 0;
  if (status === 'suspended') revoked = revokeAllSessions(id, 'suspended');
  audit(req.user.id, 'member_status', `user=${id} status=${status} revoked=${revoked}`);
  res.json({ ok: true, user_id: id, status, revoked_sessions: revoked });
});

/* The admin fills in or corrects a member's mobile: it is what the watermark prints and
   what the member can sign in with, so the same rules apply as when the member edits it. */
router.post('/members/:id/phone', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  const raw = String((req.body || {}).phone == null ? '' : (req.body || {}).phone).trim();
  let clean = null;
  if (raw) {
    clean = normalizePhone(raw);
    if (!isValidPhone(clean)) return res.status(400).json({ error: 'invalid_phone', message: 'رقم الموبايل غير صحيح' });
    const owner = db.prepare('SELECT id FROM users WHERE phone = ? AND id <> ?').get(clean, id);
    if (owner) return res.status(409).json({ error: 'phone_taken', message: 'الرقم ده مسجل على حساب تاني' });
  }
  db.prepare('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?').run(clean, now(), id);
  audit(req.user.id, 'member_phone', `user=${id} phone=${clean || ''}`);
  res.json({ ok: true, user_id: id, phone: clean });
});

router.post('/members/:id/year', (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  const raw = (req.body || {}).year_id;
  const yearId = raw === null || raw === '' || raw === 'null' ? null : Number(raw);
  if (yearId !== null && !db.prepare('SELECT id FROM years WHERE id = ?').get(yearId)) {
    return res.status(400).json({ error: 'bad_year' });
  }
  db.prepare('UPDATE users SET year_id = ?, updated_at = ? WHERE id = ?').run(yearId, now(), id);
  audit(req.user.id, 'member_year', `user=${id} year=${yearId}`);
  res.json({ ok: true, user_id: id, year_id: yearId });
});

/* ---------- content ---------- */
router.post('/content', upload.single('file'), (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || (req.file ? req.file.kind : '') || '');
  const title = String(b.title || '').trim().slice(0, 200);
  const description = String(b.description || '').trim().slice(0, 2000);
  const section = b.section === 'exams' ? 'exams' : 'library';
  const sensitive = b.sensitive === '1' || b.sensitive === 'true' || b.sensitive === 'on' ? 1 : 0;
  const yearId = Number(b.year_id) || null;
  const year = yearId ? db.prepare('SELECT * FROM years WHERE id = ?').get(yearId) : null;
  let subjectId = Number(b.subject_id) || null;
  const newSubject = String(b.subject_label || '').trim().slice(0, 60);
  if (newSubject && yearId) {
    const found = db.prepare('SELECT id FROM subjects WHERE year_id = ? AND label = ?').get(yearId, newSubject);
    subjectId = found ? found.id : db.prepare('INSERT INTO subjects(year_id,label,sort_order,active,created_at) VALUES(?,?,?,1,?)')
      .run(yearId, newSubject, 999, now()).lastInsertRowid;
  }
  if (subjectId && !db.prepare('SELECT id FROM subjects WHERE id = ? AND year_id = ?').get(subjectId, yearId)) subjectId = null;
  if (!title) {
    if (req.file) fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
    return res.status(400).json({ error: 'title_required', message: 'العنوان مطلوب' });
  }
  if (!year) {
    if (req.file) fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
    return res.status(400).json({ error: 'year_required', message: 'اختار السنة الدراسية' });
  }
  if (kind === 'link') {
    const url = String(b.url || '').trim();
    if (!/^https?:\/\/.+/i.test(url)) return res.status(400).json({ error: 'bad_url', message: 'الرابط غير صحيح' });
    const info = db.prepare(`INSERT INTO content(title,description,kind,section,sensitive,year_id,subject_id,url,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(title, description || null, 'link', section, sensitive, year.id, subjectId, url.slice(0, 1000), req.user.id, now());
    audit(req.user.id, 'content_added', `link=${info.lastInsertRowid} year=${year.key}`);
    return res.status(201).json({ ok: true, id: info.lastInsertRowid, kind: 'link' });
  }
  if (!req.file) return res.status(400).json({ error: 'file_required', message: 'اختار ملف' });
  const info = db.prepare(`INSERT INTO content(title,description,kind,section,sensitive,year_id,subject_id,stored_name,original_name,mime_type,size_bytes,uploaded_by,created_at)
                           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title, description || null, req.file.kind, section, sensitive, year.id, subjectId, req.file.filename, req.file.originalname,
         req.file.mimetype, req.file.size, req.user.id, now());
  audit(req.user.id, 'content_added', `file=${info.lastInsertRowid} kind=${req.file.kind} year=${year.key}`);
  res.status(201).json({ ok: true, id: info.lastInsertRowid, kind: req.file.kind });
});

router.get('/content', (req, res) => {
  const rows = db.prepare(`SELECT c.*, u.name AS uploader, y.label AS year_label, s.label AS subject_label,
                             (SELECT count(*) FROM content_pages p WHERE p.content_id = c.id) AS page_count
                           FROM content c
                           LEFT JOIN users u ON u.id = c.uploaded_by
                           LEFT JOIN years y ON y.id = c.year_id
                           LEFT JOIN subjects s ON s.id = c.subject_id
                           ORDER BY y.sort_order, c.created_at DESC`).all();
  res.json({ items: rows.map((r) => ({ ...contentRow(r), uploader: r.uploader, stored_name: r.stored_name })) });
});

/* Multi-image item: an exam photographed page by page. Order = upload order. */
router.post('/pages', upload.array('files', 30), (req, res) => {
  const b = req.body || {};
  const files = req.files || [];
  const title = String(b.title || '').trim().slice(0, 200);
  const description = String(b.description || '').trim().slice(0, 2000);
  const section = b.section === 'exams' ? 'exams' : 'library';
  const sensitive = b.sensitive === '1' || b.sensitive === 'true' || b.sensitive === 'on' ? 1 : 0;
  const year = db.prepare('SELECT * FROM years WHERE id = ?').get(Number(b.year_id) || 0);
  let subjectId = Number(b.subject_id) || null;
  const newSubject = String(b.subject_label || '').trim().slice(0, 60);

  const cleanup = () => files.forEach((f) => fs.unlink(path.join(UPLOAD_DIR, f.filename), () => {}));
  if (!title) { cleanup(); return res.status(400).json({ error: 'title_required', message: 'العنوان مطلوب' }); }
  if (!year) { cleanup(); return res.status(400).json({ error: 'year_required', message: 'اختار السنة الدراسية' }); }
  if (!files.length) return res.status(400).json({ error: 'files_required', message: 'اختار صور الصفحات' });
  if (newSubject) {
    const found = db.prepare('SELECT id FROM subjects WHERE year_id = ? AND label = ?').get(year.id, newSubject);
    subjectId = found ? found.id : db.prepare('INSERT INTO subjects(year_id,label,sort_order,active,created_at) VALUES(?,?,?,1,?)')
      .run(year.id, newSubject, 999, now()).lastInsertRowid;
  }
  if (subjectId && !db.prepare('SELECT id FROM subjects WHERE id = ? AND year_id = ?').get(subjectId, year.id)) subjectId = null;

  const t = now();
  const info = db.prepare(`INSERT INTO content(title,description,kind,section,sensitive,year_id,subject_id,mime_type,size_bytes,uploaded_by,created_at)
                           VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title, description || null, 'pages', section, sensitive, year.id, subjectId, 'image/*',
         files.reduce((n, f) => n + f.size, 0), req.user.id, t);
  const id = info.lastInsertRowid;
  files.forEach((f, i) => {
    db.prepare('INSERT INTO content_pages(content_id,position,stored_name,original_name,mime_type,size_bytes) VALUES(?,?,?,?,?,?)')
      .run(id, i + 1, f.filename, f.originalname, f.mimetype, f.size);
  });
  audit(req.user.id, 'content_pages_added', `content=${id} pages=${files.length} year=${year.key} section=${section}`);
  res.status(201).json({ ok: true, id, pages: files.length, section });
});

router.post('/content/:id/sensitive', (req, res) => {
  const row = db.prepare('SELECT * FROM content WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  const on = !!(req.body || {}).sensitive;
  db.prepare('UPDATE content SET sensitive = ? WHERE id = ?').run(on ? 1 : 0, row.id);
  audit(req.user.id, 'content_sensitive', `content=${row.id} sensitive=${on ? 1 : 0}`);
  res.json({ ok: true, id: row.id, sensitive: on });
});

router.delete('/content/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM content WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  db.prepare('DELETE FROM content WHERE id = ?').run(row.id);
  if (row.stored_name) fs.unlink(path.join(UPLOAD_DIR, row.stored_name), () => {});
  audit(req.user.id, 'content_deleted', `content=${row.id}`);
  res.json({ ok: true });
});

/* ---------- devices ---------- */
router.get('/devices', (req, res) => {
  const rows = db.prepare(`
    SELECT s.id, s.device_label, s.device_fingerprint, s.user_agent, s.ip, s.created_at, s.last_seen_at,
           u.id AS user_id, u.name, u.email, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.revoked_at IS NULL AND s.expires_at > ?
    ORDER BY s.last_seen_at DESC`).all(now());
  const revoked = db.prepare(`
    SELECT s.id, s.device_label, s.device_fingerprint, s.revoked_at, s.revoked_reason, u.name
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.revoked_at IS NOT NULL ORDER BY s.revoked_at DESC LIMIT 15`).all();
  res.json({ active: rows, recently_revoked: revoked });
});

/* ---------- years & subjects (data-driven; add a preparatory year any time) ---------- */
router.get('/years', (req, res) => {
  const years = db.prepare('SELECT * FROM years ORDER BY sort_order, id').all();
  const subs = db.prepare('SELECT * FROM subjects ORDER BY sort_order, id').all();
  const counts = db.prepare('SELECT year_id, count(*) n FROM content GROUP BY year_id').all();
  const members = db.prepare('SELECT year_id, count(*) n FROM users WHERE role = \'member\' GROUP BY year_id').all();
  res.json({
    items: years.map((y) => ({
      ...y,
      active: !!y.active,
      subjects: subs.filter((s) => s.year_id === y.id).map((s) => ({ ...s, active: !!s.active, price: s.price == null ? null : Number(s.price) })),
      content_count: (counts.find((c) => c.year_id === y.id) || {}).n || 0,
      member_count: (members.find((m) => m.year_id === y.id) || {}).n || 0,
    })),
  });
});

router.post('/years', (req, res) => {
  const b = req.body || {};
  const label = String(b.label || '').trim().slice(0, 60);
  if (!label) return res.status(400).json({ error: 'label_required', message: 'اسم السنة مطلوب' });
  let key = slug(b.key || label);
  if (!key || !/^[a-z]/.test(key)) key = `year_${randomToken(4)}`;
  if (db.prepare('SELECT id FROM years WHERE key = ?').get(key)) key = `${key}_${randomToken(3)}`;
  const maxSort = db.prepare('SELECT COALESCE(max(sort_order),0) m FROM years').get().m;
  const info = db.prepare('INSERT INTO years(key,label,sort_order,active,created_at) VALUES(?,?,?,1,?)')
    .run(key, label, maxSort + 10, now());
  audit(req.user.id, 'year_added', `${key}=${label}`);
  res.status(201).json({ ok: true, id: info.lastInsertRowid, key });
});

router.put('/years/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM years WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 60) : row.label;
  const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : row.active;
  const sort = Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : row.sort_order;
  db.prepare('UPDATE years SET label = ?, active = ?, sort_order = ? WHERE id = ?').run(label, active, sort, id);
  audit(req.user.id, 'year_updated', `${id} active=${active}`);
  res.json({ ok: true });
});

router.delete('/years/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM years WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const content = db.prepare('SELECT count(*) n FROM content WHERE year_id = ?').get(id).n;
  const members = db.prepare('SELECT count(*) n FROM users WHERE year_id = ?').get(id).n;
  if (content || members) {
    return res.status(409).json({
      error: 'year_in_use', message: `السنة فيها ${content} محتوى و${members} عضو. انقلهم أو اقفلها بدل الحذف.`,
      content, members,
    });
  }
  db.prepare('DELETE FROM years WHERE id = ?').run(id);
  audit(req.user.id, 'year_deleted', String(id));
  res.json({ ok: true });
});

router.post('/subjects', (req, res) => {
  const b = req.body || {};
  const yearId = Number(b.year_id);
  const label = String(b.label || '').trim().slice(0, 60);
  const price = b.price === '' || b.price == null ? null : Math.max(0, Number(b.price));
  const year = db.prepare('SELECT * FROM years WHERE id = ?').get(yearId);
  if (!year) return res.status(400).json({ error: 'bad_year', message: 'اختار السنة' });
  if (!label) return res.status(400).json({ error: 'label_required', message: 'اسم المادة مطلوب' });
  const dupe = db.prepare('SELECT id FROM subjects WHERE year_id = ? AND label = ?').get(yearId, label);
  if (dupe) return res.status(409).json({ error: 'exists', message: 'المادة موجودة بالفعل' });
  const maxSort = db.prepare('SELECT COALESCE(max(sort_order),0) m FROM subjects WHERE year_id = ?').get(yearId).m;
  const info = db.prepare('INSERT INTO subjects(year_id,label,price,sort_order,active,created_at) VALUES(?,?,?,?,1,?)')
    .run(yearId, label, Number.isFinite(price) ? price : null, maxSort + 10, now());
  audit(req.user.id, 'subject_added', `${yearId}:${label}`);
  res.status(201).json({ ok: true, id: info.lastInsertRowid });
});

router.put('/subjects/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 60) : row.label;
  const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : row.active;
  let price = row.price;
  if (b.price !== undefined) price = b.price === '' || b.price === null ? null : Math.max(0, Number(b.price));
  db.prepare('UPDATE subjects SET label = ?, price = ?, active = ? WHERE id = ?')
    .run(label, Number.isFinite(price) ? price : null, active, id);
  audit(req.user.id, 'subject_updated', `${id} active=${active}`);
  res.json({ ok: true });
});

router.delete('/subjects/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const used = db.prepare('SELECT count(*) n FROM content WHERE subject_id = ?').get(id).n;
  if (used) return res.status(409).json({ error: 'subject_in_use', message: `المادة فيها ${used} محتوى. اقفلها بدل الحذف.`, content: used });
  db.prepare('DELETE FROM subjects WHERE id = ?').run(id);
  audit(req.user.id, 'subject_deleted', String(id));
  res.json({ ok: true });
});

/* ---------- payment methods (admin-editable, nothing hard-coded) ---------- */
router.get('/payment-methods', (req, res) => {
  const rows = db.prepare('SELECT * FROM payment_methods ORDER BY sort_order, label').all();
  res.json({ items: rows.map((r) => ({ ...r, active: !!r.active, is_default: !!r.is_default })) });
});

const METHOD_KINDS = ['link', 'wallet'];
function slug(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

router.post('/payment-methods', (req, res) => {
  const b = req.body || {};
  const label = String(b.label || '').trim().slice(0, 60);
  const value = String(b.value || '').trim().slice(0, 300);
  const kind = METHOD_KINDS.includes(b.kind) ? b.kind : 'wallet';
  const note = String(b.note || '').trim().slice(0, 120) || null;
  if (!label || !value) return res.status(400).json({ error: 'label_and_value_required', message: 'الاسم والقيمة مطلوبين' });
  let key = slug(b.key || label);
  if (!key || !/^[a-z]/.test(key)) key = `method_${randomToken(4)}`;
  if (db.prepare('SELECT key FROM payment_methods WHERE key = ?').get(key)) key = `${key}_${randomToken(3)}`;
  const maxSort = db.prepare('SELECT COALESCE(max(sort_order),0) m FROM payment_methods').get().m;
  db.prepare(`INSERT INTO payment_methods(key,label,kind,value,note,active,sort_order,is_default,created_at)
              VALUES(?,?,?,?,?,1,?,0,?)`).run(key, label, kind, value, note, maxSort + 10, now());
  audit(req.user.id, 'payment_method_added', `${key}=${label}`);
  res.status(201).json({ ok: true, key });
});

router.put('/payment-methods/:key', (req, res) => {
  const key = String(req.params.key);
  const row = db.prepare('SELECT * FROM payment_methods WHERE key = ?').get(key);
  if (!row) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 60) : row.label;
  const value = typeof b.value === 'string' && b.value.trim() ? b.value.trim().slice(0, 300) : row.value;
  const note = typeof b.note === 'string' ? (b.note.trim().slice(0, 120) || null) : row.note;
  const kind = METHOD_KINDS.includes(b.kind) ? b.kind : row.kind;
  const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : row.active;
  db.prepare('UPDATE payment_methods SET label=?, value=?, note=?, kind=?, active=? WHERE key=?')
    .run(label, value, note, kind, active, key);
  audit(req.user.id, 'payment_method_updated', `${key} active=${active}`);
  res.json({ ok: true, key });
});

router.delete('/payment-methods/:key', (req, res) => {
  const key = String(req.params.key);
  const row = db.prepare('SELECT * FROM payment_methods WHERE key = ?').get(key);
  if (!row) return res.status(404).json({ error: 'not_found' });
  db.prepare('DELETE FROM payment_methods WHERE key = ?').run(key);
  audit(req.user.id, 'payment_method_deleted', key);
  res.json({ ok: true });
});

/* ---------- settings (text shown next to the payment methods) ---------- */
router.get('/settings', (req, res) => {
  res.json({
    amount_note: getSetting('amount_note'),
    contact_note: getSetting('contact_note'),
    watermark_enabled: getSetting('watermark_enabled', '1') === '1',
  });
});
router.put('/settings', (req, res) => {
  const b = req.body || {};
  for (const k of ['amount_note', 'contact_note']) {
    if (typeof b[k] === 'string') setSetting(k, b[k].slice(0, 500));
  }
  if (typeof b.watermark_enabled === 'boolean') setSetting('watermark_enabled', b.watermark_enabled ? '1' : '0');
  audit(req.user.id, 'settings_updated', Object.keys(b).join(','));
  res.json({ ok: true });
});

router.get('/audit', (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 60').all() });
});

module.exports = { router };
