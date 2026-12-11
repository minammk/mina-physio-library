'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, now, audit, UPLOAD_DIR, getSetting } = require('./db');
const { requireAuth, requireAuthWithQueryToken } = require('./auth');
const { upload } = require('./upload');
const { watermarkedPath } = require('./watermark');

const router = express.Router();

function contentRow(c) {
  return {
    id: c.id, title: c.title, description: c.description, kind: c.kind,
    mime_type: c.mime_type, size_bytes: c.size_bytes, url: c.url,
    file_url: c.kind === 'link' ? null : `/api/content/${c.id}/file`,
    page_count: c.page_count || 0,
    pages: c.page_count
      ? Array.from({ length: c.page_count }, (_, i) => ({ n: i + 1, url: `/api/content/${c.id}/page/${i + 1}/file` }))
      : [],
    section: c.section || 'library',
    year: c.year_id ? { id: c.year_id, label: c.year_label } : null,
    subject: c.subject_id ? { id: c.subject_id, label: c.subject_label } : null,
    uploaded_at: c.created_at,
  };
}

const CONTENT_SELECT = `SELECT c.*, y.label AS year_label, s.label AS subject_label,
    (SELECT count(*) FROM content_pages p WHERE p.content_id = c.id) AS page_count
  FROM content c LEFT JOIN years y ON y.id = c.year_id LEFT JOIN subjects s ON s.id = c.subject_id`;

function activeYears() {
  const years = db.prepare('SELECT id, key, label FROM years WHERE active = 1 ORDER BY sort_order, id').all();
  const subs = db.prepare('SELECT id, year_id, label FROM subjects WHERE active = 1 ORDER BY sort_order, id').all();
  return years.map((y) => ({ ...y, subjects: subs.filter((s) => s.year_id === y.id).map((s) => ({ id: s.id, label: s.label })) }));
}

/* 'all' lets a member browse every year; 'member_year' limits them to the year the admin assigned. */
/* ---------- entitlements: what this member paid for ---------- */
function activeEntitlements(user) {
  return db.prepare(`SELECT * FROM entitlements
                     WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at >= ?)`)
    .all(user.id, new Date().toISOString().slice(0, 10));
}
/* An item with no subject is general (announcements) and stays visible to every approved member.
   An item with a subject needs a matching entitlement: whole library, the whole year, or that subject. */
function isEntitled(user, item) {
  if (user.role === 'admin') return true;
  if (!item.subject_id) return true;
  const list = activeEntitlements(user);
  return list.some((e) => e.scope === 'all'
    || (e.scope === 'year' && e.year_id === item.year_id)
    || (e.scope === 'subject' && e.subject_id === item.subject_id));
}
function entitlementSummary(user) {
  const rows = activeEntitlements(user);
  const years = db.prepare('SELECT id, label FROM years').all();
  const subs = db.prepare('SELECT id, label, year_id FROM subjects').all();
  return rows.map((e) => ({
    id: e.id,
    scope: e.scope,
    year: e.year_id ? (years.find((y) => y.id === e.year_id) || {}).label || null : null,
    subject: e.subject_id ? (subs.find((x) => x.id === e.subject_id) || {}).label || null : null,
    expires_at: e.expires_at || null,
  }));
}

/* Exams are the only restricted section: a member sees the exams of their own year plus any year
   the admin granted them individually. Everything in the normal library stays open to all members. */
function examYearIds(user) {
  if (user.role === 'admin') return db.prepare('SELECT id FROM years').all().map((r) => r.id);
  const own = user.year_id ? [user.year_id] : [];
  const granted = db.prepare('SELECT year_id FROM exam_grants WHERE user_id = ?').all(user.id).map((r) => r.year_id);
  return [...new Set([...own, ...granted])];
}
function canSeeExam(user, yearId) {
  if (user.role === 'admin') return true;
  if (!yearId) return false;
  return examYearIds(user).includes(yearId);
}

function payInfo() {
  const methods = db.prepare(
    `SELECT key, label, kind, value, note FROM payment_methods WHERE active = 1 ORDER BY sort_order, label`
  ).all();
  return {
    amount_note: getSetting('amount_note'),
    contact_note: getSetting('contact_note'),
    methods,
  };
}

function isUnlocked(user) { return user.role === 'admin' || user.payment_status === 'approved'; }

/* The library is behind the payment gate: locked members get no metadata at all. */
router.get('/years', requireAuth, (req, res) => {
  res.json({ years: activeYears() });
});

router.get('/content', requireAuth, (req, res) => {
  if (!isUnlocked(req.user)) {
    return res.status(403).json({
      error: 'payment_required', code: 'payment_required',
      payment_status: req.user.payment_status, pay: payInfo(),
      message: 'المحتوى مقفول لحد ما يتم تأكيد الدفع',
    });
  }
  const section = req.query.section === 'exams' ? 'exams' : 'library';
  const askedYear = Number(req.query.year_id) || null;
  const askedSubject = Number(req.query.subject_id) || null;

  const where = ['c.section = ?'];
  const args = [section];
  if (askedYear) { where.push('c.year_id = ?'); args.push(askedYear); }
  if (askedSubject) { where.push('c.subject_id = ?'); args.push(askedSubject); }

  let allowedYears = null;
  if (section === 'exams' && req.user.role !== 'admin') {
    allowedYears = examYearIds(req.user);
    if (allowedYears.length === 0) {
      where.push('1 = 0');
    } else {
      where.push(`c.year_id IN (${allowedYears.map(() => '?').join(',')})`);
      args.push(...allowedYears);
    }
  }
  const sql = `${CONTENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY y.sort_order, c.created_at DESC`;
  const years = activeYears();
  const visible = db.prepare(sql).all(...args).filter((row) => isEntitled(req.user, row));
  res.json({
    items: visible.map(contentRow),
    entitlements: req.user.role === 'admin' ? [] : entitlementSummary(req.user),
    section,
    years,
    exam_years: section === 'exams' ? years.filter((y) => (allowedYears ? allowedYears.includes(y.id) : true)) : [],
    member_year: req.user.year_id ? (years.find((y) => y.id === req.user.year_id) || null) : null,
    note: section === 'exams' && allowedYears && allowedYears.length === 0
      ? 'الامتحانات متاحة لسنة العضو. حدد سنتك مع المشرف عشان تشوف امتحاناتها.'
      : null,
    payment_status: req.user.payment_status,
  });
});

/* One page of a multi-image item (exams arrive as several photos). Same checks as any file. */
router.get('/content/:id/page/:n/file', requireAuthWithQueryToken, async (req, res) => {
  const row = db.prepare('SELECT * FROM content WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  if (!isUnlocked(req.user)) return res.status(403).json({ error: 'payment_required', code: 'payment_required', message: 'المحتوى مقفول لحد ما يتم تأكيد الدفع' });
  if ((row.section || 'library') === 'exams' && !canSeeExam(req.user, row.year_id)) {
    audit(req.user.id, 'blocked_exam_access', `content=${row.id} year=${row.year_id}`);
    return res.status(403).json({ error: 'exam_year_forbidden', code: 'exam_year_forbidden', message: 'امتحانات السنة دي مش متاحة لحسابك. كلم المشرف لو محتاجها.' });
  }
  if (!isEntitled(req.user, row)) {
    audit(req.user.id, 'blocked_not_entitled', `content=${row.id} subject=${row.subject_id}`);
    return res.status(403).json({ error: 'not_entitled', code: 'not_entitled', message: 'المادة دي مش ضمن اللي دفعت عليه. كلم المشرف.' });
  }
  const page = db.prepare('SELECT * FROM content_pages WHERE content_id = ? AND position = ?').get(row.id, Number(req.params.n));
  if (!page) return res.status(404).json({ error: 'page_not_found' });
  const abs = path.resolve(UPLOAD_DIR, page.stored_name);
  if (!abs.startsWith(path.resolve(UPLOAD_DIR) + path.sep) || !fs.existsSync(abs)) return res.status(404).json({ error: 'file_missing' });

  const stampingOn = getSetting('watermark_enabled', '1') === '1';
  const shouldStamp = stampingOn && ((row.section || 'library') === 'exams' || !!row.sensitive);
  const servePath = shouldStamp
    ? await watermarkedPath({ content: { ...row, kind: 'image' }, user: req.user, absPath: abs })
    : abs;
  const name = encodeURIComponent(`page-${row.id}-${page.position}.png`);
  res.setHeader('Content-Type', page.mime_type || 'image/png');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${name}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (shouldStamp) res.setHeader('X-Watermarked', '1');
  res.sendFile(servePath);
});

/* Direct file access is checked on every request, not just when the list was fetched. */
router.get('/content/:id/file', requireAuthWithQueryToken, async (req, res) => {
  const row = db.prepare('SELECT * FROM content WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  if (row.kind === 'link') return res.status(400).json({ error: 'not_a_file' });
  if (row.kind === 'pages') return res.status(400).json({ error: 'use_page_route', message: 'الملف ده صفحات، استخدم مسار الصفحة' });
  if (!isUnlocked(req.user)) {
    audit(req.user.id, 'blocked_file_access', `content=${row.id} status=${req.user.payment_status}`);
    return res.status(403).json({ error: 'payment_required', code: 'payment_required', message: 'المحتوى مقفول لحد ما يتم تأكيد الدفع' });
  }
  if ((row.section || 'library') === 'exams' && !canSeeExam(req.user, row.year_id)) {
    audit(req.user.id, 'blocked_exam_access', `content=${row.id} year=${row.year_id}`);
    return res.status(403).json({
      error: 'exam_year_forbidden', code: 'exam_year_forbidden',
      message: 'امتحانات السنة دي مش متاحة لحسابك. كلم المشرف لو محتاجها.',
    });
  }
  if (!isEntitled(req.user, row)) {
    audit(req.user.id, 'blocked_not_entitled', `content=${row.id} subject=${row.subject_id}`);
    return res.status(403).json({
      error: 'not_entitled', code: 'not_entitled',
      message: 'المادة دي مش ضمن اللي دفعت عليه. كلم المشرف.',
    });
  }
  const abs = path.resolve(UPLOAD_DIR, row.stored_name || '');
  if (!abs.startsWith(path.resolve(UPLOAD_DIR) + path.sep) || !fs.existsSync(abs)) {
    return res.status(404).json({ error: 'file_missing' });
  }
  const name = encodeURIComponent(row.original_name || `content-${row.id}`);
  res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
  // view inline only: never hand the browser a download attachment
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${name}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // stamp the copy served to this member: exams by default, plus anything the admin marked sensitive
  const stampingOn = getSetting('watermark_enabled', '1') === '1';
  const stampable = row.kind === 'pdf' || row.kind === 'image';
  const shouldStamp = stampingOn && stampable && ((row.section || 'library') === 'exams' || !!row.sensitive);
  const servePath = shouldStamp ? await watermarkedPath({ content: row, user: req.user, absPath: abs }) : abs;
  if (shouldStamp) res.setHeader('X-Watermarked', '1');
  res.sendFile(servePath);
});

/* The subscribe screen: subjects with their price, grouped by year, plus the payment methods. */
router.get('/subscription', requireAuth, (req, res) => {
  const years = db.prepare('SELECT id, key, label FROM years WHERE active = 1 ORDER BY sort_order, id').all();
  const subjects = db.prepare('SELECT id, year_id, label, price FROM subjects WHERE active = 1 ORDER BY sort_order, id').all();
  const entitled = req.user.role === 'admin' ? [] : activeEntitlements(req.user);
  const hasAll = entitled.some((e) => e.scope === 'all');
  res.json({
    years: years.map((y) => ({
      id: y.id, label: y.label,
      subjects: subjects.filter((sb) => sb.year_id === y.id).map((sb) => ({
        id: sb.id, label: sb.label,
        price: sb.price == null ? null : Number(sb.price),
        entitled: hasAll || entitled.some((e) => (e.scope === 'year' && e.year_id === y.id) || (e.scope === 'subject' && e.subject_id === sb.id)),
      })),
    })),
    pay: payInfo(),
    entitlements: req.user.role === 'admin' ? [] : entitlementSummary(req.user),
    payment_status: req.user.payment_status,
  });
});

router.get('/payments/mine', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT id, method_key, method_label, amount, reference, note, status, admin_note, reviewed_at, created_at
                           FROM payments WHERE user_id = ? ORDER BY created_at DESC`).all(req.user.id);
  res.json({ items: rows, payment_status: req.user.payment_status, pay: payInfo() });
});

router.post('/payments', requireAuth, upload.single('proof'), (req, res) => {
  const methodKey = String((req.body || {}).method_key || '');
  const method = db.prepare('SELECT * FROM payment_methods WHERE key = ? AND active = 1').get(methodKey);
  if (!method) {
    return res.status(400).json({ error: 'bad_method', message: 'اختار طريقة الدفع' });
  }
  const reference = String((req.body || {}).reference || '').trim().slice(0, 120);
  let subjectIds = [];
  try {
    const parsed = JSON.parse(String((req.body || {}).subject_ids || '[]'));
    if (Array.isArray(parsed)) subjectIds = parsed.map(Number).filter((n) => Number.isFinite(n));
  } catch { subjectIds = []; }
  const chosen = subjectIds.length
    ? db.prepare(`SELECT * FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(',')})`).all(...subjectIds)
    : [];
  if (subjectIds.length && chosen.length !== subjectIds.length) {
    return res.status(400).json({ error: 'bad_subject', message: 'مادة غير معروفة في الاختيار' });
  }
  // a subject without a price must be handled by the admin, never silently priced at zero
  const unpriced = chosen.filter((sb) => sb.price == null || Number(sb.price) <= 0);
  if (unpriced.length) {
    return res.status(400).json({
      error: 'subject_without_price',
      message: `المواد دي لسه من غير سعر: ${unpriced.map((sb) => sb.label).join('، ')}. كلم المشرف.`,
      subjects: unpriced.map((sb) => sb.label),
    });
  }
  const total = chosen.reduce((n, sb) => n + Number(sb.price), 0);
  const amount = subjectIds.length ? String(total) : String((req.body || {}).amount || '').trim().slice(0, 40);
  const note = String((req.body || {}).note || '').trim().slice(0, 500);
  if (!reference && !req.file) {
    return res.status(400).json({ error: 'proof_required', message: 'اكتب رقم العملية أو ارفع صورة التحويل' });
  }
  const t = now();
  const info = db.prepare(`INSERT INTO payments(user_id,method_key,method_label,amount,requested_subjects,reference,note,proof_name,proof_mime,status,created_at)
                           VALUES(?,?,?,?,?,?,?,?,?, 'pending', ?)`)
    .run(req.user.id, method.key, method.label, amount || null,
         subjectIds.length ? JSON.stringify(subjectIds) : null,
         reference || null, note || null,
         req.file ? req.file.filename : null, req.file ? req.file.mimetype : null, t);
  db.prepare(`UPDATE users SET payment_status = 'pending', updated_at = ? WHERE id = ? AND payment_status <> 'approved'`)
    .run(t, req.user.id);
  audit(req.user.id, 'payment_submitted', `payment=${info.lastInsertRowid} method=${method.key}`);
  res.status(201).json({ ok: true, payment_id: info.lastInsertRowid, payment_status: 'pending' });
});

module.exports = { router, payInfo, contentRow, isUnlocked };
