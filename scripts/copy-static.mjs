import fs from 'node:fs';
import path from 'node:path';
const root = path.join(process.cwd(), 'web');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const files = ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js',
  'icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png',
  'apple-touch-icon-180.png', 'apple-touch-icon-512.png',
  ...fs.readdirSync(root).filter((f) => f.startsWith('splash-') && f.endsWith('.png'))];
for (const f of files) {
  const src = path.join(root, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dist, f));
  else console.warn('[copy] missing', f);
}
console.log('[build] static files copied to web/dist');
