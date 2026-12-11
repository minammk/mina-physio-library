/* Renders the landing screen in the three design directions, plus the library in the recommended one. */
import puppeteer from 'puppeteer-core';
import path from 'node:path';
const BASE = process.env.BASE || 'http://localhost:3000';
const OUT = path.join(process.cwd(), 'screenshots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--disable-features=NetworkServiceSandbox'] });

for (const theme of ['editorial', 'soft', 'dark']) {
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage();
  await p.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.goto(`${BASE}/?theme=${theme}`, { waitUntil: 'networkidle2' });
  await p.waitForSelector('[data-testid=tab-register]');
  await wait(700);
  await p.screenshot({ path: path.join(OUT, `60-direction-${theme}.png`) });
  console.log('  shot', `60-direction-${theme}`);
  if (theme === 'soft') {
    // log in as the seeded member to show the system on the library screen
    await p.type('[data-testid=reg-email]', 'sara@demo.local');
    await p.type('[data-testid=reg-password]', 'Sara@12345');
    await p.$eval('[data-testid=auth-submit]', (el) => el.click());
    await p.waitForSelector('[data-testid=nav-library]', { timeout: 15000 });
    await wait(1600);
    await p.screenshot({ path: path.join(OUT, '61-direction-soft-library.png') });
    console.log('  shot 61-direction-soft-library');
    await p.click('[data-testid=tab-exams]');
    await wait(1400);
    await p.screenshot({ path: path.join(OUT, '62-direction-soft-exams.png') });
    console.log('  shot 62-direction-soft-exams');
  }
  await ctx.close();
}
await b.close();
