import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
/* pdf.js is loaded on demand (only when a member opens a PDF) so the app bundle stays small. */
const PDFJS_URL = '/pdf.min' + String.fromCharCode(46) + 'mjs';
const PDFJS_WORKER = '/pdf.worker.min.mjs';
async function loadPdfjs() {
  if (window.__pdfjs) return window.__pdfjs;
  const lib = await import(PDFJS_URL);
  lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  window.__pdfjs = lib;
  return lib;
}

/* ============================== api client ============================== */
const TOKEN_KEY = 'pt_token';
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
const saveToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

class ApiError extends Error {
  constructor(status, payload) { super((payload && payload.message) || 'حصل خطأ'); this.status = status; this.payload = payload || {}; }
}

async function api(path, opts = {}) {
  const { method = 'GET', body, form, token = getToken() } = opts;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(path, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/* ============================== device identity ============================== */
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Windows/i.test(ua) ? 'Windows' : /Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'جهاز';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : 'متصفح';
  const mobile = /Mobile|Android|iPhone/i.test(ua) ? ' · موبايل' : '';
  return `${br} على ${os}${mobile}`;
}

let cachedDevice = null;
async function deviceInfo() {
  if (cachedDevice) return cachedDevice;
  const parts = [navigator.userAgent, navigator.language, `${screen.width}x${screen.height}`,
    String(screen.colorDepth), Intl.DateTimeFormat().resolvedOptions().timeZone,
    String(navigator.hardwareConcurrency || ''), String(navigator.maxTouchPoints || '')];
  const raw = parts.join('|');
  let fp = '';
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    fp = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let h = 7; for (let i = 0; i < raw.length; i++) h = ((h * 31) + raw.charCodeAt(i)) >>> 0;
    fp = h.toString(16).padStart(16, '0').repeat(4);
  }
  cachedDevice = { fingerprint: fp.slice(0, 64), label: deviceLabel() };
  return cachedDevice;
}

/* ============================== helpers ============================== */
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const h = d.getHours(); const m = String(d.getMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'م' : 'ص';
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()} · ${hr}:${m} ${ampm}`;
}
const shortDevice = (label) => {
  const s = String(label || '');
  const after = s.split('على')[1];
  if (after) return after.split('·')[0].trim();
  return s.split('·')[0].trim();
};
const KIND_LABEL = { pdf: 'PDF', image: 'صورة', video: 'فيديو', audio: 'تسجيل صوتي', link: 'رابط', pages: 'صفحات مصوّرة' };
const PAY_STATUS = {
  unpaid: { label: 'لم يتم الدفع', cls: 'grey' },
  pending: { label: 'بانتظار المراجعة', cls: 'amber' },
  approved: { label: 'مشترك مفعّل', cls: 'green' },
  rejected: { label: 'الدفع مرفوض', cls: 'red' },
};
const REVOKE_REASON = {
  new_device: 'تم تسجيل الدخول من جهاز آخر',
  suspended: 'تم إيقاف الحساب',
  logout: 'تسجيل خروج',
  logout_all: 'خروج من كل الأجهزة',
  replaced: 'جلسة أحدث',
  unknown: 'غير معروف',
};
const bytes = (n) => (!n ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} ميجا` : `${Math.max(1, Math.round(n / 1024))} كيلو`);

/* ============================== icons ============================== */
const Svg = ({ children, size = 20, fill = 'none' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const I = {
  book: (p) => <Svg {...p}><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19v3H6.5" /></Svg>,
  card: (p) => <Svg {...p}><rect x="2.5" y="5" width="19" height="14" rx="3" /><path d="M2.5 10h19" /></Svg>,
  user: (p) => <Svg {...p}><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20c1.4-3.6 4.1-5.2 7.5-5.2s6.1 1.6 7.5 5.2" /></Svg>,
  users: (p) => <Svg {...p}><circle cx="9" cy="8" r="3.2" /><path d="M2.8 19.5c1.2-3.2 3.4-4.6 6.2-4.6s5 1.4 6.2 4.6" /><path d="M16 5.2a3.2 3.2 0 0 1 0 6.1M17.5 15.4c2 .5 3.4 1.8 4.2 4.1" /></Svg>,
  wallet: (p) => <Svg {...p}><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M3 10h18M16.5 14.5h1.5" /><path d="M6 6V5a2 2 0 0 1 2.6-1.9l8 2.2" /></Svg>,
  upload: (p) => <Svg {...p}><path d="M12 16V4" /><path d="M7.5 8.5 12 4l4.5 4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></Svg>,
  device: (p) => <Svg {...p}><rect x="7" y="2.5" width="10" height="19" rx="2.6" /><path d="M10.8 18.6h2.4" /></Svg>,
  gear: (p) => <Svg {...p}><circle cx="12" cy="12" r="3.1" /><path d="M12 3v2.2M12 18.8V21M4.2 7.6l1.9 1.1M17.9 15.3l1.9 1.1M4.2 16.4l1.9-1.1M17.9 8.7l1.9-1.1" /></Svg>,
  lock: (p) => <Svg {...p}><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /><path d="M12 14.5v2.5" /></Svg>,
  check: (p) => <Svg {...p}><path d="m5 12.5 4.5 4.5L19 7" /></Svg>,
  x: (p) => <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>,
  play: (p) => <Svg {...p}><path d="M8 5.5v13l10-6.5z" /></Svg>,
  pdf: (p) => <Svg {...p}><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /><path d="M9 13h6M9 17h4" /></Svg>,
  img: (p) => <Svg {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 4.5-4 4 3.5 3-2.5 4.5 4" /></Svg>,
  audio: (p) => <Svg {...p}><path d="M4 10v4M8 7v10M12 4.5v15M16 7v10M20 10v4" /></Svg>,
  link: (p) => <Svg {...p}><path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7L11.5 6.8" /><path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.3-1.3" /></Svg>,
  logout: (p) => <Svg {...p}><path d="M15 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2" /><path d="M10 12h11M18 8.5 21.5 12 18 15.5" /></Svg>,
  plus: (p) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>,
  copy: (p) => <Svg {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 6.5V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1.5" /></Svg>,
  layers: (p) => <Svg {...p}><path d="M12 3 3 7.5l9 4.5 9-4.5z" /><path d="m3 12 9 4.5L21 12" /><path d="m3 16.5 9 4.5 9-4.5" /></Svg>,
  trash: (p) => <Svg {...p}><path d="M4 7h16M9 7V5h6v2M6.5 7l.8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9L17.5 7" /></Svg>,
};
const KIND_ICON = { pdf: I.pdf, image: I.img, video: I.play, audio: I.audio, link: I.link, pages: I.img };

/* ============================== small UI ============================== */
const Badge = ({ tone = 'grey', children }) => <span className={`badge ${tone}`}>{children}</span>;
const Alert = ({ tone = 'info', children }) => <div className={`alert ${tone}`}>{children}</div>;
const Field = ({ label, hint, children }) => (
  <div className="field">
    <span className="label">{label}</span>
    {children}
    {hint ? <div className="hint">{hint}</div> : null}
  </div>
);

function Toast({ text }) { return text ? <div className="toast">{text}</div> : null; }

/* ============================== auth screen ============================== */
function AuthScreen({ onDone }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const device = await deviceInfo();
      const path = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body = mode === 'login'
        ? { identifier: form.email, password: form.password, device }
        : { name: form.name, email: form.email, password: form.password, phone: form.phone, device };
      const data = await api(path, { method: 'POST', body });
      saveToken(data.token);
      onDone(data);
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-hero">
        <div className="auth-logo"><I.book size={36} fill="none" /></div>
        <h1 className="auth-title">مكتبة العلاج الطبيعي</h1>
        <p className="auth-sub">تمارين وملفات ومراجع للأعضاء</p>
      </div>
      <div className="card">
        <div className="tabs">
          <button type="button" data-testid="tab-login" className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setErr(''); }}>تسجيل الدخول</button>
          <button type="button" data-testid="tab-register" className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setErr(''); }}>حساب جديد</button>
        </div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        <form onSubmit={submit}>
          {mode === 'register' ? (
            <Field label="الاسم بالكامل">
              <input className="input" data-testid="reg-name" value={form.name} onChange={set('name')} placeholder="مثال: سارة عبد الرحمن" required />
            </Field>
          ) : null}
          {mode === 'login' ? (
            <Field label="البريد الإلكتروني أو رقم الموبايل">
              <input className="input" data-testid="auth-identifier" type="text" dir="ltr" value={form.email}
                onChange={set('email')} placeholder="name@example.com / 01xxxxxxxxx" required />
            </Field>
          ) : (
            <Field label="البريد الإلكتروني">
              <input className="input" data-testid="reg-email" type="email" dir="ltr" value={form.email}
                onChange={set('email')} placeholder="name@example.com" required />
            </Field>
          )}
          {mode === 'register' ? (
            <Field label="رقم الموبايل (اختياري)" hint="لو ضفته، تقدر تدخل بالبريد أو بالرقم، وبيظهر على العلامة المائية للملفات">
              <input className="input" data-testid="reg-phone" dir="ltr" value={form.phone} onChange={set('phone')} placeholder="01xxxxxxxxx" />
            </Field>
          ) : null}
          <Field label="كلمة المرور" hint={mode === 'register' ? '8 أحرف على الأقل' : undefined}>
            <input className="input" data-testid="reg-password" type="password" value={form.password} onChange={set('password')} required minLength={mode === 'register' ? 8 : 1} />
          </Field>
          <button className="btn block" data-testid="auth-submit" disabled={busy}>{busy ? 'لحظة…' : mode === 'login' ? 'دخول' : 'إنشاء الحساب'}</button>
        </form>
        <p className="hint center mt8">الحساب بيتفعّل على جهاز واحد بس في نفس الوقت. لو دخلت من جهاز تاني، الجهاز الأول بيتقفل تلقائيًا.</p>
      </div>
    </div>
  );
}

/* ============================== install (PWA) ============================== */
/* Android/desktop Chrome fire beforeinstallprompt and we keep it until the member taps
   "ثبّت التطبيق". iOS Safari never fires it, so there the same button opens the short
   Arabic steps for Share -> Add to Home Screen. */
function useInstallPrompt() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(() => {
    if (typeof window === 'undefined') return false;
    const standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    return !!standalone || window.navigator.standalone === true;
  });
  const isIOS = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent || '');
  useEffect(() => {
    const onPrompt = (e) => { e.preventDefault(); setPrompt(e); };
    const onInstalled = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);
  const install = async () => {
    if (!prompt) return null;
    prompt.prompt();
    const choice = await (prompt.userChoice || Promise.resolve(null)).catch(() => null);
    if (choice && choice.outcome === 'accepted') { setInstalled(true); setPrompt(null); }
    return choice;
  };
  return { prompt, installed, isIOS, install };
}

function InstallCard({ dismissible, onDismiss }) {
  const { prompt, installed, isIOS, install } = useInstallPrompt();
  const [steps, setSteps] = useState(false);
  if (installed) return null;
  const canPrompt = !!prompt;
  if (!canPrompt && !isIOS && dismissible) return null;

  return (
    <div className="card install-card" data-testid="install-card">
      <div className="card-head">
        <div className="card-title">ثبّت التطبيق على شاشة الموبايل</div>
        {dismissible ? (
          <button type="button" className="icon-btn close-btn" data-testid="install-dismiss" aria-label="إغلاق"
            onClick={() => { try { localStorage.setItem('pt_install_dismissed', '1'); } catch { /* ignore */ } if (onDismiss) onDismiss(); }}>✕</button>
        ) : null}
      </div>
      <p className="muted tiny mb8">يفتح ملء الشاشة من غير شريط المتصفح، وبيقعد على الشاشة زي أي تطبيق تاني.</p>

      {canPrompt ? (
        <button className="btn block" data-testid="install-btn" onClick={install}>ثبّت التطبيق</button>
      ) : isIOS ? (
        <>
          <button className="btn block" data-testid="install-btn" onClick={() => setSteps(true)}>إزاي أثبّته؟</button>
          {steps ? (
            <ol className="install-steps" data-testid="install-ios-hint">
              <li>افتح الموقع من سفاري.</li>
              <li>اضغط زر المشاركة تحت (المربع اللي فيه سهم لفوق).</li>
              <li>اختار «إضافة إلى الشاشة الرئيسية».</li>
              <li>اضغط «إضافة» فوق على الشمال.</li>
            </ol>
          ) : null}
        </>
      ) : (
        <p className="hint" data-testid="install-manual">
          افتح الموقع من كروم على الأندرويد، وبعدين من القائمة (⋮) اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».
        </p>
      )}
    </div>
  );
}

function InstallBanner() {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem('pt_install_dismissed') === '1'; } catch { return false; }
  });
  if (hidden) return null;
  return <InstallCard dismissible onDismiss={() => setHidden(true)} />;
}

/* ============================== media ============================== */
/* Multi-image viewer: pages are fetched one by one with the member's token into blob URLs,
   so there is no stable direct link in the page. Pinch to zoom, drag to pan. */
function PagesViewer({ item, onClose }) {
  const total = item.page_count || (item.pages ? item.pages.length : 0);
  const [idx, setIdx] = useState(1);
  const [urls, setUrls] = useState({});
  const [err, setErr] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const g = useRef({ mode: null, x: 0, y: 0, dist: 0, zoom: 1, pan: { x: 0, y: 0 } });
  const madeUrls = useRef([]);

  useEffect(() => {
    let alive = true;
    [idx - 1, idx, idx + 1].filter((n) => n >= 1 && n <= total).forEach((n) => {
      if (urls[n]) return;
      fetch(`/api/content/${item.id}/page/${n}/file`, { headers: { Authorization: `Bearer ${getToken()}` } })
        .then(async (r) => {
          if (!r.ok) throw new Error(r.status === 403 ? 'الصفحة دي مش متاحة لحسابك' : 'تعذر تحميل الصفحة');
          const blob = await r.blob();
          if (!alive) return;
          const u = URL.createObjectURL(blob);
          madeUrls.current.push(u);
          setUrls((prev) => ({ ...prev, [n]: u }));
        })
        .catch((e) => { if (alive) setErr(e.message); });
    });
    return () => { alive = false; };
  }, [idx, total, item.id, urls]);

  useEffect(() => () => { madeUrls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);
  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); setErr(''); }, [idx]);

  const go = (d) => setIdx((n) => Math.min(total, Math.max(1, n + d)));
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') go(1);
      if (e.key === 'ArrowRight') go(-1);
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [total]);

  const onTouchStart = (e) => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      g.current = { mode: 'pinch', dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom, pan };
    } else if (e.touches.length === 1) {
      g.current = { mode: 'pan', x: e.touches[0].clientX, y: e.touches[0].clientY, pan, zoom };
    }
  };
  const onTouchMove = (e) => {
    const st = g.current;
    if (st.mode === 'pinch' && e.touches.length === 2) {
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      setZoom(Math.min(4, Math.max(1, (st.zoom * d) / (st.dist || d))));
    } else if (st.mode === 'pan' && e.touches.length === 1 && st.zoom > 1) {
      setPan({ x: st.pan.x + (e.touches[0].clientX - st.x), y: st.pan.y + (e.touches[0].clientY - st.y) });
    }
  };

  const src = urls[idx];
  return (
    <div className="modal" data-testid="media-modal" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '92vh' }}>
        <div className="modal-head">
          <div>
            <div className="card-title">{item.title}</div>
            <div className="muted tiny">صفحة {idx} من {total}{item.year ? ` · ${item.year.label}` : ''}</div>
          </div>
          <button className="icon-btn close-btn" onClick={onClose} aria-label="إغلاق"><I.x size={18} /></button>
        </div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        <div
          className="page-viewer"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={() => { g.current.mode = null; }}
          onWheel={(e) => { e.preventDefault(); setZoom((z) => Math.min(4, Math.max(1, z - e.deltaY * 0.002))); }}
          onDoubleClick={() => { setZoom((z) => (z > 1 ? 1 : 2)); setPan({ x: 0, y: 0 }); }}
        >
          {src ? (
            <img src={src} alt={`صفحة ${idx}`} draggable="false" data-testid="page-image"
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, cursor: zoom > 1 ? 'grab' : 'zoom-in' }} />
          ) : <div className="muted center">جار تحميل الصفحة…</div>}
          <button className="page-nav prev" onClick={() => go(-1)} disabled={idx === 1} aria-label="السابق">‹</button>
          <button className="page-nav next" onClick={() => go(1)} disabled={idx === total} aria-label="التالي">›</button>
        </div>
        <div className="flex" style={{ justifyContent: 'space-between', marginTop: 10 }}>
          <button className="btn ghost sm" onClick={() => go(-1)} disabled={idx === 1}>السابق</button>
          <span className="muted tiny mono" dir="ltr" data-testid="page-counter">{idx} / {total}</span>
          <button className="btn ghost sm" onClick={() => go(1)} disabled={idx === total}>التالي</button>
        </div>
        <div className="sheet-note">بإصبعين تكبّر، وبإصبع واحد تحرّك. الصفحات بتتحمّل صفحة صفحة بحسابك.</div>
      </div>
    </div>
  );
}


/* ---------- screen wake lock: keep the phone awake while a recording plays ---------- */
function useWakeLock(active) {
  useEffect(() => {
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    if (!active || !nav.wakeLock || !nav.wakeLock.request) return undefined;
    let lock = null; let cancelled = false;
    const grab = () => nav.wakeLock.request('screen')
      .then((l) => { if (cancelled) { try { l.release(); } catch (e) { /* ignore */ } return; } lock = l; })
      .catch(() => { /* not supported / denied */ });
    grab();
    const onVis = () => { if (document.visibilityState === 'visible' && !lock) grab(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (lock) { try { lock.release(); } catch (e) { /* ignore */ } }
    };
  }, [active]);
}

/* ---------- images: full-screen pinch zoom + pan (a plain <img> feels cramped on a phone) ---------- */
function ZoomableImage({ src, alt }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const g = useRef({ mode: null, x: 0, y: 0, dist: 0, zoom: 1, pan: { x: 0, y: 0 } });
  const onTouchStart = (e) => {
    if (e.touches.length === 2) {
      const [a, b] = e.touches;
      g.current = { mode: 'pinch', dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom, pan };
    } else if (e.touches.length === 1) {
      g.current = { mode: 'pan', x: e.touches[0].clientX, y: e.touches[0].clientY, pan, zoom };
    }
  };
  const onTouchMove = (e) => {
    const st = g.current;
    if (st.mode === 'pinch' && e.touches.length === 2) {
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      setZoom(Math.min(4, Math.max(1, (st.zoom * d) / (st.dist || d))));
    } else if (st.mode === 'pan' && e.touches.length === 1 && st.zoom > 1) {
      setPan({ x: st.pan.x + (e.touches[0].clientX - st.x), y: st.pan.y + (e.touches[0].clientY - st.y) });
    }
  };
  return (
    <div className="zoom-wrap" data-testid="zoom-wrap"
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={() => { g.current.mode = null; }}
      onDoubleClick={() => { setZoom((z) => (z > 1 ? 1 : 2)); setPan({ x: 0, y: 0 }); }}>
      <img src={src} alt={alt} draggable="false" data-testid="zoom-image"
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, cursor: zoom > 1 ? 'grab' : 'zoom-in' }} />
      <span className="zoom-hint">بإصبعين تكبّر</span>
    </div>
  );
}

/* ---------- PDFs: Android WebView has no PDF engine, so the file is rendered here ---------- */
function PdfViewer({ item, onClose }) {
  const [pdf, setPdf] = useState(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(true);
  const canvasRef = useRef(null);
  const boxRef = useRef(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(item.file_url, { headers: { Authorization: `Bearer ${getToken()}` } });
        if (!res.ok) throw new Error(res.status === 403 ? 'المحتوى مقفول' : 'تعذر فتح الملف');
        const data = await res.arrayBuffer();
        const lib = await loadPdfjs();
        const doc = await lib.getDocument({ data, isEvalSupported: false, disableFontFace: true }).promise;
        if (!alive) return;
        setPdf(doc); setTotal(doc.numPages); setBusy(false);
      } catch (e) {
        if (alive) { setErr('تعذر فتح الملف ده. جرب تاني.'); setBusy(false); }
      }
    })();
    return () => { alive = false; };
  }, [item]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return undefined;
    let cancelled = false;
    setBusy(true);
    (async () => {
      try {
        const p = await pdf.getPage(page);
        if (cancelled) return;
        const dpr = Math.min(3, window.devicePixelRatio || 1);
        const boxW = Math.max(240, (boxRef.current ? boxRef.current.clientWidth : 340) - 20);
        const base = p.getViewport({ scale: 1 });
        const scale = (boxW / base.width) * zoom * dpr;
        const vp = p.getViewport({ scale });
        const canvas = canvasRef.current;
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        canvas.style.width = `${Math.round(vp.width / dpr)}px`;
        canvas.style.height = Math.round(vp.height / dpr);
        await p.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        if (!cancelled) setBusy(false);
      } catch (e) {
        if (!cancelled) { setErr('تعذر عرض الصفحة'); setBusy(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [pdf, page, zoom]);

  const go = (d) => setPage((n) => Math.min(total || 1, Math.max(1, n + d)));

  return (
    <div className="modal" data-testid="media-modal" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '92vh' }}>
        <div className="modal-head">
          <div>
            <div className="card-title">{item.title}</div>
            <div className="muted tiny" data-testid="pdf-counter">{total ? `صفحة ${page} من ${total}` : 'بنجهّز الملف…'}</div>
          </div>
          <button className="icon-btn close-btn" onClick={onClose} aria-label="إغلاق"><I.x size={18} /></button>
        </div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        <div className="pdf-viewer" ref={boxRef}>
          <canvas ref={canvasRef} data-testid="pdf-canvas" />
          {busy && !err ? <div className="pdf-loading muted">جار تحميل الصفحة…</div> : null}
        </div>
        <div className="flex" style={{ justifyContent: 'space-between', marginTop: 10 }}>
          <button className="btn ghost sm" onClick={() => go(-1)} disabled={page <= 1}>السابق</button>
          <div className="flex">
            <button className="icon-btn" onClick={() => setZoom((z) => Math.max(1, +(z - 0.25).toFixed(2)))} aria-label="تصغير">−</button>
            <span className="muted tiny mono" dir="ltr">{Math.round(zoom * 100)}%</span>
            <button className="icon-btn" onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} aria-label="تكبير">+</button>
          </div>
          <button className="btn ghost sm" onClick={() => go(1)} disabled={!total || page >= total}>التالي</button>
        </div>
        <div className="sheet-note">الملف بيتعرض جوه التطبيق من غير ما يفتح متصفح. كبّر بـ + وتحرّك بإصبعك.</div>
      </div>
    </div>
  );
}

function MediaModal({ item, onClose }) {
  if (item.kind === 'pages') return <PagesViewer item={item} onClose={onClose} />;
  if (item.kind === 'pdf') return <PdfViewer item={item} onClose={onClose} />;
  const [src, setSrc] = useState(null);
  const [err, setErr] = useState('');
  const [mime, setMime] = useState(item.mime_type || '');
  useWakeLock(item.kind === 'video' || item.kind === 'audio');

  useEffect(() => {
    if (item.kind === 'link') { setSrc(item.url); return undefined; }
    let alive = true; let objUrl = '';
    (async () => {
      try {
        const res = await fetch(item.file_url, { headers: { Authorization: `Bearer ${getToken()}` } });
        if (!res.ok) throw new Error(res.status === 403 ? 'المحتوى مقفول' : 'تعذر فتح الملف');
        const blob = await res.blob();
        if (!alive) return;
        objUrl = URL.createObjectURL(blob);
        setSrc(objUrl); setMime(blob.type || item.mime_type);
      } catch (e) { if (alive) setErr(e.message); }
    })();
    return () => { alive = false; if (objUrl) URL.revokeObjectURL(objUrl); };
  }, [item]);

  return (
    <div className="modal" data-testid="media-modal" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="card-title">{item.title}</div>
            <div className="muted tiny">{KIND_LABEL[item.kind]}{item.size_bytes ? ` · ${bytes(item.size_bytes)}` : ''}</div>
          </div>
          <button className="icon-btn close-btn" onClick={onClose} aria-label="إغلاق"><I.x size={18} /></button>
        </div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        {!src && !err ? <div className="center muted">جار تحميل الملف…</div> : null}
        {src && item.kind === 'image' ? <ZoomableImage src={src} alt={item.title} /> : null}
        {src && item.kind === 'video' ? <video src={src} controls playsInline controlsList="nodownload noplaybackrate" disablePictureInPicture onContextMenu={(e) => e.preventDefault()} /> : null}
        {src && item.kind === 'audio' ? (
          <div>
            <div className="type-ico audio" style={{ width: 64, height: 64, margin: '0 auto 12px' }}><I.audio size={30} /></div>
            <audio src={src} controls preload="metadata" controlsList="nodownload" onContextMenu={(e) => e.preventDefault()} />
            <div className="sheet-note">تسجيل صوتي · {bytes(item.size_bytes)}</div>
          </div>
        ) : null}
        {src && item.kind === 'link' ? (
          <div className="center">
            <div className="type-ico link" style={{ width: 64, height: 64, margin: '0 auto 12px' }}><I.link size={30} /></div>
            <p className="muted mono" style={{ wordBreak: 'break-all' }}>{item.url}</p>
            <a className="btn" href={item.url} target="_blank" rel="noreferrer">افتح الرابط</a>
          </div>
        ) : null}
        {item.description ? <p className="muted mt8">{item.description}</p> : null}
      </div>
    </div>
  );
}

function ContentCard({ item, onOpen }) {
  const Icon = KIND_ICON[item.kind] || I.book;
  return (
    <div className="content-card" data-testid={`content-${item.kind}-${item.id}`} onClick={() => onOpen(item)} role="button" tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(item); }}>
      <div className={`type-ico ${item.kind}`}><Icon size={22} /></div>
      <div className="content-body">
        <div className="content-name">{item.title}</div>
        {item.description ? <div className="content-desc">{item.description}</div> : null}
        <div className="content-meta">
          {item.year ? <Badge tone="teal">{item.year.label}</Badge> : null}
          {item.subject ? <Badge tone="grey">{item.subject.label}</Badge> : null}
          <span className="muted tiny">{KIND_LABEL[item.kind]}{item.page_count ? ` · ${item.page_count} صفحات` : item.size_bytes ? ` · ${bytes(item.size_bytes)}` : ''}</span>
          <span className="muted tiny">{fmtDate(item.uploaded_at)}</span>
        </div>
      </div>
    </div>
  );
}

/* ============================== member: pay wall ============================== */
function PayPanel({ me, pay, onSubmitted, compact = false }) {
  const methods = pay.methods || [];
  const [methodKey, setMethodKey] = useState(methods.length ? methods[0].key : '');
  const [form, setForm] = useState({ amount: '', reference: '', note: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const status = me.user.payment_status;
  const lastPayment = me.payment;
  const selected = methods.find((x) => x.key === methodKey) || methods[0];

  useEffect(() => {
    if (!methods.some((x) => x.key === methodKey) && methods.length) setMethodKey(methods[0].key);
  }, [methods, methodKey]);

  const copy = async (key, value) => {
    try { await navigator.clipboard.writeText(value); setCopied(key); setTimeout(() => setCopied(''), 1800); } catch { /* ignore */ }
  };

  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (!methodKey) { setErr('مفيش طرق دفع متاحة، كلم المشرف'); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('method_key', methodKey);
      fd.append('amount', form.amount);
      fd.append('reference', form.reference);
      fd.append('note', form.note);
      if (file) fd.append('proof', file);
      await api('/api/payments', { method: 'POST', form: fd });
      await onSubmitted();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };

  return (
    <div>
      {status === 'pending' ? (
        <Alert tone="warn">طلب الدفع وصل وبانتظار مراجعة المشرف. المحتوى هيتفتح أول ما يتم التأكيد.</Alert>
      ) : null}
      {status === 'rejected' ? (
        <Alert tone="error">الدفع السابق اترفض{lastPayment && lastPayment.admin_note ? `: ${lastPayment.admin_note}` : ''}. جرّب ترفع إثبات تاني.</Alert>
      ) : null}

      <div className="card">
        <div className="card-title mb8">١. اختار طريقة الدفع وحوّل</div>
        <p className="muted" style={{ marginTop: 0 }}>{pay.amount_note || 'قيمة الاشتراك الشهري'}</p>
        {methods.length === 0 ? <Alert tone="error">المشرف لسه مضافش طرق دفع.</Alert> : null}
        {methods.map((mt) => (
          <div key={mt.key} data-testid={`pay-method-${mt.key}`}
            className={`pay-method ${methodKey === mt.key ? 'selected' : ''}`}
            onClick={() => setMethodKey(mt.key)} role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') setMethodKey(mt.key); }}>
            <div className="pay-method-top">
              <span className={`radio ${methodKey === mt.key ? 'on' : ''}`} />
              <span className="pay-method-label">{mt.label}</span>
              <span className="muted tiny">{mt.kind === 'link' ? 'رابط دفع' : 'محفظة'}</span>
            </div>
            <div className="pay-method-row">
              <span className="pay-value mono">{mt.value}</span>
              <button type="button" className="btn soft sm" onClick={(e) => { e.stopPropagation(); copy(mt.key, mt.value); }}>
                <I.copy size={14} /> {copied === mt.key ? 'تم النسخ' : 'نسخ'}
              </button>
            </div>
            {mt.note ? <div className="hint">{mt.note}</div> : null}
          </div>
        ))}
        {pay.contact_note ? <p className="hint">{pay.contact_note}</p> : null}
      </div>

      <div className="card">
        <div className="card-title mb8">٢. ابعت إثبات التحويل</div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        <form onSubmit={submit}>
          <div className="row">
            <Field label="المبلغ (جنيه)">
              <input className="input" data-testid="pay-amount" inputMode="numeric" value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="150" />
            </Field>
            <Field label="رقم العملية / المرجع">
              <input className="input" data-testid="pay-reference" dir="ltr" value={form.reference}
                onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="IPN-123456" />
            </Field>
          </div>
          <Field label="صورة التحويل (اختياري)" hint="سكرين شوت من تطبيق البنك أو المحفظة">
            <label className={`file-drop ${file ? 'has-file' : ''}`} style={{ display: 'block' }}>
              {file ? `تم اختيار: ${file.name}` : 'اضغط لاختيار صورة أو PDF'}
              <input type="file" data-testid="pay-file" accept="image/*,application/pdf" style={{ display: 'none' }}
                onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
            </label>
          </Field>
          <Field label="ملاحظة (اختياري)">
            <textarea className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="مثال: حوّلت يوم ١٠ ديسمبر من رقم 0100…" />
          </Field>
          <button className="btn block" data-testid="pay-submit" disabled={busy || (status === 'pending' && !compact)}>
            {busy ? 'جار الإرسال…' : status === 'pending' ? 'الطلب مرفوع بالفعل' : `إرسال طلب الدفع${selected ? ` · ${selected.label}` : ''}`}
          </button>
        </form>
        {lastPayment && status !== 'pending' ? (
          <p className="hint">آخر طلب: {PAY_STATUS[lastPayment.status] ? PAY_STATUS[lastPayment.status].label : lastPayment.status} · {lastPayment.method_label || ''} · {fmtDate(lastPayment.created_at)}</p>
        ) : null}
      </div>
    </div>
  );
}

/* Subscribe screen: the student picks the subjects, sees the total, transfers, then uploads the proof.
   The payment row carries that selection; approval turns it into entitlements. */
function SubscribeView({ me, onSubmitted, toast }) {
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState([]);
  const [methodKey, setMethodKey] = useState('');
  const [form, setForm] = useState({ reference: '', note: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api('/api/subscription');
      setData(d);
      setMethodKey((k) => k || ((d.pay.methods[0] || {}).key || ''));
    } catch (e) { toast(e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const subjects = useMemo(() => (data ? data.years.flatMap((y) => y.subjects.map((sb) => ({ ...sb, year: y.label }))) : []), [data]);
  const chosen = subjects.filter((sb) => picked.includes(sb.id));
  const total = chosen.reduce((n, sb) => n + (sb.price || 0), 0);
  const status = me.user.payment_status;

  const toggle = (sb) => {
    if (sb.price == null) { setErr(`«${sb.label}» لسه من غير سعر. كلم المشرف يحدده.`); return; }
    setErr('');
    setPicked((prev) => (prev.includes(sb.id) ? prev.filter((x) => x !== sb.id) : [...prev, sb.id]));
  };

  const copy = async (key, value) => {
    try { await navigator.clipboard.writeText(value); setCopied(key); setTimeout(() => setCopied(''), 1800); } catch { /* ignore */ }
  };

  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (!picked.length) { setErr('اختار مادة واحدة على الأقل'); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('method_key', methodKey);
      fd.append('subject_ids', JSON.stringify(picked));
      fd.append('reference', form.reference);
      fd.append('note', form.note);
      if (file) fd.append('proof', file);
      await api('/api/payments', { method: 'POST', form: fd });
      setPicked([]); setForm({ reference: '', note: '' }); setFile(null);
      await load();
      await onSubmitted();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };

  if (!data) return <div className="muted center">جار التحميل…</div>;

  return (
    <div>
      <div className="section-title">الاشتراك في المواد</div>
      {status === 'pending' ? <Alert tone="warn">طلب الدفع بتاعك بانتظار مراجعة المشرف. المواد هتتفتح بعد التأكيد.</Alert> : null}
      {status === 'rejected' ? <Alert tone="error">الطلب السابق اترفض. اختار تاني وابعت إثبات جديد.</Alert> : null}

      {data.entitlements.length ? (
        <div className="card">
          <div className="card-title mb8">المواد المفعّلة عندك</div>
          <div className="flex wrap">
            {data.entitlements.map((e) => (
              <Badge key={e.id} tone="green">
                {e.scope === 'all' ? 'كل المواد' : e.scope === 'year' ? `كل مواد ${e.year}` : `${e.subject}${e.year ? ` · ${e.year}` : ''}`}
                {e.expires_at ? ` · حتى ${e.expires_at}` : ''}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="card-title mb8">١. اختار المواد</div>
        {data.years.map((y) => (
          <div key={y.id} className="mb8">
            <div className="muted tiny mb8">{y.label}</div>
            {y.subjects.map((sb) => {
              const isPicked = picked.includes(sb.id);
              return (
                <div key={sb.id} data-testid={`sub-${sb.id}`}
                  className={`pay-method ${isPicked ? 'selected' : ''}`}
                  onClick={() => (sb.entitled ? null : toggle(sb))}
                  style={sb.entitled ? { opacity: 0.6, cursor: 'default' } : undefined}>
                  <div className="pay-method-top">
                    <span className={`radio ${isPicked || sb.entitled ? 'on' : ''}`} />
                    <span className="pay-method-label">{sb.label}</span>
                    <span className="muted tiny">{sb.entitled ? 'مفعّلة' : sb.price == null ? 'السعر غير محدد' : `${sb.price} جنيه`}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        <div className="divider" />
        <div className="pay-line">
          <span className="muted">الإجمالي</span>
          <span className="pay-value" data-testid="sub-total">{total} جنيه</span>
        </div>
      </div>

      <div className="card">
        <div className="card-title mb8">٢. حوّل المبلغ</div>
        {data.pay.amount_note ? <p className="muted" style={{ marginTop: 0 }}>{data.pay.amount_note}</p> : null}
        {data.pay.methods.map((mt) => (
          <div key={mt.key} data-testid={`pay-method-${mt.key}`}
            className={`pay-method ${methodKey === mt.key ? 'selected' : ''}`} onClick={() => setMethodKey(mt.key)}>
            <div className="pay-method-top">
              <span className={`radio ${methodKey === mt.key ? 'on' : ''}`} />
              <span className="pay-method-label">{mt.label}</span>
              <span className="muted tiny">{mt.kind === 'link' ? 'رابط دفع' : 'محفظة'}</span>
            </div>
            <div className="pay-method-row">
              <span className="pay-value mono">{mt.value}</span>
              <button type="button" className="btn soft sm" onClick={(e) => { e.stopPropagation(); copy(mt.key, mt.value); }}>
                <I.copy size={14} /> {copied === mt.key ? 'تم النسخ' : 'نسخ'}
              </button>
            </div>
          </div>
        ))}
        {data.pay.contact_note ? <p className="hint">{data.pay.contact_note}</p> : null}
      </div>

      <div className="card">
        <div className="card-title mb8">٣. ابعت إثبات التحويل</div>
        {err ? <Alert tone="error">{err}</Alert> : null}
        <form onSubmit={submit}>
          <div className="pay-box">
            <div className="muted tiny">المبلغ المطلوب تحويله</div>
            <div className="pay-value" data-testid="sub-amount">{total} جنيه</div>
            <div className="hint">{chosen.length ? chosen.map((c) => c.label).join(' + ') : 'لسه مفيش مواد مختارة'}</div>
          </div>
          <Field label="رقم العملية / المرجع">
            <input className="input" data-testid="pay-reference" dir="ltr" value={form.reference}
              onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="IPN-123456" />
          </Field>
          <Field label="صورة التحويل (اختياري)">
            <label className={`file-drop ${file ? 'has-file' : ''}`} style={{ display: 'block' }}>
              {file ? `تم اختيار: ${file.name}` : 'اضغط لاختيار صورة أو PDF'}
              <input type="file" data-testid="pay-file" accept="image/*,application/pdf" style={{ display: 'none' }}
                onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
            </label>
          </Field>
          <Field label="ملاحظة (اختياري)">
            <textarea className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </Field>
          <button className="btn block" data-testid="pay-submit" disabled={busy}>
            {busy ? 'جار الإرسال…' : `إرسال طلب الدفع · ${total} جنيه`}
          </button>
        </form>
      </div>
    </div>
  );
}

/* ============================== member: library ============================== */
function LibraryView({ me, refresh, toast }) {
  const [data, setData] = useState(null);
  const [locked, setLocked] = useState(false);
  const [open, setOpen] = useState(null);
  const [kind, setKind] = useState('all');
  const [section, setSection] = useState('library');
  const [yearId, setYearId] = useState('all');
  const [subjectId, setSubjectId] = useState('all');

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      qs.set('section', section);
      if (yearId !== 'all') qs.set('year_id', yearId);
      if (subjectId !== 'all') qs.set('subject_id', subjectId);
      const d = await api(`/api/content${qs.toString() ? `?${qs}` : ''}`);
      setData(d); setLocked(false);
    } catch (e) {
      if (e.payload && e.payload.code === 'payment_required') { setLocked(true); setData(null); }
      else toast(e.message);
    }
  }, [yearId, subjectId, section, toast]);

  useEffect(() => { load(); }, [load, me.user.payment_status]);

  const years = (data && data.years) || [];
  const restricted = data && data.scope === 'member_year';
  const subjects = useMemo(() => {
    const y = years.find((x) => String(x.id) === String(yearId));
    return y ? y.subjects : [];
  }, [years, yearId]);
  const items = ((data && data.items) || []).filter((i) => kind === 'all' || i.kind === kind);

  if (locked) {
    return (
      <div>
        <div className="card" style={{ textAlign: 'center' }}>
          <div className="lock-badge"><I.lock size={28} /></div>
          <div className="card-title">المكتبة مقفولة</div>
          <p className="muted" style={{ marginTop: 4 }}>
            {me.user.payment_status === 'pending'
              ? 'طلب الدفع بتاعك تحت المراجعة. هيتفتح المحتوى أول ما المشرف يأكد التحويل.'
              : 'فعّل اشتراكك عشان تقدر تشوف التمارين والفيديوهات والتسجيلات.'}
          </p>
          <Badge tone={PAY_STATUS[me.user.payment_status].cls}>{PAY_STATUS[me.user.payment_status].label}</Badge>
        </div>
        <div className="locked-wrap">
          <div className="locked-blur">
            {[1, 2, 3].map((n) => (
              <div className="content-card" key={n} style={{ marginBottom: 12 }}>
                <div className="type-ico pdf"><I.pdf size={22} /></div>
                <div className="content-body">
                  <div className="content-name">محتوى مغلق</div>
                  <div className="content-desc">هيظهر هنا بعد تفعيل الاشتراك</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="hint center">روح لصفحة «الاشتراك» وابعت إثبات التحويل.</p>
      </div>
    );
  }

  const examGroups = section === 'exams'
    ? ((data && data.exam_years) || []).map((y) => ({ year: y, items: items.filter((i) => i.year && i.year.id === y.id) }))
    : [];

  return (
    <div>
      <div className="tabs mb8" data-testid="section-tabs">
        <button type="button" data-testid="tab-content" className={section === 'library' ? 'active' : ''}
          onClick={() => { setSection('library'); setYearId('all'); setSubjectId('all'); }}>المحتوى</button>
        <button type="button" data-testid="tab-exams" className={section === 'exams' ? 'active' : ''}
          onClick={() => { setSection('exams'); setYearId('all'); setSubjectId('all'); }}>الامتحانات</button>
      </div>

      {section === 'exams' ? (
        <div>
          {data && data.note ? <Alert tone="warn">{data.note}</Alert> : null}
          {data && examGroups.filter((g) => g.items.length).length === 0 && !data.note ? (
            <div className="card center muted">مفيش امتحانات متاحة لحسابك لحد الآن.</div>
          ) : null}
          {examGroups.filter((g) => g.items.length).map((g) => (
            <div key={g.year.id} data-testid={`exam-group-${g.year.id}`}>
              <div className="section-title">امتحانات {g.year.label}</div>
              <div className="content-grid">
                {g.items.map((item) => <ContentCard key={item.id} item={item} onOpen={setOpen} />)}
              </div>
            </div>
          ))}
          {open ? <MediaModal item={open} onClose={() => setOpen(null)} /> : null}
        </div>
      ) : (
      <div>
      {restricted ? (
        <div className="alert info">
          بتشوف محتوى {data.restricted_to && data.restricted_to.label ? data.restricted_to.label : 'سنتك الدراسية'} بس.
        </div>
      ) : (
        <div className="chips scroll mb8" data-testid="year-filter">
          <button className={`chip ${yearId === 'all' ? 'active' : ''}`} data-testid="year-all" onClick={() => { setYearId('all'); setSubjectId('all'); }}>كل السنوات</button>
          {years.map((y) => (
            <button key={y.id} data-testid={`year-${y.id}`} className={`chip ${String(yearId) === String(y.id) ? 'active' : ''}`}
              onClick={() => { setYearId(y.id); setSubjectId('all'); }}>{y.label}</button>
          ))}
        </div>
      )}

      {!restricted && yearId !== 'all' && subjects.length ? (
        <div className="chips scroll mb8" data-testid="subject-filter">
          <button className={`chip ${subjectId === 'all' ? 'active' : ''}`} onClick={() => setSubjectId('all')}>كل المواد</button>
          {subjects.map((sb) => (
            <button key={sb.id} className={`chip ${String(subjectId) === String(sb.id) ? 'active' : ''}`}
              onClick={() => setSubjectId(sb.id)}>{sb.label}</button>
          ))}
        </div>
      ) : null}

      <div className="chips scroll mb8">
        {['all', 'pdf', 'video', 'audio', 'image', 'link'].map((k) => (
          <button key={k} className={`chip ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>
            {k === 'all' ? 'الكل' : KIND_LABEL[k]}
          </button>
        ))}
      </div>

      {data && data.note ? <Alert tone="warn">{data.note}</Alert> : null}
      {data === null ? <div className="muted center">جار التحميل…</div> : null}
      <div className="content-grid">
        {items.map((item) => <ContentCard key={item.id} item={item} onOpen={setOpen} />)}
      </div>
      {data && items.length === 0 ? <div className="card center muted">مفيش محتوى في الاختيار ده لحد الآن.</div> : null}
      {open ? <MediaModal item={open} onClose={() => setOpen(null)} /> : null}
      </div>
      )}
    </div>
  );
}

/* Mobile number editor, shared by the account screen and the admin member card.
   Empty clears the number. The server owns validation and uniqueness. */
function PhoneEditor({ value, onSave, testid }) {
  const [v, setV] = useState(value || '');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setV(value || ''); }, [value]);
  const dirty = (v || '').trim() !== (value || '');
  return (
    <div className="flex gap8 wrap" style={{ justifyContent: 'flex-end' }}>
      <input className="input" dir="ltr" style={{ maxWidth: 170, padding: '6px 10px' }} value={v}
        data-testid={testid ? `${testid}-input` : undefined}
        onChange={(e) => setV(e.target.value)} placeholder="01xxxxxxxxx" inputMode="tel" />
      <button className="btn ghost" style={{ padding: '6px 12px' }} disabled={busy || !dirty}
        data-testid={testid ? `${testid}-save` : undefined}
        onClick={async () => { setBusy(true); try { await onSave((v || '').trim()); } finally { setBusy(false); } }}>
        حفظ
      </button>
    </div>
  );
}

/* a small always-available entry point on the account screen, for when the banner was dismissed */
function InstallInline() {
  const { prompt, installed, isIOS, install } = useInstallPrompt();
  const [steps, setSteps] = useState(false);
  if (installed) return <Badge tone="green">مثبّت</Badge>;
  if (prompt) return <button className="btn ghost" style={{ padding: '6px 12px' }} data-testid="install-inline" onClick={install}>ثبّت التطبيق</button>;
  if (isIOS) {
    return (
      <span>
        <button className="btn ghost" style={{ padding: '6px 12px' }} data-testid="install-inline" onClick={() => setSteps(!steps)}>إزاي أثبّته؟</button>
        {steps ? (
          <ol className="install-steps" data-testid="install-ios-hint">
            <li>افتح الموقع من سفاري.</li>
            <li>اضغط زر المشاركة تحت (المربع اللي فيه سهم لفوق).</li>
            <li>اختار «إضافة إلى الشاشة الرئيسية».</li>
            <li>اضغط «إضافة» فوق على الشمال.</li>
          </ol>
        ) : null}
      </span>
    );
  }
  return <span className="tiny muted" data-testid="install-manual">من كروم على الأندرويد: القائمة (⋮) ← «تثبيت التطبيق»</span>;
}

/* ============================== member: account ============================== */
function AccountView({ me, onLogout, onLogoutAll, toast, onRefresh }) {
  const s = me.session;
  const others = me.devices.filter((d) => !d.current);
  return (
    <div>
      <div className="card">
        <div className="card-head">
          <div className="card-title">الجهاز النشط</div>
          <Badge tone="green"><span className="dot-live" />متصل الآن</Badge>
        </div>
        <div className="kv"><span className="k">الجهاز</span><span className="v">{s.device_label}</span></div>
        <div className="kv"><span className="k">بصمة الجهاز</span><span className="v mono tiny">{String(s.device_fingerprint || '').slice(0, 24)}…</span></div>
        <div className="kv"><span className="k">بدأت الجلسة</span><span className="v">{fmtDate(s.created_at)}</span></div>
        <div className="kv"><span className="k">آخر نشاط</span><span className="v">{fmtDate(s.last_seen_at)}</span></div>
        <p className="hint">الحساب مسموح بجهاز واحد في نفس الوقت. لو دخلت من جهاز تاني، الجلسة هنا هتتقفل فورًا من السيرفر.</p>
      </div>

      <div className="card">
        <div className="card-title mb8">جلسات أخرى على الحساب</div>
        {others.length === 0 ? <p className="muted">مفيش جلسات تانية.</p> : others.map((d) => (
          <div className="list-row" key={d.id}>
            <div className="list-main">
              <div className="list-head">
                <span className="list-name">{d.device_label}</span>
                <Badge tone={d.revoked_at ? 'red' : 'green'}>{d.revoked_at ? (REVOKE_REASON[d.revoked_reason] || 'مقفولة') : 'نشطة'}</Badge>
              </div>
              <div className="list-sub mono tiny">{String(d.device_fingerprint || '').slice(0, 20)}…</div>
              <div className="list-sub">{fmtDate(d.created_at)}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-title mb8">الحساب</div>
        <div className="kv"><span className="k">الاسم</span><span className="v">{me.user.name}</span></div>
        <div className="kv"><span className="k">البريد</span><span className="v mono tiny">{me.user.email}</span></div>
        <div className="kv"><span className="k">رقم الموبايل</span><span className="v" style={{ fontWeight: 400 }}>
          <PhoneEditor testid="account-phone" value={me.user.phone}
            onSave={async (phone) => {
              try {
                await api('/api/auth/me/phone', { method: 'PUT', body: { phone } });
                if (onRefresh) await onRefresh();
                toast(phone ? 'تم حفظ رقم الموبايل' : 'تم شيل رقم الموبايل');
              } catch (e) { toast(e.message); }
            }} />
        </span></div>
        <p className="hint">الرقم بيظهر على العلامة المائية للملفات، وتقدر تدخل بيه بدل البريد.</p>
        <div className="kv"><span className="k">حالة الاشتراك</span><span className="v"><Badge tone={PAY_STATUS[me.user.payment_status].cls}>{PAY_STATUS[me.user.payment_status].label}</Badge></span></div>
        <div className="divider" />
        <div className="kv"><span className="k">التطبيق على الشاشة</span><span className="v" style={{ fontWeight: 400 }}>
          <InstallInline />
        </span></div>
        <div className="divider" />
        <button className="btn ghost block mb8" onClick={onLogout}><I.logout size={17} /> تسجيل الخروج من الجهاز ده</button>
        <button className="btn danger block" onClick={onLogoutAll}>خروج من كل الأجهزة</button>
      </div>
    </div>
  );
}

/* ============================== admin: payments ============================== */
function AdminPayments({ toast, onChanged }) {
  const [status, setStatus] = useState('pending');
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(0);
  const [note, setNote] = useState('');
  const [sel, setSel] = useState({});
  const [expiry, setExpiry] = useState('');
  const [proof, setProof] = useState(null);

  const load = useCallback(async () => {
    try { const d = await api(`/api/admin/payments?status=${status}`); setItems(d.items); }
    catch (e) { toast(e.message); }
  }, [status, toast]);
  useEffect(() => { load(); }, [load]);

  const selFor = (p) => (sel[p.id] !== undefined ? sel[p.id] : (p.subjects || []).map((x) => x.id));
  const toggleSel = (p, sid) => {
    const cur = selFor(p);
    setSel({ ...sel, [p.id]: cur.includes(sid) ? cur.filter((x) => x !== sid) : [...cur, sid] });
  };
  const act = async (id, action) => {
    setBusy(id);
    const p = (items || []).find((x) => x.id === id);
    const body = { admin_note: note };
    if (action === 'approve' && p) {
      body.subject_ids = selFor(p);
      if (expiry) body.expires_at = expiry;
    }
    try {
      await api(`/api/admin/payments/${id}/${action}`, { method: 'POST', body });
      setNote('');
      await load(); onChanged && onChanged();
      toast(action === 'approve' ? 'تم تأكيد الدفع وفتح المحتوى' : 'تم رفض الدفع');
    } catch (e) { toast(e.message); } finally { setBusy(0); }
  };

  const openProof = async (p) => {
    try {
      const res = await fetch(p.proof_url, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error('تعذر فتح الصورة');
      const blob = await res.blob();
      setProof({ url: URL.createObjectURL(blob), type: blob.type, name: p.member_name });
    } catch (e) { toast(e.message); }
  };

  return (
    <div>
      <div className="chips mb8">
        {[['pending', 'بانتظار المراجعة'], ['approved', 'مقبولة'], ['rejected', 'مرفوضة'], ['all', 'الكل']].map(([k, l]) => (
          <button key={k} className={`chip ${status === k ? 'active' : ''}`} onClick={() => setStatus(k)}>{l}</button>
        ))}
      </div>
      {items === null ? <div className="muted center">جار التحميل…</div> : null}
      {items && items.length === 0 ? <div className="card center muted">مفيش طلبات هنا.</div> : null}
      {items && items.map((p) => (
        <div className="card" key={p.id}>
          <div className="card-head">
            <div>
              <div className="card-title">{p.member_name}</div>
              <div className="muted tiny mono">{p.member_email}</div>
            </div>
            <Badge tone={p.status === 'pending' ? 'amber' : p.status === 'approved' ? 'green' : 'red'}>
              {p.status === 'pending' ? 'بانتظار' : p.status === 'approved' ? 'مقبول' : 'مرفوض'}
            </Badge>
          </div>
          <div className="kv"><span className="k">الطريقة</span><span className="v">{p.method_label || p.method_key}</span></div>
          <div className="kv"><span className="k">المبلغ</span><span className="v">{p.amount || '—'} جنيه</span></div>
          <div className="kv"><span className="k">رقم العملية</span><span className="v mono">{p.reference || '—'}</span></div>
          {p.note ? <div className="kv"><span className="k">ملاحظة العضو</span><span className="v" style={{ fontWeight: 400 }}>{p.note}</span></div> : null}
          <div className="kv"><span className="k">المواد المطلوبة</span><span className="v" style={{ fontWeight: 400 }}>
            {(p.subjects || []).length ? p.subjects.map((sb) => `${sb.label} (${sb.year_label})`).join(' · ') : 'مفيش اختيار'}
          </span></div>
          {p.status === 'pending' ? (
            <div className="mt8">
              <div className="muted tiny mb8">عدّل الاختيار لو التحويل مختلف:</div>
              <div className="flex wrap">
                {(p.all_subjects || []).map((sb) => {
                  const on = selFor(p).includes(sb.id);
                  return (
                    <button type="button" key={sb.id} className={`chip ${on ? 'active' : ''}`}
                      data-testid={`pick-${p.id}-${sb.id}`} onClick={() => toggleSel(p, sb.id)}>
                      {sb.label} · {sb.year_label}
                    </button>
                  );
                })}
              </div>
              <input className="input mt8" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} title="تاريخ انتهاء الصلاحية (اختياري)" />
            </div>
          ) : null}
          <div className="kv"><span className="k">التاريخ</span><span className="v">{fmtDate(p.created_at)}</span></div>
          {p.has_proof ? (
            <button className="btn soft sm mt8" onClick={() => openProof(p)}><I.img size={15} /> عرض إثبات التحويل</button>
          ) : null}
          {p.status === 'pending' ? (
            <div className="mt8">
              <input className="input mb8" placeholder="ملاحظة للمشرف (اختياري)" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="row">
                <button className="btn success" disabled={busy === p.id} onClick={() => act(p.id, 'approve')}><I.check size={16} /> تأكيد الدفع</button>
                <button className="btn danger" disabled={busy === p.id} onClick={() => act(p.id, 'reject')}><I.x size={16} /> رفض</button>
              </div>
            </div>
          ) : p.admin_note ? <p className="hint">ملاحظة: {p.admin_note}</p> : null}
        </div>
      ))}
      {proof ? (
        <div className="modal" onClick={() => { URL.revokeObjectURL(proof.url); setProof(null); }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div className="card-title">إثبات التحويل · {proof.name}</div>
              <button className="icon-btn close-btn" onClick={() => { URL.revokeObjectURL(proof.url); setProof(null); }}><I.x size={18} /></button>
            </div>
            {proof.type.startsWith('image/')
              ? <img src={proof.url} alt="proof" />
              : <a className="btn" href={proof.url} target="_blank" rel="noreferrer">افتح الملف</a>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ============================== admin: members ============================== */
function AdminMembers({ toast }) {
  const [items, setItems] = useState(null);
  const [years, setYears] = useState([]);
  const load = useCallback(async () => {
    try {
      const [d, y] = await Promise.all([api('/api/admin/members'), api('/api/admin/years')]);
      setItems(d.items); setYears(y.items);
    } catch (e) { toast(e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const setYear = async (m, yearId) => {
    try {
      await api(`/api/admin/members/${m.id}/year`, { method: 'POST', body: { year_id: yearId || null } });
      await load();
      const y = years.find((x) => String(x.id) === String(yearId));
      toast(y ? `سنة ${m.name} بقت ${y.label}` : `${m.name} بيشوف كل السنوات`);
    } catch (e) { toast(e.message); }
  };

  const toggle = async (m) => {
    const next = m.status === 'active' ? 'suspended' : 'active';
    try {
      const r = await api(`/api/admin/members/${m.id}/status`, { method: 'POST', body: { status: next } });
      await load();
      toast(next === 'suspended' ? `تم إيقاف ${m.name}${r.revoked_sessions ? ` وقفل ${r.revoked_sessions} جلسة` : ''}` : `تم تنشيط ${m.name}`);
    } catch (e) { toast(e.message); }
  };

  return (
    <div>
      {items === null ? <div className="muted center">جار التحميل…</div> : null}
      {items && items.map((m) => (
        <div className="card" key={m.id}>
          <div className="card-head">
            <div>
              <div className="card-title">{m.name} {m.role === 'admin' ? <Badge tone="teal">مشرف</Badge> : null}</div>
              <div className="muted tiny mono">{m.email}</div>
            </div>
            <Badge tone={m.status === 'active' ? 'green' : 'red'}>{m.status === 'active' ? 'نشط' : 'موقوف'}</Badge>
          </div>
          <div className="kv"><span className="k">الاشتراك</span><span className="v"><Badge tone={PAY_STATUS[m.payment_status].cls}>{PAY_STATUS[m.payment_status].label}</Badge></span></div>
          <div className="kv"><span className="k">السنة الدراسية</span><span className="v" style={{ minWidth: 140 }}>
            <select className="input" style={{ padding: '6px 10px' }} data-testid={`member-year-${m.id}`} value={m.year_id || ''}
              onChange={(e) => setYear(m, e.target.value)}>
              <option value="">كل السنوات</option>
              {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
            </select>
          </span></div>
          <div className="kv"><span className="k">رقم الموبايل</span><span className="v" style={{ fontWeight: 400 }}>
            <PhoneEditor testid={`member-phone-${m.id}`} value={m.phone}
              onSave={async (phone) => {
                try { await api(`/api/admin/members/${m.id}/phone`, { method: 'POST', body: { phone } }); await load(); toast(phone ? 'تم حفظ رقم الموبايل' : 'تم شيل الرقم'); }
                catch (e) { toast(e.message); }
              }} />
          </span></div>
          <div className="kv"><span className="k">الجهاز النشط</span><span className="v">{m.active_device || 'مفيش جلسة'}</span></div>
          {m.active_fingerprint ? <div className="kv"><span className="k">بصمة الجهاز</span><span className="v mono tiny">{String(m.active_fingerprint).slice(0, 20)}…</span></div> : null}
          {m.active_last_seen ? <div className="kv"><span className="k">آخر نشاط</span><span className="v">{fmtDate(m.active_last_seen)}</span></div> : null}
          <div className="kv"><span className="k">عدد الأجهزة المتصلة</span><span className="v">{m.active_sessions}</span></div>
          <div className="kv"><span className="k">المواد المدفوعة</span><span className="v" style={{ fontWeight: 400 }}>
            <div className="flex wrap" style={{ justifyContent: 'flex-end' }}>
              {(m.entitlements || []).map((e) => (
                <button key={e.id} className="chip" data-testid={`ent-${m.id}-${e.id}`} title="إلغاء الصلاحية"
                  onClick={async () => {
                    try { await api(`/api/admin/members/${m.id}/entitlements/${e.id}`, { method: 'DELETE' }); await load(); toast('تم إلغاء الصلاحية'); }
                    catch (er) { toast(er.message); }
                  }}>
                  {e.scope === 'all' ? 'كل المواد' : e.scope === 'year' ? `كل مواد ${e.year}` : e.subject}
                  {e.expires_at ? ` · ${e.expires_at}` : ''} ✕
                </button>
              ))}
              <select className="input" style={{ padding: '6px 10px', maxWidth: 170 }} data-testid={`ent-add-${m.id}`} value=""
                onChange={async (ev) => {
                  if (!ev.target.value) return;
                  try { await api(`/api/admin/members/${m.id}/entitlements`, { method: 'POST', body: { scope: 'subject', subject_id: ev.target.value } }); await load(); toast('تمت إضافة المادة'); }
                  catch (er) { toast(er.message); }
                }}>
                <option value="">+ مادة مدفوعة</option>
                {(years || []).flatMap((y) => y.subjects.map((sb) => <option key={sb.id} value={sb.id}>{y.label} · {sb.label}</option>))}
              </select>
            </div>
          </span></div>
          <div className="kv"><span className="k">صلاحيات امتحانات</span><span className="v">
            <div className="flex wrap" style={{ justifyContent: 'flex-end' }}>
              {(m.exam_grants || []).map((g) => (
                <button key={g.year_id} className="chip" title="إلغاء الصلاحية"
                  data-testid={`grant-${m.id}-${g.year_id}`}
                  onClick={async () => {
                    try { await api(`/api/admin/members/${m.id}/grants/${g.year_id}`, { method: 'DELETE' }); await load(); toast('تم إلغاء الصلاحية'); }
                    catch (e) { toast(e.message); }
                  }}>{g.label} ✕</button>
              ))}
              <select className="input" style={{ padding: '6px 10px', maxWidth: 150 }} data-testid={`grant-add-${m.id}`}
                value="" onChange={async (e) => {
                  if (!e.target.value) return;
                  try { await api(`/api/admin/members/${m.id}/grants`, { method: 'POST', body: { year_id: e.target.value } }); await load(); toast('تمت إضافة الصلاحية'); }
                  catch (e2) { toast(e2.message); }
                }}>
                <option value="">+ صلاحية سنة</option>
                {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
              </select>
            </div>
          </span></div>
          {m.role !== 'admin' ? (
            <div className="mt8">
              <button data-testid={`member-toggle-${m.id}`} className={`btn block ${m.status === 'active' ? 'danger' : 'success'}`} onClick={() => toggle(m)}>
                {m.status === 'active' ? 'إيقاف العضو' : 'تنشيط العضو'}
              </button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/* ============================== admin: content ============================== */
function AdminContent({ toast }) {
  const [items, setItems] = useState(null);
  const [years, setYears] = useState([]);
  const [kind, setKind] = useState('pdf');
  const [form, setForm] = useState({ title: '', description: '', url: '', year_id: '', subject_id: '', subject_label: '' });
  const [section, setSection] = useState('library');
  const [sensitive, setSensitive] = useState(false);
  const [file, setFile] = useState(null);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [c, y] = await Promise.all([api('/api/admin/content'), api('/api/admin/years')]);
      setItems(c.items);
      setYears(y.items.filter((x) => x.active));
      setForm((f) => ({ ...f, year_id: f.year_id || (y.items.find((x) => x.active) || {}).id || '' }));
    } catch (e) { toast(e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const subjects = useMemo(() => {
    const y = years.find((x) => String(x.id) === String(form.year_id));
    return (y && y.subjects.filter((sb) => sb.active)) || [];
  }, [years, form.year_id]);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const fd = new FormData();
      fd.append('title', form.title); fd.append('description', form.description); fd.append('kind', kind);
      fd.append('year_id', form.year_id);
      fd.append('section', section);
      fd.append('sensitive', sensitive ? '1' : '0');
      if (form.subject_id) fd.append('subject_id', form.subject_id);
      if (form.subject_label.trim()) fd.append('subject_label', form.subject_label.trim());
      if (kind === 'link') fd.append('url', form.url);
      if (kind === 'pages') {
        files.forEach((f) => fd.append('files', f));
        await api('/api/admin/pages', { method: 'POST', form: fd });
      } else {
        if (kind !== 'link' && file) fd.append('file', file);
        await api('/api/admin/content', { method: 'POST', form: fd });
      }
      setForm({ title: '', description: '', url: '', year_id: form.year_id, subject_id: '', subject_label: '' });
      setFile(null); setFiles([]); setSensitive(false);
      await load(); toast('تم رفع المحتوى');
    } catch (e2) { toast(e2.message); } finally { setBusy(false); }
  };

  const del = async (item) => {
    if (!window.confirm(`حذف «${item.title}»؟`)) return;
    try { await api(`/api/admin/content/${item.id}`, { method: 'DELETE' }); await load(); toast('تم الحذف'); }
    catch (e) { toast(e.message); }
  };

  return (
    <div>
      <div className="card">
        <div className="card-title mb8">إضافة محتوى</div>
        <form onSubmit={submit}>
          <Field label="القسم">
            <div className="chips">
              <button type="button" data-testid="up-section-library" className={`chip ${section === 'library' ? 'active' : ''}`} onClick={() => setSection('library')}>المكتبة (لكل الأعضاء)</button>
              <button type="button" data-testid="up-section-exams" className={`chip ${section === 'exams' ? 'active' : ''}`} onClick={() => setSection('exams')}>امتحانات (لسنة معيّنة)</button>
            </div>
          </Field>
          <Field label="النوع">
            <div className="chips">
              {[['pages', 'صور متعددة (امتحان)'], ['pdf', 'PDF'], ['video', 'فيديو'], ['audio', 'تسجيل صوتي'], ['image', 'صورة'], ['link', 'رابط']].map(([k, l]) => (
                <button type="button" key={k} data-testid={`kind-${k}`} className={`chip ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>{l}</button>
              ))}
            </div>
          </Field>
          <div className="row">
            <Field label="السنة الدراسية">
              <select className="input" data-testid="up-year" value={form.year_id}
                onChange={(e) => setForm({ ...form, year_id: e.target.value, subject_id: '' })} required>
                <option value="">اختار السنة</option>
                {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
              </select>
            </Field>
            <Field label="المادة (اختياري)">
              <select className="input" data-testid="up-subject" value={form.subject_id}
                onChange={(e) => setForm({ ...form, subject_id: e.target.value })}>
                <option value="">بدون مادة</option>
                {subjects.map((sb) => <option key={sb.id} value={sb.id}>{sb.label}</option>)}
              </select>
            </Field>
          </div>
          <label className="flex mb8" style={{ gap: 8 }}>
            <input type="checkbox" data-testid="up-sensitive" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />
            <span className="tiny">ملف حساس: يتعمله علامة مائية باسم العضو (الامتحانات بتتعلم تلقائيًا)</span>
          </label>
          <Field label="أو أضف مادة جديدة" hint="تتضاف تحت السنة المختارة">
            <input className="input" value={form.subject_label} onChange={(e) => setForm({ ...form, subject_label: e.target.value })}
              placeholder="مثال: التأهيل الرئوي" />
          </Field>
          <Field label="العنوان">
            <input className="input" data-testid="up-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required placeholder="مثال: تمارين الرقبة - الأسبوع ٢" />
          </Field>
          <Field label="وصف قصير (اختياري)">
            <textarea className="input" data-testid="up-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          {kind === 'link' ? (
            <Field label="الرابط">
              <input className="input" dir="ltr" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://…" />
            </Field>
          ) : kind === 'pages' ? (
            <Field label="صور الصفحات" hint="اختار صور الامتحان بالترتيب — أول صورة = صفحة ١">
              <label className={`file-drop ${files.length ? 'has-file' : ''}`} style={{ display: 'block' }}>
                {files.length ? `تم اختيار ${files.length} صورة` : 'اضغط لاختيار صور الصفحات'}
                <input type="file" accept="image/*" multiple data-testid="up-files" style={{ display: 'none' }}
                  onChange={(e) => setFiles(Array.from(e.target.files || []))} />
              </label>
              {files.length ? <div className="hint">{files.map((f) => f.name).join(' · ')}</div> : null}
            </Field>
          ) : (
            <Field label="الملف" hint="PDF أو صورة أو فيديو أو تسجيل صوتي — حتى 80 ميجا">
              <label className={`file-drop ${file ? 'has-file' : ''}`} style={{ display: 'block' }}>
                {file ? `تم اختيار: ${file.name} (${bytes(file.size)})` : 'اضغط لاختيار ملف'}
                <input type="file" data-testid="up-file" style={{ display: 'none' }} onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
              </label>
            </Field>
          )}
          <button className="btn block" data-testid="up-submit" disabled={busy}><I.upload size={17} /> {busy ? 'جار الرفع…' : 'رفع'}</button>
        </form>
      </div>
      <div className="card">
        <div className="card-title mb8">المحتوى المنشور ({items ? items.length : '…'})</div>
        {items && items.length === 0 ? <p className="muted">مفيش محتوى بعد.</p> : null}
        {items && items.map((it) => {
          const Icon = KIND_ICON[it.kind] || I.book;
          return (
            <div className="list-row" key={it.id}>
              <div className={`type-ico ${it.kind}`} style={{ width: 40, height: 40, borderRadius: 11 }}><Icon size={19} /></div>
              <div className="list-main">
                <div className="list-name">{it.title}</div>
                <div className="list-sub">{it.section === 'exams' ? 'امتحانات · ' : ''}{it.year ? `${it.year.label} · ` : ''}{it.subject ? `${it.subject.label} · ` : ''}{KIND_LABEL[it.kind]}{it.page_count ? ` · ${it.page_count} صفحات` : it.size_bytes ? ` · ${bytes(it.size_bytes)}` : ''} · {it.uploader || '—'}</div>
              </div>
              <div className="list-actions">
                {it.section === 'exams' || it.sensitive ? <Badge tone="amber">علامة مائية</Badge> : null}
                <button className="btn soft sm" title="تبديل العلامة المائية"
                  data-testid={`sensitive-${it.id}`}
                  onClick={async () => {
                    try { await api(`/api/admin/content/${it.id}/sensitive`, { method: 'POST', body: { sensitive: !it.sensitive } }); await load(); toast(!it.sensitive ? 'بقى ملف حساس' : 'شيلنا العلامة المائية'); }
                    catch (e) { toast(e.message); }
                  }}><I.lock size={15} /></button>
                <button className="btn danger sm" onClick={() => del(it)}><I.trash size={15} /></button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================== admin: devices ============================== */
function AdminDevices({ toast }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api('/api/admin/devices').then(setData).catch((e) => toast(e.message));
  }, [toast]);
  return (
    <div>
      <div className="card">
        <div className="card-head"><div className="card-title">الأجهزة المتصلة الآن</div><Badge tone="green">{data ? data.active.length : '…'}</Badge></div>
        {data && data.active.length === 0 ? <p className="muted">مفيش أجهزة متصلة.</p> : null}
        {data && data.active.map((d) => (
          <div className="list-row" key={d.id}>
            <div className="list-main">
              <div className="list-name"><span className="dot-live" />{d.name} <span className="muted tiny">({d.role === 'admin' ? 'مشرف' : 'عضو'})</span></div>
              <div className="list-sub">{d.device_label}</div>
              <div className="list-sub mono tiny">{String(d.device_fingerprint || '').slice(0, 24)}… · {d.ip}</div>
              <div className="list-sub">آخر نشاط: {fmtDate(d.last_seen_at)}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="card">
        <div className="card-title mb8">جلسات اتقفلت مؤخرًا</div>
        {data && data.recently_revoked.length === 0 ? <p className="muted">مفيش.</p> : null}
        {data && data.recently_revoked.map((d) => (
          <div className="list-row" key={d.id}>
            <div className="list-main">
              <div className="list-name">{d.name}</div>
              <div className="list-sub">{d.device_label}</div>
              <div className="list-sub">{fmtDate(d.revoked_at)}</div>
            </div>
            <Badge tone="red">{REVOKE_REASON[d.revoked_reason] || d.revoked_reason}</Badge>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================== admin: settings ============================== */
function AdminYears({ toast }) {
  const [years, setYears] = useState(null);
  const [newYear, setNewYear] = useState('');
  const [drafts, setDrafts] = useState({});

  const load = useCallback(async () => {
    try { const d = await api('/api/admin/years'); setYears(d.items); } catch (e) { toast(e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const patchYear = (id, field, value) => setYears((prev) => prev.map((y) => (y.id === id ? { ...y, [field]: value } : y)));
  const patchSubject = (yid, sid, field, value) => setYears((prev) => prev.map((y) => (y.id === yid
    ? { ...y, subjects: y.subjects.map((sb) => (sb.id === sid ? { ...sb, [field]: value } : sb)) } : y)));

  const saveYear = async (y) => {
    try {
      await api(`/api/admin/years/${y.id}`, { method: 'PUT', body: { label: y.label, active: !!y.active, sort_order: Number(y.sort_order) || 0 } });
      await load(); toast(`تم حفظ ${y.label}`);
    } catch (e) { toast(e.message); }
  };
  const addYear = async (e) => {
    e.preventDefault();
    try { await api('/api/admin/years', { method: 'POST', body: { label: newYear } }); setNewYear(''); await load(); toast('تمت إضافة السنة'); }
    catch (e2) { toast(e2.message); }
  };
  const delYear = async (y) => {
    if (!window.confirm(`حذف «${y.label}»؟`)) return;
    try { await api(`/api/admin/years/${y.id}`, { method: 'DELETE' }); await load(); toast('تم الحذف'); }
    catch (e) { toast(e.message); }
  };
  const addSubject = async (y) => {
    const label = String(drafts[y.id] || '').trim();
    if (!label) return;
    try {
      await api('/api/admin/subjects', { method: 'POST', body: { year_id: y.id, label } });
      setDrafts({ ...drafts, [y.id]: '' }); await load(); toast('تمت إضافة المادة');
    } catch (e) { toast(e.message); }
  };
  const saveSubject = async (y, sb) => {
    try {
      await api(`/api/admin/subjects/${sb.id}`, { method: 'PUT', body: { label: sb.label, active: !!sb.active, price: sb.price } });
      await load(); toast('تم الحفظ');
    } catch (e) { toast(e.message); }
  };
  const delSubject = async (y, sb) => {
    if (!window.confirm(`حذف مادة «${sb.label}»؟`)) return;
    try { await api(`/api/admin/subjects/${sb.id}`, { method: 'DELETE' }); await load(); toast('تم الحذف'); }
    catch (e) { toast(e.message); }
  };

  if (!years) return <div className="muted center">جار التحميل…</div>;

  return (
    <div>
      <div className="card">
        <div className="card-head"><div className="card-title">السنوات الدراسية</div><Badge tone="teal">{years.filter((y) => y.active).length} مفعّلة</Badge></div>
        <p className="hint" style={{ marginTop: 0 }}>السنوات بيانات مش ثابتة في الكود: أضف سنة تحضيرية أو غيّر الأسماء وقت ما تحب. القفل مش بيرجع أي محتوى أو عضو لسنة مقفولة.</p>
        {years.map((y) => (
          <div className="pay-method-editor" key={y.id} data-testid={`year-editor-${y.id}`}>
            <div className="pay-method-top">
              <span className="pay-method-label">{y.label}</span>
              <Badge tone="grey">{y.content_count} محتوى · {y.member_count} عضو</Badge>
              <label className="switch">
                <input type="checkbox" checked={!!y.active} onChange={(e) => patchYear(y.id, 'active', e.target.checked)} />
                <span>{y.active ? 'مفعّلة' : 'مقفولة'}</span>
              </label>
            </div>
            <div className="row">
              <input className="input" value={y.label} onChange={(e) => patchYear(y.id, 'label', e.target.value)} aria-label="اسم السنة" />
              <button className="btn sm" onClick={() => saveYear(y)}>حفظ</button>
              <button className="btn danger sm" onClick={() => delYear(y)}><I.trash size={15} /></button>
            </div>
            <div className="mt8">
              <div className="muted tiny mb8">المواد</div>
              {y.subjects.length === 0 ? <div className="hint">مفيش مواد بعد.</div> : null}
              {y.subjects.map((sb) => (
                <div className="flex wrap mb8" key={sb.id}>
                  <input className="input" style={{ flex: 2 }} value={sb.label} onChange={(e) => patchSubject(y.id, sb.id, 'label', e.target.value)} aria-label="اسم المادة" />
                  <input className="input" style={{ flex: '0 0 90px' }} type="number" min="0" placeholder="السعر" value={sb.price == null ? '' : sb.price}
                    onChange={(e) => patchSubject(y.id, sb.id, 'price', e.target.value === '' ? null : Number(e.target.value))} aria-label="السعر" />
                  <label className="switch"><input type="checkbox" checked={!!sb.active} onChange={(e) => patchSubject(y.id, sb.id, 'active', e.target.checked)} /><span>{sb.active ? 'مفعّلة' : 'مقفولة'}</span></label>
                  <button className="btn sm" onClick={() => saveSubject(y, sb)}>حفظ</button>
                  <button className="btn danger sm" onClick={() => delSubject(y, sb)}><I.trash size={15} /></button>
                </div>
              ))}
              <div className="row mt8">
                <input className="input" placeholder="أضف مادة" value={drafts[y.id] || ''} onChange={(e) => setDrafts({ ...drafts, [y.id]: e.target.value })} />
                <button className="btn soft sm" onClick={() => addSubject(y)}><I.plus size={15} /> إضافة</button>
              </div>
            </div>
          </div>
        ))}
        <div className="divider" />
        <form onSubmit={addYear} className="row">
          <input className="input" data-testid="new-year" placeholder="سنة جديدة (مثال: سنة تحضيرية)" value={newYear} onChange={(e) => setNewYear(e.target.value)} required />
          <button className="btn" data-testid="add-year"><I.plus size={16} /> إضافة سنة</button>
        </form>
      </div>
    </div>
  );
}

function AdminSettings({ toast }) {
  const [methods, setMethods] = useState(null);
  const [notes, setNotes] = useState(null);
  const [newM, setNewM] = useState({ label: '', kind: 'wallet', value: '', note: '' });
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async () => {
    try {
      const [m, st] = await Promise.all([api('/api/admin/payment-methods'), api('/api/admin/settings')]);
      setMethods(m.items); setNotes(st);
    } catch (e) { toast(e.message); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const patch = (key, field, value) => setMethods((prev) => prev.map((x) => (x.key === key ? { ...x, [field]: value } : x)));

  const saveMethod = async (mt) => {
    setBusyKey(mt.key);
    try {
      await api(`/api/admin/payment-methods/${mt.key}`, { method: 'PUT', body: { label: mt.label, value: mt.value, note: mt.note || '', kind: mt.kind, active: !!mt.active } });
      await load(); toast(`تم حفظ ${mt.label}`);
    } catch (e) { toast(e.message); } finally { setBusyKey(''); }
  };
  const addMethod = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/payment-methods', { method: 'POST', body: newM });
      setNewM({ label: '', kind: 'wallet', value: '', note: '' });
      await load(); toast('تمت إضافة طريقة الدفع');
    } catch (e2) { toast(e2.message); }
  };
  const delMethod = async (mt) => {
    if (!window.confirm(`حذف طريقة «${mt.label}»؟`)) return;
    try { await api(`/api/admin/payment-methods/${mt.key}`, { method: 'DELETE' }); await load(); toast('تم الحذف'); }
    catch (e) { toast(e.message); }
  };
  const saveNotes = async (e) => {
    e.preventDefault();
    try { await api('/api/admin/settings', { method: 'PUT', body: notes }); toast('تم الحفظ'); }
    catch (e2) { toast(e2.message); }
  };

  if (!methods || !notes) return <div className="muted center">جار التحميل…</div>;

  return (
    <div>
      <div className="card">
        <div className="card-head">
          <div className="card-title">طرق الدفع</div>
          <Badge tone="teal">{methods.filter((m) => m.active).length} مفعّلة</Badge>
        </div>
        <p className="hint" style={{ marginTop: 0 }}>الأعضاء بيشوفوا الطرق المفعّلة بس. أي تعديل هنا بيظهر لهم فورًا.</p>
        {methods.map((mt) => (
          <div className="pay-method-editor" key={mt.key} data-testid={`method-editor-${mt.key}`}>
            <div className="pay-method-top">
              <span className="pay-method-label">{mt.label}</span>
              {mt.is_default ? <Badge tone="grey">افتراضي</Badge> : null}
              <label className="switch">
                <input type="checkbox" checked={!!mt.active} onChange={(e) => patch(mt.key, 'active', e.target.checked)} />
                <span>{mt.active ? 'مفعّلة' : 'مقفولة'}</span>
              </label>
            </div>
            <div className="row">
              <input className="input" value={mt.label} onChange={(e) => patch(mt.key, 'label', e.target.value)} aria-label="الاسم" />
              <input className="input mono" dir="ltr" value={mt.value} onChange={(e) => patch(mt.key, 'value', e.target.value)} aria-label="الرابط أو الرقم" />
            </div>
            <div className="row mt8">
              <input className="input" value={mt.note || ''} onChange={(e) => patch(mt.key, 'note', e.target.value)} placeholder="ملاحظة تظهر للعضو (اختياري)" />
              <button className="btn sm" disabled={busyKey === mt.key} onClick={() => saveMethod(mt)}>حفظ</button>
              <button className="btn danger sm" onClick={() => delMethod(mt)}><I.trash size={15} /></button>
            </div>
          </div>
        ))}
        <div className="divider" />
        <div className="card-title mb8">إضافة طريقة دفع</div>
        <form onSubmit={addMethod}>
          <div className="row">
            <input className="input" data-testid="new-method-label" placeholder="الاسم (مثال: فوري)" value={newM.label} onChange={(e) => setNewM({ ...newM, label: e.target.value })} required />
            <input className="input mono" data-testid="new-method-value" dir="ltr" placeholder="الرابط أو رقم المحفظة" value={newM.value} onChange={(e) => setNewM({ ...newM, value: e.target.value })} required />
          </div>
          <div className="row mt8">
            <select className="input" value={newM.kind} onChange={(e) => setNewM({ ...newM, kind: e.target.value })}>
              <option value="wallet">محفظة موبايل</option>
              <option value="link">رابط دفع</option>
            </select>
            <button className="btn" data-testid="add-method">إضافة</button>
          </div>
        </form>
      </div>

      <div className="card">
        <div className="card-title mb8">العلامة المائية</div>
        <p className="hint" style={{ marginTop: 0 }}>
          لما تكون شغالة، أي امتحان وأي ملف معلّم كـ«حساس» بيتعمله علامة باسم العضو ورقمه والتاريخ وقت العرض.
          الملف الأصلي على السيرفر ما بيتغيرش.
        </p>
        <label className="switch" style={{ marginBottom: 10 }}>
          <input type="checkbox" data-testid="watermark-toggle" checked={notes.watermark_enabled !== false}
            onChange={(e) => setNotes({ ...notes, watermark_enabled: e.target.checked })} />
          <span>{notes.watermark_enabled !== false ? 'شغالة' : 'مقفولة'}</span>
        </label>
        <button className="btn block" data-testid="save-watermark" onClick={async () => {
          try { await api('/api/admin/settings', { method: 'PUT', body: { watermark_enabled: notes.watermark_enabled !== false } }); toast('تم حفظ الإعداد'); }
          catch (e) { toast(e.message); }
        }}>حفظ الإعداد</button>
      </div>

      <form className="card" onSubmit={saveNotes}>
        <div className="card-title mb8">نصوص تظهر للأعضاء</div>
        <Field label="قيمة الاشتراك">
          <input className="input" value={notes.amount_note || ''} onChange={(e) => setNotes({ ...notes, amount_note: e.target.value })} />
        </Field>
        <Field label="ملاحظة تواصل">
          <input className="input" value={notes.contact_note || ''} onChange={(e) => setNotes({ ...notes, contact_note: e.target.value })} />
        </Field>
        <button className="btn block">حفظ النصوص</button>
      </form>
    </div>
  );
}

/* ============================== app shell ============================== */
function Shell({ me, onRefresh, onLogout, onLogoutAll, toast }) {
  const isAdmin = me.user.role === 'admin';
  const [tab, setTab] = useState(isAdmin ? 'payments' : 'library');
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let alive = true;
    const tick = () => api('/api/admin/overview')
      .then((d) => { if (alive) setPendingCount(d.pending_payments); })
      .catch(() => {});
    tick();
    const id = setInterval(tick, 20000);
    return () => { alive = false; clearInterval(id); };
  }, [isAdmin, tab]);

  const tabs = isAdmin
    ? [['payments', 'المدفوعات', I.wallet], ['members', 'الأعضاء', I.users], ['content', 'المحتوى', I.upload], ['years', 'السنوات', I.layers], ['devices', 'الأجهزة', I.device], ['settings', 'الإعدادات', I.gear]]
    : [['library', 'المكتبة', I.book], ['pay', 'الاشتراك', I.card], ['account', 'حسابي', I.user]];

  return (
    <div className={`shell ${isAdmin ? 'wide' : ''}`}>
      <header className="topbar">
        <div className="topbar-row">
          <div className="brand">
            <div className="brand-mark"><I.book size={20} /></div>
            <div className="brand-text">
              <div className="brand-title">{isAdmin ? 'لوحة المشرف' : 'مكتبة العلاج الطبيعي'}</div>
              <div className="brand-sub">{isAdmin ? `${me.user.name} · مشرف` : PAY_STATUS[me.user.payment_status].label}</div>
            </div>
          </div>
          <div className="spacer" />
          <span className="device-chip" title={me.session.device_label}>
            <span className="dot" /><span className="device-text">{shortDevice(me.session.device_label)}</span>
          </span>
        </div>
      </header>
      <main className="main">
        {!isAdmin ? <InstallBanner /> : null}
        {isAdmin && tab === 'payments' ? <AdminPayments toast={toast} onChanged={onRefresh} /> : null}
        {isAdmin && tab === 'members' ? <AdminMembers toast={toast} /> : null}
        {isAdmin && tab === 'content' ? <AdminContent toast={toast} /> : null}
        {isAdmin && tab === 'years' ? <AdminYears toast={toast} /> : null}
        {isAdmin && tab === 'devices' ? <AdminDevices toast={toast} /> : null}
        {isAdmin && tab === 'settings' ? <AdminSettings toast={toast} /> : null}

        {!isAdmin && tab === 'library' ? <LibraryView me={me} refresh={onRefresh} toast={toast} /> : null}
        {!isAdmin && tab === 'pay' ? (
          <div>
            <SubscribeView me={me} onSubmitted={async () => { await onRefresh(); toast('تم رفع طلب الدفع، في انتظار مراجعة المشرف'); }} toast={toast} />
          </div>
        ) : null}
        {!isAdmin && tab === 'account' ? <AccountView me={me} onLogout={onLogout} onLogoutAll={onLogoutAll} toast={toast} onRefresh={onRefresh} /> : null}
      </main>
      <nav className="nav">
        <div className="nav-inner">
          {tabs.map(([k, label, Icon]) => (
            <button key={k} data-testid={`nav-${k}`} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
              <Icon size={21} />
              <span>{label}</span>
              {k === 'payments' && pendingCount > 0 ? <span className="nav-dot" /> : null}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

/* ============================== root ============================== */
const THEMES = ['editorial', 'soft', 'dark'];
const queryTheme = (() => {
  try {
    const t = new URLSearchParams(window.location.search).get('theme');
    return THEMES.includes(t) ? t : 'dark';
  } catch { return 'dark'; }
})();

function App() {
  const [me, setMe] = useState(null);
  const [booting, setBooting] = useState(true);
  const [kicked, setKicked] = useState(null);
  const [toastText, setToastState] = useState('');
  const toastTimer = React.useRef(null);

  const toast = useCallback((text) => {
    setToastState(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastState(''), 2600);
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) { setMe(null); setBooting(false); return null; }
    try {
      const data = await api('/api/auth/me');
      setMe(data); setKicked(null); setBooting(false);
      return data;
    } catch (e) {
      setBooting(false);
      if (e.status === 401 && e.payload && (e.payload.code === 'session_revoked' || e.payload.code === 'bad_token' || e.payload.code === 'no_token')) {
        saveToken('');
        setMe(null);
        setKicked({ reason: (e.payload && e.payload.reason) || 'unknown', code: e.payload.code });
      } else if (e.status === 403 && e.payload && e.payload.code === 'account_suspended') {
        saveToken(''); setMe(null);
        setKicked({ reason: 'suspended', code: 'account_suspended' });
      }
      return null;
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // poll the server so a kicked device notices immediately
  useEffect(() => {
    if (!me) return undefined;
    const id = setInterval(() => { refresh(); }, 12000);
    return () => clearInterval(id);
  }, [me, refresh]);

  useEffect(() => {
    document.body.classList.remove('theme-editorial', 'theme-soft', 'theme-dark');
    document.body.classList.add(`theme-${queryTheme}`);
  }, []);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
    }
  }, []);

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    saveToken(''); setMe(null);
  };
  const logoutAll = async () => {
    try { await api('/api/auth/logout-all', { method: 'POST' }); } catch { /* ignore */ }
    saveToken(''); setMe(null);
  };

  if (booting) return <div className="boot">جار التحميل…</div>;

  return (
    <>
      {!me ? (
        <>
          {kicked ? (
            <div className="auth-wrap" style={{ justifyContent: 'flex-start', paddingTop: 40 }}>
              <div className="card" data-testid="kicked-card">
                <div className="lock-badge" style={{ color: '#b3261e', background: '#fdecea' }}><I.device size={26} /></div>
                <div className="card-title center">اتقفلت الجلسة</div>
                <p className="muted center">
                  {kicked.code === 'account_suspended'
                    ? 'الحساب موقوف من المشرف. كلم العيادة لو في مشكلة.'
                    : 'تم تسجيل الدخول لنفس الحساب من جهاز تاني، فالجلسة على الجهاز ده اتقفلت تلقائيًا من السيرفر.'}
                </p>
                <button className="btn block mt8" onClick={() => { setKicked(null); }}>دخول تاني</button>
              </div>
            </div>
          ) : null}
          {!kicked ? <AuthScreen onDone={() => { setKicked(null); refresh(); }} /> : null}
        </>
      ) : (
        <Shell me={me} onRefresh={refresh} onLogout={logout} onLogoutAll={logoutAll} toast={toast} />
      )}
      <Toast text={toastText} />
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
