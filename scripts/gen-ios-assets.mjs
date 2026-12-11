/* Generates the iOS home-screen icon and the standalone launch images (dark), so the
   iPhone install looks like the app and not a white flash. Run: node scripts/gen-ios-assets.mjs */
import sharp from 'sharp';
import path from 'node:path';

const WEB = path.join(process.cwd(), 'web');
const BG = '#080f0f';
const MINT = '#2ee6c5';

/* book glyph, same shape the app uses in its header */
const glyph = (size, scale) => {
  const s = size * scale;
  const x = (size - s) / 2;
  const y = (size - s) / 2;
  return `<g transform="translate(${x} ${y}) scale(${s / 100})" fill="none" stroke="${MINT}" stroke-width="5"
    stroke-linecap="round" stroke-linejoin="round">
    <rect x="14" y="8" width="72" height="84" rx="10"/>
    <path d="M50 22v56"/>
  </g>`;
};

const iconSvg = (size) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#0d2321"/><stop offset="1" stop-color="${BG}"/>
  </linearGradient></defs>
  <rect width="${size}" height="${size}" fill="url(#g)"/>
  ${glyph(size, 0.56)}
</svg>`);

const splashSvg = (w, h) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect width="${w}" height="${h}" fill="${BG}"/>
  <g transform="translate(${w / 2 - 55} ${h / 2 - 230})">${glyph(110, 1)}</g>
  <text x="${w / 2}" y="${h / 2 + 30}" font-family="Noto Sans Arabic" font-size="${Math.round(w * 0.062)}"
    font-weight="700" fill="#e9f4f2" text-anchor="middle" direction="rtl">مكتبة العلاج الطبيعي</text>
  <text x="${w / 2}" y="${h / 2 + 30 + Math.round(w * 0.055)}" font-family="Noto Sans Arabic"
    font-size="${Math.round(w * 0.038)}" fill="#7d918e" text-anchor="middle" direction="rtl">تمارين وملفات ومراجع للأعضاء</text>
</svg>`);

/* pixel sizes, named the same way index.html refers to them */
const SPLASHES = [
  [1290, 2796], [1179, 2556], [1170, 2532],
  [1284, 2778], [1125, 2436], [828, 1792], [750, 1334],
];

await sharp(iconSvg(180)).png().toFile(path.join(WEB, 'apple-touch-icon-180.png'));
await sharp(iconSvg(512)).png().toFile(path.join(WEB, 'apple-touch-icon-512.png'));
for (const [w, h] of SPLASHES) {
  await sharp(splashSvg(w, h)).png().toFile(path.join(WEB, `splash-${w}x${h}.png`));
}
console.log(`[ios] apple-touch-icon + ${SPLASHES.length} launch images written`);
