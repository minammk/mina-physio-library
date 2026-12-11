/* Visual end-to-end run: member flow, admin flow (payments, content by year, years, members,
   scope switch), two-device kick. Writes screenshots to ./screenshots + summary.json */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = path.join(process.cwd(), 'screenshots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@mina-physio.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@12345';
const MEMBER = {
  name: 'نور مجدي',
  email: `e2e-${Date.now().toString().slice(-6)}@demo.local`,
  password: 'Nour@12345',
  phone: `0109${String(Date.now()).slice(-7)}`, // added later from the account screen, never at registration
};
const shots = [];
const notes = [];
const errors = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name, opts = {}) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts });
  shots.push(name);
  console.log('  shot', name);
}
async function shotFull(page, name) {
  const style = await page.addStyleTag({ content: '.nav{display:none!important} .topbar{position:static!important}' });
  await wait(180);
  await shot(page, name, { fullPage: true });
  await page.evaluate((el) => el.remove(), style);
  await wait(120);
}
async function typeInto(page, sel, value) {
  await page.waitForSelector(sel, { visible: true });
  await page.click(sel);
  await page.type(sel, value, { delay: 5 });
}
async function replaceInto(page, sel, value) {
  await page.waitForSelector(sel, { visible: true });
  await page.click(sel);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type(sel, value, { delay: 5 });
}
async function jsClick(page, sel) {
  await page.waitForSelector(sel, { visible: true });
  await page.$eval(sel, (el) => el.click());
}
async function bodyHas(page, needle) {
  return page.evaluate((n) => document.body.innerText.includes(n), needle);
}
async function clickInCard(page, containsText, buttonText) {
  const ok = await page.evaluate(({ containsText, buttonText }) => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.innerText.includes(containsText));
    if (!card) return false;
    const btn = [...card.querySelectorAll('button')].find((b) => b.innerText.includes(buttonText));
    if (!btn) return false;
    btn.click();
    return true;
  }, { containsText, buttonText });
  if (!ok) throw new Error(`card/button not found: "${containsText}" / "${buttonText}"`);
}
async function selectByText(page, sel, text) {
  const value = await page.$$eval(`${sel} option`, (opts, t) => {
    const o = opts.find((x) => x.textContent.trim() === t);
    return o ? o.value : '';
  }, text);
  if (!value) throw new Error(`option "${text}" not found in ${sel}`);
  await page.select(sel, value);
  return value;
}
async function clickChip(page, containerTestId, text) {
  const ok = await page.evaluate(({ containerTestId, text }) => {
    const box = document.querySelector(`[data-testid=${containerTestId}]`);
    if (!box) return false;
    const b = [...box.querySelectorAll('button')].find((x) => x.textContent.trim() === text);
    if (!b) return false;
    b.click(); return true;
  }, { containerTestId, text });
  if (!ok) throw new Error(`chip "${text}" not found in ${containerTestId}`);
}
async function ensureLoggedIn(p, email, password) {
  if (await p.$('[data-testid=nav-library]')) return;
  const kickedBtn = await p.$('[data-testid=kicked-card] button');
  if (kickedBtn) { await kickedBtn.click(); await p.waitForSelector('[data-testid=tab-login]'); }
  if (await p.$('[data-testid=auth-identifier]')) {
    await typeInto(p, '[data-testid=auth-identifier]', email);
    await typeInto(p, '[data-testid=reg-password]', password);
    await p.click('[data-testid=auth-submit]');
  }
  await p.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--disable-features=NetworkServiceSandbox'],
  defaultViewport: null,
});

try {
  /* ================= MEMBER: register + locked ================= */
  console.log('\n== member flow ==');
  const memberCtx = await browser.createBrowserContext();
  const m = await memberCtx.newPage();
  await m.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
  await m.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  m.on('pageerror', (e) => errors.push(`member: ${e.message}`));
  await m.goto(BASE, { waitUntil: 'networkidle2' });
  await m.waitForSelector('[data-testid=tab-register]');
  await shot(m, '00-login');

  await m.click('[data-testid=tab-register]');
  await typeInto(m, '[data-testid=reg-name]', MEMBER.name);
  await typeInto(m, '[data-testid=reg-email]', MEMBER.email);
  await typeInto(m, '[data-testid=reg-password]', MEMBER.password);
  await wait(200);
  await shot(m, '01-register-filled');
  await jsClick(m, '[data-testid=auth-submit]');
  await m.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
  await wait(900);
  notes.push(`locked library visible after register: ${await bodyHas(m, 'المكتبة مقفولة')}`);
  await shot(m, '02-library-locked');

  /* subscribe screen: the student picks the subjects, the total is computed */
  await m.click('[data-testid=nav-pay]');
  await m.waitForSelector('[data-testid=sub-total]');
  await wait(500);
  await shotFull(m, '03-subscribe-subjects');
  const pick = async (label) => m.evaluate((l) => {
    const el = [...document.querySelectorAll('.pay-method')].find((x) => x.innerText.includes(l) && x.querySelector('.radio'));
    if (el) el.click();
    return !!el;
  }, label);
  const pickedA = await pick('تشريح');
  const pickedB = await pick('تأهيل العظام');
  await pick('علم الأمراض');
  await pick('أساسيات العلاج الطبيعي');
  await wait(600);
  notes.push(`student picked two subjects (${pickedA}, ${pickedB}) and the total updated: ${await bodyHas(m, 'جنيه')}`);
  await shotFull(m, '04-subscribe-selected');
  await typeInto(m, '[data-testid=pay-reference]', 'IPN-2026-88421');
  const fileInput = await m.$('[data-testid=pay-file]');
  await fileInput.uploadFile(path.join(process.cwd(), 'fixtures', 'proof-instapay.png'));
  await wait(400);
  await shotFull(m, '04b-subscribe-proof');
  await jsClick(m, '[data-testid=pay-submit]');
  await wait(1600);
  notes.push(`pending banner after submit: ${await bodyHas(m, 'بانتظار مراجعة المشرف')}`);
  await shotFull(m, '05-payment-pending');

  /* ================= ADMIN ================= */
  console.log('\n== admin flow ==');
  const adminCtx = await browser.createBrowserContext();
  const a = await adminCtx.newPage();
  a.on('dialog', (d) => d.accept());
  await a.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  await a.setViewport({ width: 1180, height: 900, deviceScaleFactor: 2 });
  a.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await a.goto(BASE, { waitUntil: 'networkidle2' });
  await a.waitForSelector('[data-testid=auth-identifier]');
  await typeInto(a, '[data-testid=auth-identifier]', ADMIN_EMAIL);
  await typeInto(a, '[data-testid=reg-password]', ADMIN_PASSWORD);
  await jsClick(a, '[data-testid=auth-submit]');
  await a.waitForSelector('[data-testid=nav-payments]', { timeout: 15000 });
  await wait(1200);
  await shot(a, '10-admin-payments');

  notes.push(`admin sees the requested subjects on the payment row: ${await bodyHas(a, 'المواد المطلوبة')}`);
  await clickInCard(a, MEMBER.email, 'تأكيد الدفع');
  await wait(1200);
  notes.push(`approve toast seen: ${await bodyHas(a, 'تم تأكيد الدفع')}`);
  await shot(a, '11-admin-approved');

  /* upload a PDF into a year + subject */
  await a.click('[data-testid=nav-content]');
  await a.waitForSelector('[data-testid=up-title]');
  await wait(500);
  await shot(a, '12-admin-content');
  await typeInto(a, '[data-testid=up-title]', 'تمارين الرقبة - الأسبوع ٢');
  await typeInto(a, '[data-testid=up-desc]', 'ملف PDF مرفوع من لوحة المشرف أثناء الاختبار.');
  const chosenYear = await selectByText(a, '[data-testid=up-year]', 'سنة ثالثة');
  const chosenSubject = await selectByText(a, '[data-testid=up-subject]', 'تأهيل العظام');
  const upFile = await a.$('[data-testid=up-file]');
  await upFile.uploadFile(path.join(process.cwd(), 'seed-assets', 'shoulder-week1.pdf'));
  await wait(400);
  await shotFull(a, '13-admin-upload-form');
  await jsClick(a, '[data-testid=up-submit]');
  await wait(1700);
  notes.push(`upload into سنة ثالثة / تأهيل العظام: ${await bodyHas(a, 'تم رفع المحتوى')} (year=${chosenYear}, subject=${chosenSubject})`);
  await shotFull(a, '14-admin-uploaded');

  await jsClick(a, '[data-testid=up-section-exams]');
  await wait(300);
  await typeInto(a, '[data-testid=up-title]', 'امتحان تأهيل العظام - دور ثاني');
  await selectByText(a, '[data-testid=up-year]', 'سنة ثالثة');
  const examFile = await a.$('[data-testid=up-file]');
  // a different file than the previous upload, so the input fires a change event
  await examFile.uploadFile(path.join(process.cwd(), 'fixtures', 'proof-instapay.png'));
  await wait(400);
  await shotFull(a, '14b-admin-exam-upload');
  await jsClick(a, '[data-testid=up-submit]');
  await wait(1600);
  notes.push(`admin uploaded an exam into سنة ثالثة: ${await bodyHas(a, 'امتحان تأهيل العظام - دور ثاني')}`);

  /* years: data-driven, add one and remove it again */
  const sens = await a.$('[data-testid^=sensitive-]');
  if (sens) {
    await sens.click();
    await wait(1200);
    notes.push(`admin marked a library file as sensitive: ${await bodyHas(a, 'علامة مائية')}`);
    await shotFull(a, '14c-admin-sensitive-flag');
  }

  /* multi-image exam upload (pages) */
  await jsClick(a, '[data-testid=nav-content]');
  await wait(700);
  await jsClick(a, '[data-testid=up-section-exams]');
  await jsClick(a, '[data-testid=kind-pages]');
  await wait(300);
  await typeInto(a, '[data-testid=up-title]', 'امتحان تأهيل العظام - صور الصفحات');
  await selectByText(a, '[data-testid=up-year]', 'سنة ثالثة');
  const pagesInput = await a.$('[data-testid=up-files]');
  await pagesInput.uploadFile(path.join(process.cwd(), 'seed-assets', 'exam-page-1.png'), path.join(process.cwd(), 'seed-assets', 'exam-page-2.png'), path.join(process.cwd(), 'seed-assets', 'exam-page-3.png'));
  await wait(500);
  await shotFull(a, '14d-admin-pages-upload');
  await jsClick(a, '[data-testid=up-submit]');
  await wait(1800);
  notes.push(`admin uploaded a 3-page exam: ${await bodyHas(a, '3 صفحات')}`);
  await shotFull(a, '14e-admin-pages-uploaded');

  await a.click('[data-testid=nav-years]');
  await a.waitForSelector('[data-testid=new-year]');
  await wait(800);
  await shotFull(a, '20-admin-years');
  await typeInto(a, '[data-testid=new-year]', 'سنة تحضيرية');
  await jsClick(a, '[data-testid=add-year]');
  await wait(1400);
  notes.push(`admin added a year from the panel: ${await bodyHas(a, 'سنة تحضيرية')}`);
  await shotFull(a, '21-admin-year-added');
  await a.evaluate(() => {
    const card = [...document.querySelectorAll('.pay-method-editor')].find((c) => c.innerText.includes('سنة تحضيرية'));
    const btn = card && card.querySelector('.btn.danger');
    if (btn) btn.click();
  });
  await wait(1200);

  /* members: assign a year */
  await a.click('[data-testid=nav-members]');
  await a.waitForSelector('.card');
  await wait(900);
  await shotFull(a, '15-admin-members');
  const memberSelect = await a.evaluate((email) => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.innerText.includes(email));
    const sel = card && card.querySelector('select');
    return sel ? sel.getAttribute('data-testid') : null;
  }, MEMBER.email);
  if (memberSelect) {
    await selectByText(a, `[data-testid="${memberSelect}"]`, 'سنة أولى');
    await wait(1300);
  }
  notes.push(`member year assigned from the panel: ${await bodyHas(a, 'سنة أولى')}`);
  await shotFull(a, '22-admin-member-year');

  await clickInCard(a, MEMBER.email, 'إيقاف العضو');
  await wait(1400);
  notes.push(`suspend toast seen: ${await bodyHas(a, 'تم إيقاف')}`);
  await shotFull(a, '16-admin-member-suspended');
  await clickInCard(a, MEMBER.email, 'تنشيط العضو');
  await wait(1200);
  await shotFull(a, '17-admin-member-reactivated');

  await a.click('[data-testid=nav-devices]');
  await wait(900);
  await shotFull(a, '18-admin-devices');
  await a.click('[data-testid=nav-settings]');
  await wait(900);
  await shotFull(a, '19-admin-payment-methods');
  await shotFull(a, '23-admin-settings');
  await jsClick(a, '[data-testid=watermark-toggle]');
  await jsClick(a, '[data-testid=save-watermark]');
  await wait(900);
  notes.push(`watermark switched off from the panel: ${await bodyHas(a, 'تم حفظ الإعداد')}`);
  await jsClick(a, '[data-testid=watermark-toggle]');
  await jsClick(a, '[data-testid=save-watermark]');
  await wait(900);
  notes.push(`watermark switched back on: ${await bodyHas(a, 'شغالة')}`);

  /* ================= MEMBER: suspended -> kicked, then year-restricted library ================= */
  console.log('\n== member notices the suspend on its own (polling, no reload) ==');
  await m.waitForSelector('[data-testid=kicked-card]', { timeout: 25000 }).catch(() => {});
  notes.push(`device A showed the session-closed screen after the admin suspended the account: ${await bodyHas(m, 'اتقفلت الجلسة')}`);
  await shot(m, '30-member-kicked-by-suspend');
  await ensureLoggedIn(m, MEMBER.email, MEMBER.password);
  await wait(1600);
  await m.click('[data-testid=tab-exams]');
  await wait(1400);
  const ownExamOnly = await m.evaluate(() => [...document.querySelectorAll('[data-testid^=exam-group-]')].map((g) => g.innerText.split('\n')[0]));
  notes.push(`member (سنة أولى) sees these exam groups: ${ownExamOnly.join(' | ')}`);
  await shotFull(m, '31-library-exams-own-year');

  /* open the multi-page exam: pages, next/prev, zoom */
  const pageCard = await m.$('[data-testid^=content-pages-]');
  if (pageCard) {
    await pageCard.click();
    await m.waitForSelector('[data-testid=page-image]', { timeout: 15000 }).catch(() => {});
    await wait(1400);
    notes.push(`exam opens as pages: ${await bodyHas(m, 'صفحة 1 من 3')}`);
    await shot(m, '31a-exam-page-1');
    await m.click('.page-nav.next');
    await wait(1600);
    await shot(m, '31a-exam-page-2');
    await m.click('[data-testid=page-image]', { clickCount: 2 });
    await wait(900);
    await shot(m, '31a-exam-page-zoomed');
    await m.click('[data-testid=media-modal] .icon-btn');
    await wait(400);
  }

  await a.click('[data-testid=nav-members]');
  await wait(900);
  const grantSelect = await a.evaluate((email) => {
    const card = [...document.querySelectorAll('.card')].find((c) => c.innerText.includes(email));
    const sel = card && card.querySelector('select[data-testid^=grant-add-]');
    return sel ? sel.getAttribute('data-testid') : null;
  }, MEMBER.email);
  if (grantSelect) {
    await selectByText(a, `[data-testid="${grantSelect}"]`, 'سنة ثالثة');
    await wait(1400);
  }
  notes.push(`admin granted سنة ثالثة exams to the member: ${await bodyHas(a, 'تمت إضافة الصلاحية')}`);
  await shotFull(a, '24-admin-member-grant');

  await m.reload({ waitUntil: 'networkidle2' });
  await m.waitForSelector('[data-testid=nav-library]');
  await wait(1200);
  await m.click('[data-testid=tab-exams]');
  await wait(1400);
  const withGrant = await m.evaluate(() => [...document.querySelectorAll('[data-testid^=exam-group-]')].map((g) => g.innerText.split('\n')[0]));
  notes.push(`after the grant the member sees: ${withGrant.join(' | ')}`);
  await shotFull(m, '31b-library-exams-with-grant');
  await m.click('[data-testid=tab-content]');
  await wait(1200);

  console.log('\n== member library: all years, then filters ==');
  await m.reload({ waitUntil: 'networkidle2' });
  await m.waitForSelector('[data-testid=nav-library]');
  await wait(1400);
  notes.push(`library unlocked after approval: ${await bodyHas(m, 'برنامج تأهيل الكتف')}`);
  await shot(m, '32-library-all-years');

  await clickChip(m, 'year-filter', 'سنة أولى');
  await wait(1200);
  notes.push(`year filter applied: ${await bodyHas(m, 'خريطة عضلات الظهر')} (only year-1 items should remain)`);
  await shot(m, '33-library-year-filter');

  await clickChip(m, 'subject-filter', 'تشريح');
  await wait(1200);
  await shot(m, '34-library-subject-filter');

  /* media viewers */
  await clickChip(m, 'year-filter', 'كل السنوات');
  await wait(1000);
  const audioCard = await m.$('[data-testid^=content-audio-]');
  if (audioCard) await audioCard.click();
  await m.waitForSelector('[data-testid=media-modal] audio', { timeout: 8000 }).catch(() => {});
  await wait(1400);
  await shot(m, '35-audio-player');
  await m.click('[data-testid=media-modal] .icon-btn');
  await wait(400);

  const videoCard = await m.$('[data-testid^=content-video-]');
  if (videoCard) await videoCard.click();
  await wait(1500);
  await m.$eval('[data-testid=media-modal] video', (v) => { v.currentTime = 3; return v.play().catch(() => {}); }).catch(() => {});
  await wait(1500);
  await shot(m, '36-video-player');
  await m.click('[data-testid=media-modal] .icon-btn');
  await wait(400);

  const imageCard = await m.$('[data-testid^=content-image-]');
  if (imageCard) await imageCard.click();
  await wait(1500);
  await shot(m, '37-image-preview');
  await m.click('[data-testid=media-modal] .icon-btn');
  await wait(300);

  const pdfCard = await m.$('[data-testid^=content-pdf-]');
  if (pdfCard) await pdfCard.click();
  await wait(1200);
  await shot(m, '38-pdf-view');
  await m.click('[data-testid=media-modal] .icon-btn');
  await wait(300);

  await m.click('[data-testid=nav-account]');
  await wait(700);
  await shotFull(m, '39-account-device');

  /* ================= MOBILE NUMBER ON THE ACCOUNT ================= */
  console.log('\n== mobile on the account ==');
  await typeInto(m, '[data-testid=account-phone-input]', MEMBER.phone);
  await jsClick(m, '[data-testid=account-phone-save]');
  await wait(1200);
  const phoneSaved = await bodyHas(m, 'تم حفظ رقم الموبايل');
  notes.push(`member saved a mobile on the account screen: ${phoneSaved}`);
  const phoneInField = await m.$eval('[data-testid=account-phone-input]', (el) => el.value);
  notes.push(`account screen shows the saved mobile: ${phoneInField === MEMBER.phone} (${phoneInField})`);
  await wait(2600); // let the toast clear so the saved row is not hidden behind it
  await shotFull(m, '39b-account-phone');

  /* ================= TWO DEVICES ================= */
  console.log('\n== two-device test ==');
  const phone2 = await browser.createBrowserContext();
  const p2 = await phone2.newPage();
  await p2.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
  await p2.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  p2.on('pageerror', (e) => errors.push(`deviceB: ${e.message}`));
  await p2.goto(BASE, { waitUntil: 'networkidle2' });
  await p2.waitForSelector('[data-testid=auth-identifier]');
  await typeInto(p2, '[data-testid=auth-identifier]', MEMBER.phone);
  await typeInto(p2, '[data-testid=reg-password]', MEMBER.password);
  await jsClick(p2, '[data-testid=auth-submit]');
  await p2.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
  await wait(1000);
  await shot(p2, '40-device-b-logged-in');
  await p2.click('[data-testid=nav-account]');
  await wait(800);
  await shotFull(p2, '41-device-b-account');

  const kickStart = Date.now();
  await m.waitForSelector('[data-testid=kicked-card]', { timeout: 25000 });
  notes.push(`device B signed in with the mobile number, not the email: ${MEMBER.phone}`);
  notes.push(`device A showed the kicked screen by itself ${((Date.now() - kickStart) / 1000).toFixed(1)}s after device B signed in (no reload, no click)`);
  await wait(500);
  await shot(m, '42-device-a-kicked');

  await a.click('[data-testid=nav-devices]');
  await wait(1200);
  await shotFull(a, '43-admin-devices-after-kick');

  const manifest = await p2.evaluate(async () => {
    const r = await fetch('/manifest.webmanifest');
    const j = await r.json();
    const regs = await navigator.serviceWorker.getRegistrations();
    return { name: j.name, display: j.display, icons: j.icons.length, sw: regs.length };
  });
  notes.push(`manifest: ${manifest.name} / display=${manifest.display} / icons=${manifest.icons} / sw-registrations=${manifest.sw}`);

  /* ================= ADMIN SETS A MEMBER'S MOBILE ================= */
  const memberId = await a.evaluate(async (email) => {
    const token = localStorage.getItem('pt_token');
    const r = await fetch('/api/admin/members', { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    const found = (j.items || []).find((x) => x.email === email);
    return found ? found.id : null;
  }, MEMBER.email);
  if (memberId) {
    await a.click('[data-testid=nav-members]');
    await wait(1200);
    await replaceInto(a, `[data-testid=member-phone-${memberId}-input]`, '01555500011');
    await jsClick(a, `[data-testid=member-phone-${memberId}-save]`);
    await wait(1200);
    notes.push(`admin saved a mobile from the member card: ${await bodyHas(a, 'تم حفظ رقم الموبايل')}`);
    await wait(2600);
    await shotFull(a, '44-admin-member-phone');
  } else {
    notes.push('admin member card: could not find the member id');
  }

  const direct = await p2.evaluate(async () => {
    const token = localStorage.getItem('pt_token');
    const r = await fetch('/api/content/1/file', { headers: { Authorization: 'Bearer ' + token } });
    return { status: r.status };
  });
  notes.push(`approved member direct file fetch: ${direct.status}`);
} catch (e) {
  console.error('E2E FAILED:', e.message);
  errors.push(`fatal: ${e.message}`);
} finally {
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ member: MEMBER.email, shots, notes, errors }, null, 2));
  console.log('\n--- notes ---');
  notes.forEach((n) => console.log(' •', n));
  if (errors.length) { console.log('--- errors ---'); errors.forEach((n) => console.log(' !', n)); }
  await browser.close();
}
