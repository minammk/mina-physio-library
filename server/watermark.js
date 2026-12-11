'use strict';
/* Per-member watermark, applied to the copy served to that member (never to the stored file).
   Images: a translucent band with name / phone / date, plus a faint diagonal mark.
   PDFs: the same band drawn on every page, plus a rotated mark in the middle.
   Text is rendered by librsvg (via sharp) so Arabic is shaped correctly. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');
const { DATA_DIR, now } = require('./db');

const CACHE_DIR = path.join(DATA_DIR, 'watermarked');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function stampDate(d = new Date()) {
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
function esc(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function bandSvg(width, height, text) {
  const fs2 = Math.max(16, Math.round(height * 0.42));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="0" y="0" width="${width}" height="${height}" fill="rgba(10,40,38,0.62)"/>
    <text x="${Math.round(width / 2)}" y="${Math.round(height / 2 + fs2 * 0.36)}" font-family="Noto Sans Arabic"
      font-size="${fs2}" font-weight="600" fill="#ffffff" text-anchor="middle" direction="rtl">${esc(text)}</text>
  </svg>`);
}

function diagonalSvg(width, height, text) {
  const fs2 = Math.max(14, Math.round(width * 0.032));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <text x="${width / 2}" y="${height / 2}" font-family="Noto Sans Arabic" font-size="${fs2}" font-weight="700"
      fill="rgba(10,40,38,0.13)" text-anchor="middle" direction="rtl"
      transform="rotate(-30 ${width / 2} ${height / 2})">${esc(text)}</text>
  </svg>`);
}

function stampText(user) {
  const parts = [user.name, user.phone || user.email, stampDate()];
  return parts.filter(Boolean).join(' · ');
}
function shortText(user) {
  return [user.name, stampDate()].filter(Boolean).join(' · ');
}

function cacheKey(contentId, userId, mtimeMs, size) {
  return crypto.createHash('sha1')
    .update(`${contentId}|${userId}|${mtimeMs}|${size}|${stampDate()}|v1`)
    .digest('hex').slice(0, 32);
}

async function stampImage(src, dest, user) {
  const meta = await sharp(src).metadata();
  const width = meta.width || 1200;
  const bandH = Math.max(56, Math.round((meta.height || width) * 0.075));
  const band = await sharp(bandSvg(width, bandH, stampText(user))).png().toBuffer();
  const diagSize = Math.min(width, meta.height || width);
  const diag = await sharp(diagonalSvg(diagSize, diagSize, shortText(user))).png().toBuffer();
  await sharp(src)
    .composite([{ input: diag, top: 0, left: 0 }, { input: band, top: Math.max(0, (meta.height || width) - bandH), left: 0 }])
    .toFile(dest);
}

async function stampPdf(src, dest, user) {
  const pdf = await PDFDocument.load(fs.readFileSync(src), { ignoreEncryption: true, updateMetadata: false });
  const pages = pdf.getPages();
  const first = pages[0].getSize();
  const width = Math.round(first.width);
  const bandH = Math.max(28, Math.round(width * 0.035));
  const band = await sharp(bandSvg(width, bandH, stampText(user))).png().toBuffer();
  const diagW = Math.round(first.width);
  const diagH = Math.round(first.height);
  const diag = await sharp(diagonalSvg(diagW, diagH, shortText(user))).png().toBuffer();
  const bandImg = await pdf.embedPng(band);
  const diagImg = await pdf.embedPng(diag);
  for (const page of pages) {
    const { width: pw, height: ph } = page.getSize();
    page.drawImage(bandImg, { x: 0, y: 0, width: pw, height: bandH });
    page.drawImage(diagImg, { x: 0, y: 0, width: pw, height: ph, opacity: 0.9 });
  }
  fs.writeFileSync(dest, await pdf.save());
}

/* Returns the path to serve for this member. Falls back to the original file if stamping fails. */
async function watermarkedPath({ content, user, absPath }) {
  try {
    const stat = fs.statSync(absPath);
    const key = cacheKey(content.id, user.id, stat.mtimeMs, stat.size);
    const ext = content.kind === 'pdf' ? 'pdf' : (path.extname(absPath) || '.png').replace(/[^.a-z0-9]/gi, '');
    const dest = path.join(CACHE_DIR, `${key}${ext}`);
    if (fs.existsSync(dest)) return dest;
    if (content.kind === 'pdf') await stampPdf(absPath, dest, user);
    else await stampImage(absPath, dest, user);
    return dest;
  } catch (e) {
    console.error('[watermark] failed, serving the original file', e && e.message);
    return absPath;
  }
}

function cleanup(days = 7) {
  try {
    const cutoff = Date.now() - days * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(CACHE_DIR)) {
      const p = path.join(CACHE_DIR, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch { /* ignore */ }
}

module.exports = { watermarkedPath, cleanup, stampText, stampDate };
