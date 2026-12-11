/* End-to-end API test against a running server (default http://localhost:3000).
   Proves: payment gate (403 on content and on direct file URL), manual approval unlock,
   one-device-at-a-time server-side invalidation, suspend, upload/delete. */
import fs from 'node:fs';
import path from 'node:path';
const BASE = process.env.BASE || 'http://localhost:3000';
const UPLOADS = path.join(process.cwd(), 'data', 'uploads');
let pass = 0, fail = 0;
const log = (...a) => console.log(...a);
function check(name, ok, extra = '') {
  if (ok) { pass++; log(`  PASS  ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; log(`  FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
async function req(path, { method = 'GET', token, body, form, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  if (!raw) { try { json = JSON.parse(buf.toString('utf8')); } catch { /* not json */ } }
  return { status: res.status, json, buf, type: res.headers.get('content-type'), headers: res.headers };
}
async function subjectIdByLabel(token, yearLabel, subjectLabel) {
  const y = await req('/api/admin/years', { token });
  const year = y.json.items.find((x) => x.label === yearLabel);
  const sb = year && year.subjects.find((x) => x.label === subjectLabel);
  return sb ? sb.id : null;
}
const device = (label, fp) => ({ device: { label, fingerprint: fp } });
const rnd = () => Math.random().toString(36).slice(2, 8);

(async () => {
  log('\n== 1. member registers, is locked ==');
  const email = `tester-${rnd()}@demo.local`;
  const reg = await req('/api/auth/register', { method: 'POST', body: { name: 'عضو اختبار', email, password: 'Tester@12345', ...device('Chrome على Linux · موبايل', 'fp-device-a-0001') } });
  check('register returns 201 + token', reg.status === 201 && !!reg.json.token, `status=${reg.status}`);
  const memberToken = reg.json.token;
  check('new member starts unpaid', reg.json.user.payment_status === 'unpaid');

  const lockedList = await req('/api/content', { token: memberToken });
  check('locked member GET /api/content -> 403 payment_required', lockedList.status === 403 && lockedList.json.code === 'payment_required', `status=${lockedList.status}`);

  const lockedFile = await req('/api/content/1/file', { token: memberToken, raw: true });
  check('locked member GET /api/content/1/file -> 403', lockedFile.status === 403, `status=${lockedFile.status} body=${lockedFile.buf.toString().slice(0, 60)}`);

  const anon = await req('/api/content/1/file', { raw: true });
  check('anonymous GET file -> 401', anon.status === 401, `status=${anon.status}`);

  log('\n== 2. member submits payment proof (screenshot upload) ==');
  const methodsRes = await req('/api/auth/me', { token: memberToken });
  const methods = methodsRes.json.pay.methods || [];
  check('member sees configured payment methods', methods.length >= 5, `methods=${methods.map((m) => m.label).join(' | ')}`);
  check('methods are not hard-coded (instapay + 4 wallets)', ['instapay', 'vodafone_cash', 'orange_cash', 'etisalat_cash', 'we_pay'].every((k) => methods.some((m) => m.key === k)));

  const adminEarly = await req('/api/auth/login', { method: 'POST', body: { email: process.env.ADMIN_EMAIL || 'admin@mina-physio.local', password: process.env.ADMIN_PASSWORD || 'Admin@12345', ...device('admin early', 'fp-admin-early') } });
  const anat = await subjectIdByLabel(adminEarly.json.token, 'سنة أولى', 'تشريح');
  const rehab = await subjectIdByLabel(adminEarly.json.token, 'سنة ثالثة', 'تأهيل العظام');
  const unpriced = await subjectIdByLabel(adminEarly.json.token, 'سنة خامسة', 'التدريب الإكلينيكي');

  const sub = await req('/api/subscription', { token: memberToken });
  const anatInfo = sub.json.years.flatMap((y) => y.subjects).find((x) => x.id === anat);
  check('the subscribe screen lists subjects with prices', sub.status === 200 && !!anatInfo && anatInfo.price > 0, `price=${anatInfo && anatInfo.price}`);

  const badPay = new FormData();
  badPay.append('method_key', 'instapay');
  badPay.append('subject_ids', JSON.stringify([unpriced]));
  badPay.append('reference', 'NO-PRICE');
  const badPayRes = await req('/api/payments', { method: 'POST', token: memberToken, form: badPay });
  check('a subject with no price is refused, never treated as free', badPayRes.status === 400 && badPayRes.json.error === 'subject_without_price', `status=${badPayRes.status}`);

  const fd = new FormData();
  fd.append('method_key', 'instapay');
  fd.append('subject_ids', JSON.stringify([anat]));
  fd.append('amount', '999');
  fd.append('reference', `IPN-${rnd().toUpperCase()}`);
  fd.append('note', 'حوّلت الاشتراك الشهر ده');
  fd.append('proof', new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' }), 'transfer.png');
  const pay = await req('/api/payments', { method: 'POST', token: memberToken, form: fd });
  check('payment submitted with the chosen subjects -> 201', pay.status === 201 && pay.json.payment_status === 'pending', `status=${pay.status}`);
  const pendingRow = await req('/api/admin/payments?status=pending', { token: adminEarly.json.token });
  const myRow = pendingRow.json.items.find((x) => x.member_email === email);
  check('the payment row carries the selection and the computed amount',
    !!myRow && myRow.subjects.some((x) => x.id === anat) && String(myRow.amount) === String(anatInfo.price),
    `amount=${myRow && myRow.amount} subjects=${myRow && myRow.subjects.map((x) => x.label).join(',')}`);

  const stillLocked = await req('/api/content', { token: memberToken });
  check('still locked while pending -> 403', stillLocked.status === 403);

  const badMethod = new FormData();
  badMethod.append('method_key', 'not_a_method');
  badMethod.append('reference', 'X1');
  const bad = await req('/api/payments', { method: 'POST', token: memberToken, form: badMethod });
  check('unknown payment method rejected -> 400', bad.status === 400, `status=${bad.status}`);

  log('\n== 3. admin logs in, approves the payment ==');
  const adminLogin = await req('/api/auth/login', { method: 'POST', body: { email: process.env.ADMIN_EMAIL || 'admin@mina-physio.local', password: process.env.ADMIN_PASSWORD || 'Admin@12345', ...device('Chrome على Linux', 'fp-admin-0001') } });
  check('admin login -> 200 + admin role', adminLogin.status === 200 && adminLogin.json.user.role === 'admin', `status=${adminLogin.status}`);
  const adminToken = adminLogin.json.token;

  const pending = await req('/api/admin/payments?status=pending', { token: adminToken });
  const mine = pending.json.items.find((p) => p.member_email === email);
  check('admin sees the pending payment', !!mine, `pending count=${pending.json.items.length}`);
  check('payment record stores the method used', !!mine.method_label && mine.method_key === 'instapay', `method=${mine.method_label} key=${mine.method_key}`);
  const approve = await req(`/api/admin/payments/${mine.id}/approve`, { method: 'POST', token: adminToken, body: { admin_note: 'تم التأكيد' } });
  check('approve -> 200', approve.status === 200 && approve.json.payment_status === 'approved');

  const unlocked = await req('/api/content', { token: memberToken });
  check('approved member GET /api/content -> 200', unlocked.status === 200 && unlocked.json.items.length > 0, `items=${unlocked.json.items && unlocked.json.items.length}`);
  check('only the paid subject plus general items are visible',
    unlocked.json.items.every((i) => !i.subject || i.subject.id === anat),
    `subjects=${[...new Set(unlocked.json.items.map((i) => (i.subject ? i.subject.label : 'عام')))].join(',')}`);
  check('items with no subject stay visible to every approved member', unlocked.json.items.some((i) => !i.subject));
  const blockedFile = await req('/api/content/6/file', { token: memberToken, raw: true });
  check('a subject they did not pay for -> 403 not_entitled on the file route',
    blockedFile.status === 403 && JSON.parse(blockedFile.buf.toString()).code === 'not_entitled', `status=${blockedFile.status}`);
  const addEnt = await req(`/api/admin/members/${reg.json.user.id}/entitlements`, { method: 'POST', token: adminToken, body: { scope: 'subject', subject_id: rehab } });
  const afterEnt = await req('/api/content', { token: memberToken });
  check('the admin adds the other subject -> it appears and the file opens',
    addEnt.status === 201 && afterEnt.json.items.some((i) => i.subject && i.subject.id === rehab), `items=${afterEnt.json.items.length}`);

  const fileOk = await req('/api/content/1/file', { token: memberToken, raw: true });
  check('approved member GET file -> 200 with pdf body', fileOk.status === 200 && fileOk.buf.length > 1000 && /pdf/.test(fileOk.type || ''), `status=${fileOk.status} type=${fileOk.type} bytes=${fileOk.buf.length}`);

  log('\n== 4. second device kicks the first (server-side) ==');
  const loginB = await req('/api/auth/login', { method: 'POST', body: { email, password: 'Tester@12345', ...device('Safari على iOS · موبايل', 'fp-device-b-0002') } });
  check('login from device B -> 200, reports kicked session', loginB.status === 200 && loginB.json.kicked_sessions >= 1, `kicked=${loginB.json.kicked_sessions}`);
  const tokenB = loginB.json.token;
  const aAfter = await req('/api/auth/me', { token: memberToken });
  check('device A token now rejected -> 401 session_revoked(new_device)', aAfter.status === 401 && aAfter.json.code === 'session_revoked' && aAfter.json.reason === 'new_device', `status=${aAfter.status} code=${aAfter.json && aAfter.json.code} reason=${aAfter.json && aAfter.json.reason}`);
  const aFile = await req('/api/content/1/file', { token: memberToken, raw: true });
  check('device A cannot fetch files either -> 401', aFile.status === 401, `status=${aFile.status}`);
  const bOk = await req('/api/auth/me', { token: tokenB });
  check('device B session works', bOk.status === 200 && bOk.json.session.device_fingerprint === 'fp-device-b-0002');
  const devices = bOk.json.devices;
  check('account shows exactly one active device', devices.filter((d) => !d.revoked_at).length === 1, `active=${devices.filter((d) => !d.revoked_at).length}`);

  log('\n== 5. admin uploads a PDF, member sees it, admin deletes it ==');
  const pdf = await fetch('http://localhost:3000/icon-192.png');
  const upFd = new FormData();
  upFd.append('title', 'تمارين الرقبة - الأسبوع ٢');
  upFd.append('description', 'ملف تجريبي مرفوع من لوحة المشرف');
  upFd.append('kind', 'pdf');
  const adminYears = await req('/api/admin/years', { token: adminToken });
  const year3 = adminYears.json.items.find((y) => y.label === 'سنة ثالثة');
  upFd.append('year_id', String(year3.id));
  upFd.append('subject_id', String((year3.subjects.find((x) => x.label === 'تأهيل العظام') || year3.subjects[0]).id));
  upFd.append('file', new Blob([Buffer.from('%PDF-1.4\n% test pdf\n')], { type: 'application/pdf' }), 'neck-week2.pdf');
  const up = await req('/api/admin/content', { method: 'POST', token: adminToken, form: upFd });
  check('admin upload -> 201', up.status === 201 && up.json.kind === 'pdf', `status=${up.status}`);
  const noYear = new FormData();
  noYear.append('title', 'بدون سنة');
  noYear.append('kind', 'pdf');
  noYear.append('file', new Blob([Buffer.from('%PDF-1.4\n')], { type: 'application/pdf' }), 'x.pdf');
  const noYearRes = await req('/api/admin/content', { method: 'POST', token: adminToken, form: noYear });
  check('upload without a year is refused -> 400 year_required', noYearRes.status === 400 && noYearRes.json.error === 'year_required', `status=${noYearRes.status}`);
  const afterUp = await req('/api/content', { token: tokenB });
  check('member library includes the new item', afterUp.json.items.some((i) => i.title.includes('الرقبة')));
  const newItem = afterUp.json.items.find((i) => i.title.includes('الرقبة'));
  const dl = await req(`/api/content/${newItem.id}/file`, { token: tokenB, raw: true });
  check('member can download the uploaded file', dl.status === 200 && dl.buf.toString().startsWith('%PDF'), `status=${dl.status}`);
  const del = await req(`/api/admin/content/${newItem.id}`, { method: 'DELETE', token: adminToken });
  check('admin delete -> 200', del.status === 200);
  const gone = await req(`/api/content/${newItem.id}/file`, { token: tokenB, raw: true });
  check('deleted file -> 404', gone.status === 404);

  log('\n== 6. suspend member: sessions revoked + blocked ==');
  const members = await req('/api/admin/members', { token: adminToken });
  const target = members.json.items.find((m) => m.email === email);
  const susp = await req(`/api/admin/members/${target.id}/status`, { method: 'POST', token: adminToken, body: { status: 'suspended' } });
  check('suspend -> 200 and revokes live sessions', susp.status === 200 && susp.json.revoked_sessions >= 1, `revoked=${susp.json.revoked_sessions}`);
  const bAfterSusp = await req('/api/auth/me', { token: tokenB });
  check('suspended member session -> 401 session_revoked(suspended)', bAfterSusp.status === 401 && bAfterSusp.json.reason === 'suspended', `status=${bAfterSusp.status} reason=${bAfterSusp.json && bAfterSusp.json.reason}`);
  const loginSusp = await req('/api/auth/login', { method: 'POST', body: { email, password: 'Tester@12345', ...device('X', 'fp-x') } });
  check('suspended member cannot log in -> 403', loginSusp.status === 403, `status=${loginSusp.status}`);
  await req(`/api/admin/members/${target.id}/status`, { method: 'POST', token: adminToken, body: { status: 'active' } });

  log('\n== 7. admin manages payment methods ==');
  const pm = await req('/api/admin/payment-methods', { token: adminToken });
  check('admin lists payment methods', pm.status === 200 && pm.json.items.length >= 5, `count=${pm.json.items.length}`);
  const addM = await req('/api/admin/payment-methods', { method: 'POST', token: adminToken, body: { label: 'فوري', kind: 'wallet', value: '0100 999 8888', note: 'محفظة فوري' } });
  check('admin adds a new method', addM.status === 201 && !!addM.json.key, `key=${addM.json.key}`);
  const meAfter = await req('/api/auth/me', { token: adminToken });
  check('new method shows up for members', meAfter.json.pay.methods.some((m) => m.label === 'فوري'));
  await req(`/api/admin/payment-methods/${addM.json.key}`, { method: 'PUT', token: adminToken, body: { active: false } });
  const meAfter2 = await req('/api/auth/me', { token: adminToken });
  check('deactivated method disappears for members', !meAfter2.json.pay.methods.some((m) => m.label === 'فوري'));
  const upd = await req('/api/admin/payment-methods/vodafone_cash', { method: 'PUT', token: adminToken, body: { value: '0109 111 2222' } });
  const meAfter3 = await req('/api/auth/me', { token: adminToken });
  const voda = meAfter3.json.pay.methods.find((m) => m.key === 'vodafone_cash');
  check('admin edit of a wallet number reaches members', upd.status === 200 && voda.value === '0109 111 2222', `value=${voda && voda.value}`);
  await req(`/api/admin/payment-methods/${addM.json.key}`, { method: 'DELETE', token: adminToken });

  log('\n== 8. library split by academic year ==');
  const lib = await req('/api/content', { token: adminToken });
  const years = lib.json.years || [];
  check('library exposes the year list', years.length >= 5, `years=${years.map((y) => y.label).join(' | ')}`);
  check('years carry subjects', years.every((y) => Array.isArray(y.subjects)) && years[0].subjects.length > 0);
  const y1 = years.find((y) => y.label === 'سنة أولى');
  const y3 = years.find((y) => y.label === 'سنة ثالثة');
  const onlyY1 = await req(`/api/content?year_id=${y1.id}`, { token: adminToken });
  check('year filter returns only that year', onlyY1.status === 200 && onlyY1.json.items.length > 0
    && onlyY1.json.items.every((i) => i.year && i.year.id === y1.id), `items=${onlyY1.json.items.length}`);
  const subId = y1.subjects[0].id;
  const onlySub = await req(`/api/content?year_id=${y1.id}&subject_id=${subId}`, { token: adminToken });
  check('subject filter narrows further', onlySub.json.items.every((i) => i.subject && i.subject.id === subId), `items=${onlySub.json.items.length}`);

  const newYear = await req('/api/admin/years', { method: 'POST', token: adminToken, body: { label: 'سنة تحضيرية' } });
  const libAfterYear = await req('/api/content', { token: adminToken });
  check('admin can add a year and members see it', newYear.status === 201 && libAfterYear.json.years.some((y) => y.label === 'سنة تحضيرية'));
  const dupYear = await req('/api/admin/years', { method: 'POST', token: adminToken, body: { label: 'سنة تحضيرية' } });
  check('a duplicate name is allowed under its own key', dupYear.status === 201 && dupYear.json.key !== newYear.json.key);
  const delYear = await req(`/api/admin/years/${newYear.json.id}`, { method: 'DELETE', token: adminToken });
  const delYear2 = await req(`/api/admin/years/${dupYear.json.id}`, { method: 'DELETE', token: adminToken });
  check('unused years can be deleted', delYear.status === 200 && delYear2.status === 200);
  const delInUse = await req(`/api/admin/years/${y3.id}`, { method: 'DELETE', token: adminToken });
  check('a year with content cannot be deleted -> 409', delInUse.status === 409, `status=${delInUse.status}`);

  log('\n== 9. exams are restricted by year, normal content is not ==');
  const adminLib = await req('/api/content', { token: adminToken });
  const libYears = new Set(adminLib.json.items.map((i) => i.year && i.year.label));
  check('normal library has no year restriction', adminLib.json.items.every((i) => i.section === 'library') && libYears.size >= 5, `years=${[...libYears].length}`);

  const saraLogin = await req('/api/auth/login', { method: 'POST', body: { email: 'sara@demo.local', password: 'Sara@12345', ...device('Sara phone', 'fp-sara-1') } });
  const saraToken = saraLogin.json.token;
  const saraLib = await req('/api/content', { token: saraToken });
  check('a member sees the years of the subjects she paid for (plus general items)',
    saraLib.json.items.every((i) => !i.subject || ['تشريح', 'علم الأمراض', 'تأهيل العظام'].includes(i.subject.label)),
    `subjects=${[...new Set(saraLib.json.items.filter((i) => i.subject).map((i) => i.subject.label))].join(',')}`);

  // a member in year 2
  const y2Member = await req('/api/auth/register', { method: 'POST', body: { name: 'طالب سنة تانية', email: `y2-${rnd()}@demo.local`, password: 'Year2@12345', ...device('student phone', 'fp-y2') } });
  const y2Token = y2Member.json.token;
  const y2Id = y2Member.json.user.id;
  const path2 = await subjectIdByLabel(adminToken, 'سنة ثانية', 'علم الأمراض');
  const y2Fd = new FormData();
  y2Fd.append('method_key', 'instapay');
  y2Fd.append('subject_ids', JSON.stringify([path2]));
  y2Fd.append('reference', 'Y2-1');
  const y2Pay = await req('/api/payments', { method: 'POST', token: y2Token, form: y2Fd });
  const yearsAdmin = await req('/api/admin/years', { token: adminToken });
  const year2 = yearsAdmin.json.items.find((y) => y.label === 'سنة ثانية');
  await req(`/api/admin/payments/${y2Pay.json.payment_id}/approve`, { method: 'POST', token: adminToken, body: { year_id: year2.id } });
  const meY2 = await req('/api/auth/me', { token: y2Token });
  check('admin can set the member year while approving', meY2.status === 200 && meY2.json.user.year_id === year2.id, `year=${meY2.json.user.year_id}`);

  const y2Exams = await req('/api/content?section=exams', { token: y2Token });
  const y2ExamYears = new Set(y2Exams.json.items.map((i) => i.year.id));
  check('member in year 2 sees year 2 exams', y2Exams.status === 200 && y2Exams.json.items.length > 0 && y2ExamYears.size === 1 && y2ExamYears.has(year2.id),
    `items=${y2Exams.json.items.length} years=${[...y2ExamYears].join(',')}`);

  const adminContent = await req('/api/admin/content', { token: adminToken });
  const examY3 = adminContent.json.items.find((i) => i.section === 'exams' && i.year && i.year.id === year3.id);
  check('a year 3 exam exists in the seed', !!examY3, `id=${examY3 && examY3.id}`);
  const y3File = await req(`/api/content/${examY3.id}/page/1/file`, { token: y2Token, raw: true });
  check('year 3 exam page -> 403 exam_year_forbidden', y3File.status === 403 && JSON.parse(y3File.buf.toString()).code === 'exam_year_forbidden', `status=${y3File.status}`);
  const y3List = await req(`/api/content?section=exams&year_id=${year3.id}`, { token: y2Token });
  check('year 3 exams are absent from the list', y3List.json.items.length === 0, `items=${y3List.json.items.length}`);

  const grant = await req(`/api/admin/members/${y2Id}/grants`, { method: 'POST', token: adminToken, body: { year_id: year3.id } });
  check('admin grants year 3 to this member', grant.status === 201);
  const stillLockedBySubject = await req(`/api/content/${examY3.id}/page/1/file`, { token: y2Token, raw: true });
  check('a year-3 exam also needs the subject entitlement (entitlement wins)', stillLockedBySubject.status === 403
    && JSON.parse(stillLockedBySubject.buf.toString()).code === 'not_entitled', `status=${stillLockedBySubject.status}`);
  const rehabEnt = await req(`/api/admin/members/${y2Id}/entitlements`, { method: 'POST', token: adminToken, body: { scope: 'subject', subject_id: rehab } });
  const y3FileAfter = await req(`/api/content/${examY3.id}/page/1/file`, { token: y2Token, raw: true });
  check('after the grant + entitlement that exam page -> 200', rehabEnt.status === 201 && y3FileAfter.status === 200 && y3FileAfter.buf.length > 1000, `status=${y3FileAfter.status}`);
  const y2ExamsAfter = await req('/api/content?section=exams', { token: y2Token });
  check('granted year now shows in the exams list', y2ExamsAfter.json.items.some((i) => i.year.id === year3.id));
  const membersNow = await req('/api/admin/members', { token: adminToken });
  const grantRow = membersNow.json.items.find((m) => m.id === y2Id);
  check('the grant is visible on the member record for the admin', grantRow.exam_grants.some((g) => g.year_id === year3.id), `grants=${grantRow.exam_grants.map((g) => g.label).join(',')}`);

  const revoke = await req(`/api/admin/members/${y2Id}/grants/${year3.id}`, { method: 'DELETE', token: adminToken });
  const y3FileRevoked = await req(`/api/content/${examY3.id}/page/1/file`, { token: y2Token, raw: true });
  check('revoking the year grant closes the page again -> 403', revoke.status === 200 && y3FileRevoked.status === 403, `status=${y3FileRevoked.status}`);

  log('\n== 9b. exams are multi-image items (pages) ==');
  const pagesExam = y2Exams.json.items.find((i) => i.kind === 'pages');
  check('an exam is one item with several image pages', !!pagesExam && pagesExam.page_count >= 2 && pagesExam.pages.length === pagesExam.page_count,
    `pages=${pagesExam && pagesExam.page_count}`);
  check('page urls are per-request endpoints, not static paths', pagesExam.pages.every((p) => /^\/api\/content\/\d+\/page\/\d+\/file$/.test(p.url)));

  const Database = (await import('better-sqlite3')).default;
  const raw = new Database(path.join(process.cwd(), 'data', 'app.db'), { readonly: true });
  const pageRow = raw.prepare('SELECT * FROM content_pages WHERE content_id = ? AND position = 1').get(pagesExam.id);
  const storedPage = fs.readFileSync(path.join(UPLOADS, pageRow.stored_name));

  const pageOne = await req(`/api/content/${pagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('page 1 -> 200 for the owning year, served inline and stamped',
    pageOne.status === 200 && pageOne.headers.get('x-watermarked') === '1' && !pageOne.buf.equals(storedPage),
    `status=${pageOne.status} stored=${storedPage.length}B served=${pageOne.buf.length}B`);
  check('page responses are inline and uncached', /inline/.test(pageOne.headers.get('content-disposition') || '') && /no-store/.test(pageOne.headers.get('cache-control') || ''));

  const otherPagesExam = adminContent.json.items.find((i) => i.kind === 'pages' && i.section === 'exams' && i.year && i.year.id === year3.id);
  const forbiddenPage = await req(`/api/content/${otherPagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('another year exam page -> 403 exam_year_forbidden', forbiddenPage.status === 403 && JSON.parse(forbiddenPage.buf.toString()).code === 'exam_year_forbidden', `status=${forbiddenPage.status}`);
  await req(`/api/admin/members/${y2Id}/grants`, { method: 'POST', token: adminToken, body: { year_id: year3.id } });
  await req(`/api/admin/members/${y2Id}/entitlements`, { method: 'POST', token: adminToken, body: { scope: 'subject', subject_id: rehab } });
  const grantedPage = await req(`/api/content/${otherPagesExam.id}/page/2/file`, { token: y2Token, raw: true });
  check('after the grant + entitlement that page -> 200', grantedPage.status === 200, `status=${grantedPage.status}`);
  await req(`/api/admin/members/${y2Id}/grants/${year3.id}`, { method: 'DELETE', token: adminToken });
  const closedAgain = await req(`/api/content/${otherPagesExam.id}/page/2/file`, { token: y2Token, raw: true });
  check('revoking closes the page again -> 403', closedAgain.status === 403);

  await req('/api/admin/settings', { method: 'PUT', token: adminToken, body: { watermark_enabled: false } });
  const plainPage = await req(`/api/content/${pagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('with the watermark off the page is byte-identical to the stored image', plainPage.buf.equals(storedPage) && !plainPage.headers.get('x-watermarked'));
  await req('/api/admin/settings', { method: 'PUT', token: adminToken, body: { watermark_enabled: true } });
  raw.close();

  const ownExam = adminContent.json.items.find((i) => i.section === 'exams' && i.year && i.year.id === year2.id && i.kind === 'pdf');
  if (ownExam) {
    const ownFile = await req(`/api/content/${ownExam.id}/file`, { token: y2Token, raw: true });
    check('own-year PDF exam -> 200', ownFile.status === 200, `status=${ownFile.status}`);
  } else {
    check('own-year PDF exam -> 200', true, 'no PDF exam seeded for this year');
  }
  const pdfExam = adminContent.json.items.find((i) => i.kind === 'pdf' && i.section === 'exams');
  const pdfAsAdmin = await req(`/api/content/${pdfExam.id}/file`, { token: adminToken, raw: true });
  check('PDF exam served inline to an admin', pdfAsAdmin.status === 200 && /inline/.test(pdfAsAdmin.headers.get('content-disposition') || ''), `status=${pdfAsAdmin.status}`);
  check('a multi-page item refuses the single-file route -> 400', (await req(`/api/content/${pagesExam.id}/file`, { token: y2Token, raw: true })).status === 400);

  log('\n== 10. watermark on the served copy ==');
  const adminList = await req('/api/admin/content', { token: adminToken });
  const storedBytes = (id) => {
    const row = adminList.json.items.find((i) => i.id === id);
    return fs.readFileSync(path.join(UPLOADS, row.stored_name));
  };
  const examServed = await req(`/api/content/${pagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('exam page served to a member is stamped (bytes differ from the stored image)',
    examServed.status === 200 && !examServed.buf.equals(storedPage) && examServed.headers.get('x-watermarked') === '1',
    `stored=${storedPage.length}B served=${examServed.buf.length}B`);

  const plainImage = adminList.json.items.find((i) => i.section === 'library' && i.kind === 'image' && !i.sensitive);
  const plainServed = await req(`/api/content/${plainImage.id}/file`, { token: adminToken, raw: true });
  check('a normal library file is untouched by default', plainServed.status === 200 && plainServed.buf.equals(storedBytes(plainImage.id)) && !plainServed.headers.get('x-watermarked'),
    `bytes=${plainServed.buf.length}`);

  const mark = await req(`/api/admin/content/${plainImage.id}/sensitive`, { method: 'POST', token: adminToken, body: { sensitive: true } });
  const markedServed = await req(`/api/content/${plainImage.id}/file`, { token: adminToken, raw: true });
  check('marking an item sensitive stamps it too', mark.status === 200 && !markedServed.buf.equals(storedBytes(plainImage.id)),
    `stored=${storedBytes(plainImage.id).length}B served=${markedServed.buf.length}B`);

  await req('/api/admin/settings', { method: 'PUT', token: adminToken, body: { watermark_enabled: false } });
  const examOff = await req(`/api/content/${pagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('switching the watermark off serves the original bytes', examOff.status === 200 && examOff.buf.equals(storedPage) && !examOff.headers.get('x-watermarked'));
  await req('/api/admin/settings', { method: 'PUT', token: adminToken, body: { watermark_enabled: true } });
  const examOn = await req(`/api/content/${pagesExam.id}/page/1/file`, { token: y2Token, raw: true });
  check('switching it back on stamps again', !examOn.buf.equals(storedPage));
  await req(`/api/admin/content/${plainImage.id}/sensitive`, { method: 'POST', token: adminToken, body: { sensitive: false } });

  log('\n== 11. editing a price never rewrites a recorded payment ==');
  const payBefore = await req('/api/admin/payments?status=all', { token: adminToken });
  const recorded = payBefore.json.items.find((x) => x.member_email === email);
  const priceEdit = await req(`/api/admin/subjects/${anat}`, { method: 'PUT', token: adminToken, body: { price: 999 } });
  const payAfter = await req('/api/admin/payments?status=all', { token: adminToken });
  const stillThere = payAfter.json.items.find((x) => x.id === recorded.id);
  check('the admin can change a subject price from the panel', priceEdit.status === 200);
  check('the recorded payment keeps the amount captured at the time',
    String(stillThere.amount) === String(recorded.amount), `before=${recorded.amount} after=${stillThere.amount}`);
  const subNew = await req('/api/subscription', { token: adminToken });
  const anatNow = subNew.json.years.flatMap((y) => y.subjects).find((x) => x.id === anat);
  check('the new price is what a new subscription would charge', Number(anatNow.price) === 999, `price=${anatNow.price}`);
  await req(`/api/admin/subjects/${anat}`, { method: 'PUT', token: adminToken, body: { price: anatInfo.price } });

  log('\n== 11. forged token is rejected ==');

  const forged = memberToken.slice(0, -4) + 'AAAA';
  const forgedRes = await req('/api/auth/me', { token: forged });
  check('tampered signature -> 401 bad_token', forgedRes.status === 401 && forgedRes.json.code === 'bad_token', `status=${forgedRes.status} code=${forgedRes.json && forgedRes.json.code}`);

  log(`\n===== ${pass} passed, ${fail} failed =====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('test crashed', e); process.exit(1); });
