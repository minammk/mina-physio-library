'use strict';
/* One canonical form for mobile numbers, so the same number can't be claimed by two
   accounts and can be used to sign in. Egyptian numbers are the common case:
   +20 100 123 4567, 0020 100 123 4567, 0100-123-4567 and ٠١٠٠١٢٣٤٥٦٧ all become
   01001234567. Anything else keeps its digits (8 to 15 of them). */

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toLatinDigits(value) {
  return String(value == null ? '' : value).replace(/[٠-٩۰-۹]/g, (d) => {
    const i = AR_DIGITS.indexOf(d);
    return String(i >= 0 ? i : FA_DIGITS.indexOf(d));
  });
}

function normalizePhone(value) {
  let digits = toLatinDigits(value).replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('20') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits;
}

function isValidPhone(value) {
  return /^\d{8,15}$/.test(normalizePhone(value));
}

/* true when the identifier the member typed looks like a number rather than an email */
function looksLikePhone(value) {
  const s = String(value == null ? '' : value).trim();
  return !!s && !s.includes('@') && /\d/.test(s) && normalizePhone(s).length >= 8;
}

module.exports = { normalizePhone, isValidPhone, looksLikePhone, toLatinDigits };
