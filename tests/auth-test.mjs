/* Sign-in with either an email or a mobile number.
   Run against a live server:  BASE=http://localhost:3000 node tests/auth-test.mjs
   Exits non-zero if any check fails. Safe to re-run on the same database. */
const BASE = process.env.BASE || 'http://localhost:3000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@mina-physio.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@12345';

let pass = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok   ${name}`); }
  else { failures.push(name); console.log(`  FAIL ${name}${detail ? `  (${detail})` : ''}`); }
}

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* some replies carry no body */ }
  return { status: res.status, body: json };
}

const device = (n) => ({ device: { label: `test-device-${n}`, fingerprint: `test-fp-${n}` } });
const arabicDigits = (s) => String(s).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

(async () => {
  const stamp = Date.now();
  const emailA = `auth-a-${stamp}@demo.local`;
  const emailB = `auth-b-${stamp}@demo.local`;
  const phoneA = `010${String(stamp).slice(-8)}`;
  const phoneB = `011${String(stamp).slice(-8)}`;
  const password = 'Auth@12345';

  console.log('\n1) register with a mobile given in +20 form');
  let r = await call('/api/auth/register', {
    method: 'POST',
    body: { name: 'عضو موبايل', email: emailA, password, phone: `+20${phoneA.slice(1)}`, ...device(1) },
  });
  check('register returns 201', r.status === 201, `got ${r.status}`);
  check('mobile stored in one canonical form', r.body && r.body.user && r.body.user.phone === phoneA, r.body && r.body.user && r.body.user.phone);

  console.log('\n2) sign in with the email');
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: emailA, password, ...device(1) } });
  check('login by email returns 200', r.status === 200, `got ${r.status}`);
  const emailToken = r.body && r.body.token;

  console.log('\n3) sign in with the mobile, written the ways members write it');
  for (const [label, value] of [
    ['local digits', phoneA],
    ['with spaces and dashes', `${phoneA.slice(0, 4)} ${phoneA.slice(4, 7)}-${phoneA.slice(7)}`],
    ['international +20', `+20${phoneA.slice(1)}`],
    ['with 00 prefix', `00${phoneA}`],
    ['Arabic-Indic digits', arabicDigits(phoneA)],
  ]) {
    const out = await call('/api/auth/login', { method: 'POST', body: { identifier: value, password, ...device(2) } });
    check(`login with mobile (${label}) returns 200`, out.status === 200, `got ${out.status}`);
  }

  console.log('\n4) wrong password is still refused, by email and by mobile');
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: emailA, password: 'wrong-pass', ...device(3) } });
  check('wrong password by email returns 401', r.status === 401, `got ${r.status}`);
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneA, password: 'wrong-pass', ...device(3) } });
  check('wrong password by mobile returns 401', r.status === 401, `got ${r.status}`);

  console.log('\n5) a mobile that already belongs to someone cannot be taken');
  r = await call('/api/auth/register', { method: 'POST', body: { name: 'حساب تاني', email: emailB, password, phone: phoneA, ...device(4) } });
  check('registering a taken mobile returns 409 phone_taken', r.status === 409 && r.body && r.body.error === 'phone_taken', `got ${r.status} ${r.body && r.body.error}`);
  check('the message tells the member what to do', !!(r.body && r.body.message && r.body.message.length > 10));

  console.log('\n6) a malformed mobile is refused at registration');
  r = await call('/api/auth/register', { method: 'POST', body: { name: 'رقم غلط', email: `auth-bad-${stamp}@demo.local`, password, phone: '123', ...device(5) } });
  check('registering a bad mobile returns 400 invalid_phone', r.status === 400 && r.body && r.body.error === 'invalid_phone', `got ${r.status} ${r.body && r.body.error}`);

  console.log('\n7) a member without a mobile signs in by email only');
  r = await call('/api/auth/register', { method: 'POST', body: { name: 'عضو بلا رقم', email: emailB, password, ...device(6) } });
  check('register without a mobile returns 201', r.status === 201, `got ${r.status}`);
  check('no mobile stored', r.body && r.body.user && !r.body.user.phone, r.body && r.body.user && r.body.user.phone);
  const tokenB = r.body && r.body.token;
  const idB = r.body && r.body.user && r.body.user.id;
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: emailB, password, ...device(6) } });
  check('login by email returns 200', r.status === 200, `got ${r.status}`);
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneB, password, ...device(6) } });
  check('login with an unused mobile returns 401', r.status === 401, `got ${r.status}`);

  console.log('\n8) the one-device rule still holds when the second sign-in uses the mobile');
  const first = await call('/api/auth/login', { method: 'POST', body: { identifier: emailA, password, ...device(7) } });
  const firstToken = first.body && first.body.token;
  const second = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneA, password, ...device(8) } });
  check('signing in by mobile succeeds', second.status === 200, `got ${second.status}`);
  check('the older session was kicked', !!(second.body && second.body.kicked_sessions >= 1), second.body && String(second.body.kicked_sessions));
  r = await call('/api/auth/me', { token: firstToken });
  check('the older token is refused now', r.status === 401, `got ${r.status}`);
  r = await call('/api/auth/me', { token: emailToken });
  check('the token from before the kicks is refused too', r.status === 401, `got ${r.status}`);

  console.log('\n9) a member adds a mobile later from the account screen');
  // signing in again above replaced B's earlier session, so take a fresh token the way the app would
  const relogin = await call('/api/auth/login', { method: 'POST', body: { identifier: emailB, password, ...device(14) } });
  check('member without a mobile can sign in again by email', relogin.status === 200, `got ${relogin.status}`);
  const tokenB2 = relogin.body && relogin.body.token;
  r = await call('/api/auth/me/phone', { method: 'PUT', token: tokenB2, body: { phone: phoneB } });
  check('saving a mobile returns 200', r.status === 200, `got ${r.status}`);
  check('the saved mobile comes back canonical', r.body && r.body.user && r.body.user.phone === phoneB, r.body && r.body.user && r.body.user.phone);
  console.log('\n10) that member cannot take a number that belongs to someone else');
  r = await call('/api/auth/me/phone', { method: 'PUT', token: tokenB2, body: { phone: phoneA } });
  check('saving a taken mobile returns 409 phone_taken', r.status === 409 && r.body && r.body.error === 'phone_taken', `got ${r.status} ${r.body && r.body.error}`);
  r = await call('/api/auth/me/phone', { method: 'PUT', token: tokenB2, body: { phone: '12' } });
  check('saving a bad mobile returns 400 invalid_phone', r.status === 400, `got ${r.status}`);

  // signing in with the mobile works, and replaces the session like any other sign-in
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneB, password, ...device(9) } });
  check('sign in with the mobile added later returns 200', r.status === 200, `got ${r.status}`);
  const tokenB3 = r.body && r.body.token;

  console.log('\n11) clearing the mobile turns phone sign-in off again');
  r = await call('/api/auth/me/phone', { method: 'PUT', token: tokenB3, body: { phone: '' } });
  check('clearing returns 200', r.status === 200, `got ${r.status}`);
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneB, password, ...device(10) } });
  check('the cleared mobile no longer signs in', r.status === 401, `got ${r.status}`);

  console.log('\n12) the admin can fill in a mobile for a member');
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: ADMIN_EMAIL, password: ADMIN_PASSWORD, ...device(11) } });
  check('admin signs in by email', r.status === 200, `got ${r.status}`);
  const adminToken = r.body && r.body.token;
  r = await call(`/api/admin/members/${idB}/phone`, { method: 'POST', token: adminToken, body: { phone: phoneB } });
  check('admin saves a mobile for the member', r.status === 200, `got ${r.status}`);
  r = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneB, password, ...device(12) } });
  check('the member signs in with the mobile the admin saved', r.status === 200, `got ${r.status}`);
  r = await call(`/api/admin/members/${idB}/phone`, { method: 'POST', token: adminToken, body: { phone: phoneA } });
  check('admin cannot give the member a number that belongs to someone else', r.status === 409, `got ${r.status}`);
  r = await call(`/api/admin/members/${idB}/phone`, { method: 'POST', token: adminToken, body: { phone: 'abc' } });
  check('admin cannot save a bad number', r.status === 400, `got ${r.status}`);

  console.log('\n13) the member sees the mobile on their own account');
  const me = await call('/api/auth/login', { method: 'POST', body: { identifier: phoneB, password, ...device(13) } });
  const meToken = me.body && me.body.token;
  r = await call('/api/auth/me', { token: meToken });
  check('the account payload carries the mobile', r.status === 200 && r.body && r.body.user && r.body.user.phone === phoneB, r.body && r.body.user && r.body.user.phone);

  console.log(`\n${failures.length ? 'FAILED' : 'PASS'} ${pass}/${pass + failures.length} checks`);
  if (failures.length) { failures.forEach((f) => console.log(` - ${f}`)); process.exit(1); }
})().catch((e) => { console.error('auth test crashed:', e); process.exit(1); });
