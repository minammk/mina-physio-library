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
// bundled Arabic font files
const fontsSrc = path.join(root, 'fonts');
if (fs.existsSync(fontsSrc)) {
  const fontsDist = path.join(dist, 'fonts');
  fs.mkdirSync(fontsDist, { recursive: true });
  for (const f of fs.readdirSync(fontsSrc)) fs.copyFileSync(path.join(fontsSrc, f), path.join(fontsDist, f));
} else console.warn('[copy] missing web/fonts');

// pdf.js worker (renders PDFs inside the app)
for (const [from, to] of [['pdf.min.mjs', 'pdf.min.mjs'], ['pdf.worker.min.mjs', 'pdf.worker.min.mjs']]) {
  const src = path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', from);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dist, to));
  else console.warn('[copy] missing', from, '- run npm install');
}

console.log('[build] static files copied to web/dist');
