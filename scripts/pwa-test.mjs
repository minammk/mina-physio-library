/* Installability checks for the PWA: manifest, icons, service worker, the install prompt
   flow on Android, and the Safari steps on iPhone. Run against a live server:
     BASE=http://localhost:3000 node scripts/pwa-test.mjs
   Exits non-zero if any check fails. */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = path.join(process.cwd(), 'screenshots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let pass = 0;
const failures = [];
const notes = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok   ${name}`); }
  else { failures.push(name); console.log(`  FAIL ${name}${detail ? `  (${detail})` : ''}`); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* PNG dimensions straight from the IHDR chunk, so a mis-sized icon cannot pass. */
function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

(async () => {
  console.log('\n1) the manifest is served and complete');
  const manRes = await fetch(`${BASE}/manifest.webmanifest`);
  check('manifest returns 200', manRes.status === 200, `got ${manRes.status}`);
  check('manifest content type is json', /manifest\+json|application\/json/.test(manRes.headers.get('content-type') || ''), manRes.headers.get('content-type'));
  const man = await manRes.json();
  check('name is set', !!man.name, man.name);
  check('short_name is set', !!man.short_name, man.short_name);
  check('display is standalone', man.display === 'standalone', man.display);
  check('start_url and scope are the app root', man.start_url === '/' && man.scope === '/', `${man.start_url} / ${man.scope}`);
  check('theme_color is the dark app colour', man.theme_color === '#080f0f', man.theme_color);
  check('background_color is the dark app colour', man.background_color === '#080f0f', man.background_color);
  check('lang and dir are Arabic RTL', man.lang === 'ar' && man.dir === 'rtl', `${man.lang}/${man.dir}`);

  console.log('\n2) the icon set really is 192/512 plus maskable');
  const icons = man.icons || [];
  for (const [sizes, purpose] of [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]) {
    const icon = icons.find((i) => i.sizes === sizes && (i.purpose || 'any') === purpose);
    check(`declares a ${sizes} ${purpose} icon`, !!icon, JSON.stringify(icons.map((i) => `${i.sizes}:${i.purpose}`)));
    if (icon) {
      const res = await fetch(`${BASE}${icon.src}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const dim = pngSize(buf);
      check(`${icon.src} is a real ${sizes} PNG`, res.status === 200 && dim && dim.width === Number(sizes.split('x')[0]) && dim.height === Number(sizes.split('x')[1]),
        `status=${res.status} dim=${dim && `${dim.width}x${dim.height}`}`);
    }
  }

  console.log('\n3) the iPhone half: icon, standalone flags, launch images');
  const html = await (await fetch(`${BASE}/`)).text();
  check('apple-touch-icon 180 is linked', /rel="apple-touch-icon"[^>]*180x180/.test(html) && html.includes('apple-touch-icon-180.png'));
  check('apple-mobile-web-app-capable is yes', /name="apple-mobile-web-app-capable" content="yes"/.test(html));
  check('status bar is black-translucent', /name="apple-mobile-web-app-status-bar-style" content="black-translucent"/.test(html));
  check('home screen title is set', /name="apple-mobile-web-app-title"/.test(html));
  const startup = [...html.matchAll(/rel="apple-touch-startup-image" href="([^"]+)"/g)].map((m) => m[1]);
  check('launch images cover the common iPhone sizes', startup.length >= 5, `${startup.length} declared`);
  for (const src of startup.slice(0, 3)) {
    const res = await fetch(`${BASE}${src}`);
    const dim = pngSize(Buffer.from(await res.arrayBuffer()));
    check(`${src} loads as a PNG`, res.status === 200 && !!dim, `status=${res.status} dim=${dim && `${dim.width}x${dim.height}`}`);
  }
  const touch = await fetch(`${BASE}/apple-touch-icon-180.png`);
  const touchDim = pngSize(Buffer.from(await touch.arrayBuffer()));
  check('apple-touch-icon-180.png is 180x180', touch.status === 200 && touchDim && touchDim.width === 180, `${touchDim && touchDim.width}`);

  console.log('\n4) the service worker installs and controls the page');
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--disable-features=NetworkServiceSandbox'],
  });
  const errors = [];
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setUserAgent(ANDROID_UA);
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(BASE, { waitUntil: 'networkidle2' });
    await page.waitForSelector('[data-testid=tab-login]');
    await page.type('[data-testid=auth-identifier]', 'sara@demo.local');
    await page.type('[data-testid=reg-password]', 'Sara@12345');
    await page.$eval('[data-testid=auth-submit]', (el) => el.click());
    await page.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await wait(800);
    const sw = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const keys = await caches.keys();
      const shell = await caches.open('pt-shell-v4');
      const cached = await shell.keys();
      return {
        scope: reg && reg.scope,
        active: !!(reg && reg.active),
        controller: !!navigator.serviceWorker.controller,
        caches: keys,
        shellCount: cached.length,
      };
    });
    check('a service worker is active', sw.active, JSON.stringify(sw));
    check('the app shell cache exists', sw.caches.includes('pt-shell-v4'), sw.caches.join(','));
    check('the shell holds the app files', sw.shellCount >= 5, `${sw.shellCount} entries`);

    console.log('\n5) the install button appears and drives the browser prompt');
    await page.evaluate(() => {
      window.__prompted = 0;
      const e = new Event('beforeinstallprompt');
      e.prompt = () => { window.__prompted += 1; };
      e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'android' });
      window.dispatchEvent(e);
    });
    await wait(500);
    const hasBtn = await page.$('[data-testid=install-btn]');
    check('the install card shows the button', !!hasBtn);
    await page.screenshot({ path: path.join(OUT, '89-install-banner.png') });
    if (hasBtn) {
      await page.$eval('[data-testid=install-btn]', (el) => el.click());
      await wait(600);
      const prompted = await page.evaluate(() => window.__prompted);
      check('tapping it calls the browser prompt', prompted === 1, `prompted=${prompted}`);
      const stillThere = await page.$('[data-testid=install-card]');
      check('the card disappears once accepted', !stillThere);
    }

    console.log('\n6) the banner can be dismissed and stays dismissed');
    const ctx2 = await browser.createBrowserContext();
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => errors.push(e.message));
    await p2.setUserAgent(ANDROID_UA);
    await p2.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await p2.goto(BASE, { waitUntil: 'networkidle2' });
    await p2.waitForSelector('[data-testid=tab-login]');
    await p2.type('[data-testid=auth-identifier]', 'sara@demo.local');
    await p2.type('[data-testid=reg-password]', 'Sara@12345');
    await p2.$eval('[data-testid=auth-submit]', (el) => el.click());
    await p2.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
    await p2.evaluate(() => {
      const e = new Event('beforeinstallprompt');
      e.prompt = () => {}; e.userChoice = Promise.resolve({ outcome: 'dismissed' });
      window.dispatchEvent(e);
    });
    await wait(400);
    const dismiss = await p2.$('[data-testid=install-dismiss]');
    check('the banner has a close control', !!dismiss);
    if (dismiss) {
      await p2.$eval('[data-testid=install-dismiss]', (el) => el.click());
      await wait(400);
      await p2.reload({ waitUntil: 'networkidle2' });
      await wait(1200);
      check('it stays closed after a reload', !(await p2.$('[data-testid=install-card]')));
      await p2.click('[data-testid=nav-account]');
      await wait(800);
      check('the account screen still offers the install', !!(await p2.$('[data-testid=install-inline]')) || !!(await p2.$('[data-testid=install-manual]')));
    }

    console.log('\n7) iPhone gets the Safari steps, not a dead button');
    const ctx3 = await browser.createBrowserContext();
    const ios = await ctx3.newPage();
    ios.on('pageerror', (e) => errors.push(e.message));
    await ios.setUserAgent(IOS_UA);
    await ios.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    await ios.goto(BASE, { waitUntil: 'networkidle2' });
    await ios.waitForSelector('[data-testid=tab-login]');
    await ios.type('[data-testid=auth-identifier]', 'sara@demo.local');
    await ios.type('[data-testid=reg-password]', 'Sara@12345');
    await ios.$eval('[data-testid=auth-submit]', (el) => el.click());
    await ios.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
    await wait(900);
    const iosBtn = await ios.$('[data-testid=install-btn]');
    check('iPhone shows an install entry point without beforeinstallprompt', !!iosBtn);
    if (iosBtn) {
      await ios.$eval('[data-testid=install-btn]', (el) => el.click());
      await wait(500);
      const hint = await ios.$('[data-testid=install-ios-hint]');
      check('the Safari steps open', !!hint);
      const text = hint ? await ios.$eval('[data-testid=install-ios-hint]', (el) => el.innerText) : '';
      check('the steps name Share and Add to Home Screen', /المشاركة/.test(text) && /إضافة إلى الشاشة الرئيسية/.test(text), text.replace(/\n/g, ' | ').slice(0, 90));
      await ios.screenshot({ path: path.join(OUT, '90-ios-install-hint.png') });
    }

    console.log('\n8) the shell opens with the network off');
    await page.setOfflineMode(true);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await wait(1500);
    const offlineText = await page.evaluate(() => document.body.innerText);
    check('the app still renders offline', offlineText.length > 20, `${offlineText.length} chars`);
    notes.push(`offline shell rendered ${offlineText.length} chars of text`);
    await page.setOfflineMode(false);
  } finally {
    await browser.close();
  }

  check('no page errors during the run', errors.length === 0, errors.slice(0, 3).join(' | '));
  console.log(`\n${failures.length ? 'FAILED' : 'PASS'} ${pass}/${pass + failures.length} checks`);
  notes.forEach((n) => console.log(` • ${n}`));
  if (failures.length) { failures.forEach((f) => console.log(` - ${f}`)); process.exit(1); }
})().catch((e) => { console.error('pwa test crashed:', e); process.exit(1); });
