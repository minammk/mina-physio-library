'use strict';
/* Per-member watermark, applied to the copy served to that member (never to the stored file).
   Images: a translucent band with the member's identity, plus a faint diagonal mark.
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

/* Render one line on a canvas big enough for any shaping, then trim it to its ink box.
   Working from the measured ink means the band can be sized around the real glyphs, so a
   deep Arabic descender (ج، ي) is never cut by the band or the page edge. */
async function renderLine(text, size, color) {
  const pad = Math.ceil(size * 3);
  const canvasW = Math.ceil(String(text).length * size * 2) + pad * 2;
  const canvasH = Math.ceil(size * 5);
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    <text x="${Math.round(canvasW / 2)}" y="${Math.round(canvasH * 0.6)}" font-family="Noto Sans Arabic"
      font-size="${size}" font-weight="600" fill="${color}" text-anchor="middle" direction="rtl">${esc(text)}</text>
  </svg>`);
  const raw = await sharp(svg).png().toBuffer();
  try {
    return await sharp(raw).trim({ threshold: 10 }).png().toBuffer();
  } catch (e) {
    return raw;
  }
}

async function inkSize(text, size, color) {
  const png = await renderLine(text, size, color);
  const meta = await sharp(png).metadata();
  return { png, width: meta.width || 0, height: meta.height || 0 };
}

/* Shrink a line until its measured width fits maxWidth, keeping padding at both ends. */
async function fitFontSize(line, maxWidth, maxFont, minFont = 11) {
  let size = maxFont;
  for (let i = 0; i < 6 && size > minFont; i += 1) {
    const { width } = await inkSize(line, size, '#000000');
    if (!width || width <= maxWidth) break;
    size = Math.max(minFont, Math.floor(size * (maxWidth / width) * 0.97));
  }
  return size;
}

/* Build the identity band. The strip is sized from the measured lines plus padding, and
   each line is centred inside it, so the text stays fully inside the band and the band
   stays fully inside the page. Returns the PNG and the height it actually used. */
async function buildBand(width, maxHeight, lines) {
  const rows = (Array.isArray(lines) ? lines : [lines]).filter((l) => String(l || '').trim());
  if (!rows.length) return { png: null, height: 0 };
  const maxFs = Math.max(12, Math.floor(maxHeight * 0.55));
  const rendered = [];
  for (const row of rows) {
    const size = await fitFontSize(row, Math.round(width * 0.9), maxFs);
    const ink = await inkSize(row, size, '#ffffff');
    rendered.push(ink);
  }
  const gap = Math.max(4, Math.round(maxFs * 0.18));
  const inner = rendered.reduce((sum, r) => sum + r.height, 0) + gap * (rendered.length - 1);
  const padY = Math.max(8, Math.round(maxFs * 0.3));
  const height = Math.max(Math.round(maxHeight * 0.75), inner + padY * 2);
  let top = Math.round((height - inner) / 2);
  const layers = [];
  for (const r of rendered) {
    layers.push({ input: r.png, top, left: Math.max(0, Math.round((width - r.width) / 2)) });
    top += r.height + gap;
  }
  const png = await sharp({
    create: { width, height, channels: 4, background: { r: 10, g: 40, b: 38, alpha: 0.93 } },
  }).composite(layers).png().toBuffer();
  return { png, height };
}

function diagonalSvg(width, height, text) {
  const fs2 = Math.max(14, Math.round(width * 0.032));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <text x="${width / 2}" y="${height / 2}" font-family="Noto Sans Arabic" font-size="${fs2}" font-weight="700"
      fill="rgba(10,40,38,0.13)" text-anchor="middle" direction="rtl"
      transform="rotate(-30 ${width / 2} ${height / 2})">${esc(text)}</text>
  </svg>`);
}

/* Identity carried on every stamped page: the member's name plus their mobile number.
   The mobile is optional at registration, so a member without one falls back to
   name + email. No date. */
function stampLines(user) {
  const phone = String(user.phone || '').trim();
  const email = String(user.email || '').trim();
  return [[user.name, phone || email].filter(Boolean).join(' · ')].filter((l) => l.trim());
}
function stampText(user) {
  return stampLines(user).join(' · ');
}
function shortText(user) {
  return String(user.name || '');
}

function cacheKey(contentId, userId, mtimeMs, size) {
  return crypto.createHash('sha1')
    .update(`${contentId}|${userId}|${mtimeMs}|${size}|v4`)
    .digest('hex').slice(0, 32);
}

async function stampImage(src, dest, user) {
  const meta = await sharp(src).metadata();
  const width = meta.width || 1200;
  const maxBandH = Math.max(72, Math.round((meta.height || width) * 0.105));
  const band = await buildBand(width, maxBandH, stampLines(user));
  const bandH = band.height || maxBandH;
  const diagSize = Math.min(width, meta.height || width);
  const diag = await sharp(diagonalSvg(diagSize, diagSize, shortText(user))).png().toBuffer();
  const layers = [{ input: diag, top: 0, left: 0 }];
  if (band.png) layers.push({ input: band.png, top: Math.max(0, (meta.height || width) - bandH), left: 0 });
  await sharp(src).composite(layers).toFile(dest);
}

async function stampPdf(src, dest, user) {
  const pdf = await PDFDocument.load(fs.readFileSync(src), { ignoreEncryption: true, updateMetadata: false });
  const pages = pdf.getPages();
  const first = pages[0].getSize();
  const width = Math.round(first.width);
  const maxBandH = Math.max(40, Math.round(width * 0.05));
  const band = await buildBand(width, maxBandH, stampLines(user));
  const bandH = band.height || maxBandH;
  const diagW = Math.round(first.width);
  const diagH = Math.round(first.height);
  const diag = await sharp(diagonalSvg(diagW, diagH, shortText(user))).png().toBuffer();
  const bandImg = band.png ? await pdf.embedPng(band.png) : null;
  const diagImg = await pdf.embedPng(diag);
  for (const page of pages) {
    const { width: pw, height: ph } = page.getSize();
    if (bandImg) page.drawImage(bandImg, { x: 0, y: 0, width: pw, height: bandH });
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

module.exports = { watermarkedPath, cleanup, stampText, stampLines, stampDate };
