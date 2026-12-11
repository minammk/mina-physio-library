/* Renders the watermark band for a member with a mobile and for one without,
   so both cases can be inspected as images. */
const path = require('path');
const { watermarkedPath } = require('../server/watermark');

const src = path.resolve(__dirname, '..', 'seed-assets', 'exam-page-1.png');
const out = path.resolve(__dirname, '..', 'screenshots');
const cases = [
  { id: 9001, name: 'سارة عبد الرحمن', email: 'sara@demo.local', phone: '01001234567', file: '79-watermark-with-phone.png' },
  { id: 9002, name: 'منة الله حسن', email: 'mona@demo.local', phone: null, file: '80-watermark-no-phone.png' },
];
(async () => {
  for (const c of cases) {
    const p = await watermarkedPath({ content: { id: c.id, kind: 'image' }, user: c, absPath: src });
    require('fs').copyFileSync(p, path.join(out, c.file));
    console.log(c.file, '<-', path.basename(p));
  }
})();
