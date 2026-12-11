/* Renders the key screens in the shipped dark direction for a visual check. */
import puppeteer from 'puppeteer-core';
import path from 'node:path';
const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = path.join(process.cwd(), 'screenshots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--disable-features=NetworkServiceSandbox'] });
const notes = [];

const memberCtx = await b.createBrowserContext();
const m = await memberCtx.newPage();
await m.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
await m.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
m.on('pageerror', (e) => notes.push('member error: ' + e.message));
await m.goto(BASE, { waitUntil: 'networkidle2' });
await m.waitForSelector('[data-testid=tab-register]');
await wait(600);
await m.screenshot({ path: path.join(OUT, '70-dark-landing.png') });
await m.type('[data-testid=auth-identifier]', 'sara@demo.local');
await m.type('[data-testid=reg-password]', 'Sara@12345');
await m.$eval('[data-testid=auth-submit]', (el) => el.click());
await m.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
await wait(1600);
await m.screenshot({ path: path.join(OUT, '71-dark-library.png') });

await m.click('[data-testid=tab-exams]');
await wait(1400);
await m.screenshot({ path: path.join(OUT, '72-dark-exams.png') });
const examCard = await m.$('[data-testid^=content-pages-]');
if (examCard) {
  await examCard.click();
  await m.waitForSelector('[data-testid=page-image]', { timeout: 15000 }).catch(() => {});
  await wait(1600);
  await m.screenshot({ path: path.join(OUT, '73-dark-exam-viewer.png') });
  await m.click('.page-nav.next');
  await wait(1600);
  await m.screenshot({ path: path.join(OUT, '73b-dark-exam-viewer-p2.png') });
  await m.click('[data-testid=media-modal] .icon-btn');
  await wait(400);
}
await m.click('[data-testid=nav-pay]');
await wait(1500);
await m.evaluate(() => {
  const el = [...document.querySelectorAll('.pay-method')].find((x) => x.innerText.includes('علم الأمراض'));
  if (el) el.click();
});
await wait(600);
await m.screenshot({ path: path.join(OUT, '74-dark-subscribe.png') });
await m.click('[data-testid=nav-account]');
await wait(800);
await m.screenshot({ path: path.join(OUT, '75-dark-account.png') });

const adminCtx = await b.createBrowserContext();
const a = await adminCtx.newPage();
await a.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
await a.setViewport({ width: 1180, height: 900, deviceScaleFactor: 2 });
a.on('pageerror', (e) => notes.push('admin error: ' + e.message));
await a.goto(BASE, { waitUntil: 'networkidle2' });
await a.waitForSelector('[data-testid=auth-identifier]');
await a.type('[data-testid=auth-identifier]', 'admin@mina-physio.local');
await a.type('[data-testid=reg-password]', 'Admin@12345');
await a.$eval('[data-testid=auth-submit]', (el) => el.click());
await a.waitForSelector('[data-testid=nav-payments]', { timeout: 15000 });
await wait(1400);
await a.screenshot({ path: path.join(OUT, '76-dark-admin-payments.png') });
await a.click('[data-testid=nav-content]');
await wait(1300);
await a.screenshot({ path: path.join(OUT, '77-dark-admin-content.png') });
await a.click('[data-testid=nav-members]');
await wait(1300);
await a.screenshot({ path: path.join(OUT, '78-dark-admin-members.png') });
console.log('notes:', notes.length ? notes.join(' | ') : 'no page errors');
await b.close();
