'use strict';
const fs = require('fs');
const path = require('path');
const { db, now, getSetting, setSetting, UPLOAD_DIR, audit } = require('./db');
const { hashPassword } = require('./security');

const SEED_ASSETS = path.join(__dirname, '..', 'seed-assets');

function copyAsset(name, dest) {
  const src = path.join(SEED_ASSETS, name);
  if (!fs.existsSync(src)) return null;
  const target = path.join(UPLOAD_DIR, dest);
  if (!fs.existsSync(target)) fs.copyFileSync(src, target);
  return fs.statSync(target).size;
}

/* Years and subjects are data: the admin adds a preparatory year later without touching code. */
const YEARS = [
  { key: 'year1', label: 'سنة أولى', sort: 10 },
  { key: 'year2', label: 'سنة ثانية', sort: 20 },
  { key: 'year3', label: 'سنة ثالثة', sort: 30 },
  { key: 'year4', label: 'سنة رابعة', sort: 40 },
  { key: 'year5', label: 'سنة خامسة', sort: 50 },
];
// price per subject in EGP; null means "the admin still has to price it" and the member cannot buy it
const SUBJECTS = {
  year1: [['تشريح', 120], ['فسيولوجيا', 120], ['أساسيات العلاج الطبيعي', 150]],
  year2: [['الميكانيكا الحيوية', 150], ['العلاج الكهربائي', 150], ['علم الأمراض', 130]],
  year3: [['العلاج اليدوي', 180], ['تأهيل العظام', 200], ['الأمراض الباطنة', 160]],
  year4: [['التأهيل العصبي', 200], ['تأهيل الأطفال', 180], ['الأطراف الصناعية', 170]],
  year5: [['الحالات المتقدمة', 220], ['البحث العلمي', 150], ['التدريب الإكلينيكي', null]],
};

function ensureYears() {
  const t = now();
  const ids = {};
  for (const y of YEARS) {
    let row = db.prepare('SELECT * FROM years WHERE key = ?').get(y.key);
    if (!row) {
      const info = db.prepare('INSERT INTO years(key,label,sort_order,active,created_at) VALUES(?,?,?,1,?)')
        .run(y.key, y.label, y.sort, t);
      row = db.prepare('SELECT * FROM years WHERE id = ?').get(info.lastInsertRowid);
    }
    ids[y.key] = row.id;
    (SUBJECTS[y.key] || []).forEach(([label, price], i) => {
      const exists = db.prepare('SELECT id FROM subjects WHERE year_id = ? AND label = ?').get(row.id, label);
      if (!exists) {
        db.prepare('INSERT INTO subjects(year_id,label,price,sort_order,active,created_at) VALUES(?,?,?,?,1,?)')
          .run(row.id, label, price, (i + 1) * 10, t);
      }
    });
  }
  return ids;
}

function subjectId(yearId, label) {
  const row = db.prepare('SELECT id FROM subjects WHERE year_id = ? AND label = ?').get(yearId, label);
  if (row) return row.id;
  const info = db.prepare('INSERT INTO subjects(year_id,label,sort_order,active,created_at) VALUES(?,?,?,1,?)')
    .run(yearId, label, 999, now());
  return info.lastInsertRowid;
}

function ensureSeed() {
  const t = now();
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@mina-physio.local').toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'Admin@12345';
  const adminName = process.env.ADMIN_NAME || 'مينا مجدي';

  let admin = db.prepare('SELECT * FROM users WHERE email = ?').get(adminEmail);
  if (!admin) {
    const info = db.prepare(`INSERT INTO users(name,email,password_hash,role,status,payment_status,created_at,updated_at)
                             VALUES(?,?,?,'admin','active','approved',?,?)`)
      .run(adminName, adminEmail, hashPassword(adminPassword), t, t);
    admin = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    console.log(`[seed] admin created: ${adminEmail}`);
  }

  const defaults = {
    amount_note: 'اشتراك المكتبة: 150 جنيه شهريًا',
    contact_note: 'لو التحويل اتأخر أو فيه مشكلة، كلمني على واتساب 01012345678',
    // stamp the member's name/phone/date on exams and on any item marked sensitive
    watermark_enabled: '1',
  };
  for (const [k, v] of Object.entries(defaults)) if (!getSetting(k)) setSetting(k, v);

  const methods = [
    { key: 'instapay', label: 'InstaPay', kind: 'link', value: 'https://ipn.eg/S/mina.physio/instapay/1', note: 'رابط الدفع الفوري', sort: 10 },
    { key: 'vodafone_cash', label: 'فودافون كاش', kind: 'wallet', value: '0101 234 5678', note: 'محفظة موبايل', sort: 20 },
    { key: 'orange_cash', label: 'أورنج كاش', kind: 'wallet', value: '0111 234 5678', note: 'محفظة موبايل', sort: 30 },
    { key: 'etisalat_cash', label: 'اتصالات كاش', kind: 'wallet', value: '0112 345 6789', note: 'محفظة موبايل', sort: 40 },
    { key: 'we_pay', label: 'WE Pay', kind: 'wallet', value: '0155 123 4567', note: 'محفظة WE', sort: 50 },
  ];
  for (const m of methods) {
    if (db.prepare('SELECT key FROM payment_methods WHERE key = ?').get(m.key)) continue;
    db.prepare(`INSERT INTO payment_methods(key,label,kind,value,note,active,sort_order,is_default,created_at)
                VALUES(?,?,?,?,?,1,?,1,?)`).run(m.key, m.label, m.kind, m.value, m.note, m.sort, t);
  }

  const years = ensureYears();

  const demos = [
    { name: 'سارة عبد الرحمن', email: 'sara@demo.local', pass: 'Sara@12345', phone: '01001234567', payment: 'approved', year: 'year3' },
    { name: 'أحمد فتحي', email: 'ahmed@demo.local', pass: 'Ahmed@12345', payment: 'pending', year: 'year1' },
    { name: 'منة الله حسن', email: 'mona@demo.local', pass: 'Mona@12345', payment: 'unpaid', year: 'year1' },
    { name: 'يوسف كامل', email: 'youssef@demo.local', pass: 'Youssef@12345', payment: 'approved', status: 'suspended', year: 'year5' },
  ];
  for (const d of demos) {
    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(d.email);
    if (exists) continue;
    db.prepare(`INSERT INTO users(name,email,phone,password_hash,role,status,payment_status,year_id,created_at,updated_at)
                VALUES(?,?,?,?,'member',?,?,?,?,?)`)
      .run(d.name, d.email, d.phone || null, hashPassword(d.pass), d.status || 'active', d.payment, years[d.year] || null, t, t);
  }
  const ahmed = db.prepare('SELECT * FROM users WHERE email = ?').get('ahmed@demo.local');
  if (ahmed && !db.prepare('SELECT id FROM payments WHERE user_id = ?').get(ahmed.id)) {
    db.prepare(`INSERT INTO payments(user_id,method_key,method_label,amount,reference,note,status,created_at)
                VALUES(?,?,?,?,?,?, 'pending', ?)`)
      .run(ahmed.id, 'instapay', 'InstaPay', '150', 'IPN-8842119', 'حوّلت الاشتراك الشهر ده', t);
  }

  if (db.prepare('SELECT count(*) n FROM content').get().n === 0) {
    const items = [
      ['ملخص تشريح الطرف العلوي', 'مخططات وملاحظات محاضرة تشريح الطرف العلوي.', 'shoulder-week1.pdf', 'application/pdf', 'pdf', 'year1', 'تشريح'],
      ['خريطة عضلات الظهر', 'صورة توضيحية لمجموعات عضلات الظهر والحركات المرتبطة بكل مجموعة.', 'back-muscles.png', 'image/png', 'image', 'year1', 'تشريح'],
      ['تمرين تقوية عضلات الجذع', 'فيديو قصير لتمارين plank المعدلة للمبتدئين.', 'core-plank.mp4', 'video/mp4', 'video', 'year1', 'أساسيات العلاج الطبيعي'],
      ['درس صوتي: تقييم الألم', 'تسجيل صوتي لشرح مقياس الألم وخطوات التقييم قبل الجلسة.', 'pain-assessment.m4a', 'audio/mp4', 'audio', 'year2', 'علم الأمراض'],
      ['شرح أجهزة التيار المستمر', 'تسجيل صوتي لمحاضرة أجهزة التيار المستمر واستخداماتها.', 'pain-assessment.m4a', 'audio/mp4', 'audio', 'year2', 'العلاج الكهربائي'],
      ['برنامج تأهيل الكتف - الأسبوع الأول', 'تمارين منزلية مصورة لمدة 7 أيام بعد إصابة الكفة المدورة.', 'shoulder-week1.pdf', 'application/pdf', 'pdf', 'year3', 'تأهيل العظام'],
      ['تمرين توازن بعد الجلطة', 'فيديو تعليمي لتمرين توازن في المرحلة الأولى من التأهيل العصبي.', 'core-plank.mp4', 'video/mp4', 'video', 'year4', 'التأهيل العصبي'],
      ['دليل كتابة خطة البحث', 'قالب خطة بحث ونقاط المراجعة قبل التسليم.', 'shoulder-week1.pdf', 'application/pdf', 'pdf', 'year5', 'البحث العلمي'],
    ];
    let n = 0;
    for (const [title, desc, file, mime, kind, yearKey, subj] of items) {
      n += 1;
      const dest = `seed-${n}-${file}`;
      const size = copyAsset(file, dest);
      if (size == null) continue;
      db.prepare(`INSERT INTO content(title,description,kind,section,year_id,subject_id,stored_name,original_name,mime_type,size_bytes,uploaded_by,created_at)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(title, desc, kind, 'library', years[yearKey], subjectId(years[yearKey], subj), dest, file, mime, size, admin.id, t);
    }
    // exams are multi-image items: one exam = one item with several photographed pages
    const examPages = ['exam-page-1.png', 'exam-page-2.png', 'exam-page-3.png'];
    const exams = [
      ['امتحان أساسيات العلاج الطبيعي - أعمال السنة', 'امتحان قصير على المحاضرات الأولى.', 'year1', 'أساسيات العلاج الطبيعي'],
      ['امتحان علم الأمراض - نص السنة', 'أسئلة مقالية واختيار من متعدد.', 'year2', 'علم الأمراض'],
      ['امتحان تأهيل العظام - عملي', 'حالات عملية وتقييم.', 'year3', 'تأهيل العظام'],
      ['امتحان التأهيل العصبي - شفوي', 'قائمة الحالات المتوقعة في الامتحان الشفوي.', 'year4', 'التأهيل العصبي'],
    ];
    for (const [title, desc, yearKey, subj] of exams) {
      n += 1;
      const info = db.prepare(`INSERT INTO content(title,description,kind,section,year_id,subject_id,mime_type,size_bytes,uploaded_by,created_at)
                               VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(title, desc, 'pages', 'exams', years[yearKey], subjectId(years[yearKey], subj), 'image/png', 0, admin.id, t);
      let total = 0;
      examPages.forEach((file, i) => {
        const dest = `seed-exam-${info.lastInsertRowid}-${i + 1}-${file}`;
        const size = copyAsset(file, dest) || 0;
        total += size;
        db.prepare('INSERT INTO content_pages(content_id,position,stored_name,original_name,mime_type,size_bytes) VALUES(?,?,?,?,?,?)')
          .run(info.lastInsertRowid, i + 1, dest, file, 'image/png', size);
      });
      db.prepare('UPDATE content SET size_bytes = ? WHERE id = ?').run(total, info.lastInsertRowid);
    }
    // one PDF exam stays, to keep the PDF path covered too
    n += 1;
    const pdfDest = `seed-${n}-shoulder-week1.pdf`;
    const pdfSize = copyAsset('shoulder-week1.pdf', pdfDest);
    db.prepare(`INSERT INTO content(title,description,kind,section,year_id,subject_id,stored_name,original_name,mime_type,size_bytes,uploaded_by,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('امتحان الحالات المتقدمة - تحريري', 'نسخة PDF للامتحان التحريري.', 'pdf', 'exams', years.year5,
           subjectId(years.year5, 'الحالات المتقدمة'), pdfDest, 'shoulder-week1.pdf', 'application/pdf', pdfSize, admin.id, t);

    // an item with no subject is general: every approved member sees it
    db.prepare(`INSERT INTO content(title,description,kind,section,year_id,subject_id,stored_name,original_name,mime_type,size_bytes,uploaded_by,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('إعلان: جدول المحاضرات التعويضية', 'متاح لكل الأعضاء المفعلين، من غير أي مادة.', 'pdf', 'library', null, null,
           `seed-${n}-shoulder-week1.pdf`, 'shoulder-week1.pdf', 'application/pdf',
           copyAsset('shoulder-week1.pdf', `seed-${n}-shoulder-week1.pdf`) || 0, admin.id, t);
    db.prepare(`INSERT INTO content(title,description,kind,year_id,subject_id,url,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run('مرجع: إرشادات علاج آلام أسفل الظهر', 'صفحة مرجعية خارجية للمراجعة.', 'link', years.year5,
           subjectId(years.year5, 'البحث العلمي'), 'https://www.who.int/news-room/fact-sheets/detail/low-back-pain', admin.id, t);
  }
  // demo entitlements so the seeded library is not empty for the demo accounts
  const saraRow = db.prepare('SELECT * FROM users WHERE email = ?').get('sara@demo.local');
  if (saraRow && !db.prepare('SELECT id FROM entitlements WHERE user_id = ?').get(saraRow.id)) {
    for (const [yearKey, label] of [['year3', 'تأهيل العظام'], ['year1', 'تشريح'], ['year2', 'علم الأمراض']]) {
      const sb = db.prepare('SELECT * FROM subjects WHERE year_id = ? AND label = ?').get(years[yearKey], label);
      if (sb) {
        db.prepare(`INSERT INTO entitlements(user_id,scope,year_id,subject_id,granted_by,granted_at) VALUES(?,'subject',?,?,?,?)`)
          .run(saraRow.id, sb.year_id, sb.id, admin.id, t);
      }
    }
  }
  const youssefRow = db.prepare('SELECT * FROM users WHERE email = ?').get('youssef@demo.local');
  if (youssefRow && !db.prepare('SELECT id FROM entitlements WHERE user_id = ?').get(youssefRow.id)) {
    db.prepare(`INSERT INTO entitlements(user_id,scope,granted_by,granted_at) VALUES(?,'all',?,?)`).run(youssefRow.id, admin.id, t);
  }
  audit(null, 'seed_checked', 'ok');
}

module.exports = { ensureSeed, ensureYears };
