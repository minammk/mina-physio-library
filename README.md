# مكتبة العلاج الطبيعي — تطبيق عضوية ومحتوى

Prototype of a membership + content app for a physical-therapy practice: accounts (one device at a time), a
content library (PDF / image / video / audio / link), a manual payment gate with admin approval, and an admin
panel. Arabic RTL, installable PWA (Android + iPhone home screen, no app store).

**Stack:** Node 22 + Express + SQLite (better-sqlite3) + React 19 (bundled with esbuild, served by Express).
One process, one container, no external services.

---

## تشغيل سريع / Quick start

```bash
cd /downloads/ptapp
npm install          # already installed in this workspace
npm start            # builds the front end, seeds the database, serves on http://localhost:3000
```

العلامة المائية بتستخدم `sharp` (رسم النص العربي عبر librsvg) و`pdf-lib`. على السيرفر لازم يكون فيه خط عربي
مثبّت (`fonts-noto-core` في صورة Docker) عشان النص يطلع موصول صح.

`npm start` = `npm run build && node server/index.js`. Open **http://localhost:3000**.

### Admin login (from env, created on first start)

```
admin@mina-physio.local  /  Admin@12345
```

Override with `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `SESSION_SECRET`, `PORT`, `DATA_DIR`
(see `.env.example`). Change the password and `SESSION_SECRET` before any real use.

### Demo members (seeded, password pattern `<Name>@12345`)

| email | حالة الاشتراك | الغرض |
|---|---|---|
| `sara@demo.local` | approved | عضو مفعّل يشوف المكتبة |
| `ahmed@demo.local` | pending | عنده طلب دفع بانتظار المراجعة |
| `mona@demo.local` | unpaid | عضو جديد مقفول |
| `youssef@demo.local` | approved + suspended | حساب موقوف |

### Other commands

```bash
npm run serve        # run the server without rebuilding the front end
npm run seed:reset   # wipe data/ and re-seed
npm run test:api     # 83 API assertions (needs the server running)
npm run test:auth    # 35 checks for sign-in by email or mobile (needs the server running)
npm run test:pwa     # 40 checks for installability, service worker and the install button
npm run test:e2e     # headless Chrome walkthrough -> screenshots/
npm run test:smoke   # small curl proof of the 403 gate
```

Docker: `docker compose up --build` (data in the `app-data` volume).

---

## ما تم بناؤه / What is in it

### 1. حساب واحد، جهاز واحد في نفس الوقت
- Passwords hashed with scrypt (per-user salt, constant-time compare).
- Server-issued **signed tokens** (HMAC-SHA256 over a JSON payload) that point at a **session row in SQLite**.
  The token proves the server issued it; the session row decides whether it still works. A validly signed token
  whose row is revoked is rejected (`401 session_revoked`), which is what makes the kick a server decision.
- Signing in on a second device creates the new session and immediately revokes every other live session
  (`revoked_reason = new_device`). Device fingerprint + label + IP + user agent are stored per session.
- The client polls `/api/auth/me` every 12s, so the kicked device notices within seconds without touching
  anything and shows "اتقفلت الجلسة". File requests and API calls from that device are already refused.
- `حسابي` shows the active device (label, fingerprint, session start, last activity) and every other session
  with why it was closed.

### 1ب. الدخول بالبريد أو بالموبايل
- حقل واحد في شاشة الدخول بياخد البريد أو رقم الموبايل. الرقم بيتوحّد على شكل واحد
  (`+20 100 123 4567` و `0020…` و `0100-123-4567` والأرقام العربية كلها بتبقى `01001234567`)،
  فالعضو يقدر يكتبه بأي طريقة.
- الموبايل اختياري وقت التسجيل. عضو من غير رقم بيدخل بالبريد بس.
- الرقم ما ينفعش يكون على حسابين: التسجيل أو التعديل بيرجع `409 phone_taken` برسالة واضحة.
- العضو بيضيف أو يغيّر أو يشيل رقمه من «حسابي»، والمشرف من كارت العضو في لوحة «الأعضاء».
  الرقم المحفوظ هو اللي بيظهر على العلامة المائية.
- كلمة المرور وقاعدة الجهاز الواحد زي ما هي: الدخول بالرقم بيعمل جلسة جديدة ويقفل القديمة من السيرفر.

### 2. المكتبة مقسّمة بالسنوات + قسم امتحانات
- السنوات بيانات في قاعدة البيانات (سنة أولى..خامسة، لكل سنة موادها)، والمشرف يضيف سنة تحضيرية أو يعدّل الأسماء من تبويب «السنوات». سنة فيها محتوى أو أعضاء مينفعش تتحذف.
- كل عنصر محتوى له سنة ومادة اختيارية، والعضو يفلتر بالسنوات والمواد.
- **المحتوى العادي مفتوح لكل الأعضاء في كل السنوات.**
- **الامتحانات بتترفع كصور متعددة**: الامتحان الواحد = عنصر واحد فيه كذا صورة (صفحات) بترتيب الرفع، وبتتفتح في عارض فيه التالي/السابق، تكبير بإصبعين (pinch) وتحريك، ومفيش رابط ثابت للملف: كل صفحة بتتحمّل بطلب منفصل بتوكن العضو وبتتحول لـblob في الصفحة.
- **الامتحانات قسم منفصل داخل كل سنة** ومقيّد: العضو يشوف امتحانات سنته بس، إلا لو المشرف إداله صلاحية سنة تانية (صلاحية لكل عضو ولسنة، بتتضاف وبتتشال من كارت العضو وبتتسجل في الـaudit). السيرفر بيرفض (`403 exam_year_forbidden`) أي محاولة توصل لملف امتحان سنة مش مسموحة، سواء من القائمة أو من رابط الملف مباشرة.

### 3. العلامة المائية
- الأساس بقى الصور (الامتحانات صور صفحات)، وPDF مدعوم كمان.
- وقت عرض الامتحانات وأي ملف المشرف معلّمه «حساس»، السيرفر بيعمل نسخة موسومة باسم العضو ورقمه، ولو مفيش رقم على الحساب بيستخدم بريده، على PDF (شريط أسفل كل صفحة + علامة قطرية) وعلى الصور (نفس الشريط). الملف الأصلي على السيرفر ما بيتغيرش، والنسخ الموسومة بتتكاش في `data/watermarked` وبتتنضف كل 7 أيام.
- فيه مفتاح عام في الإعدادات (شغال افتراضيًا) وعلم «حساس» لكل ملف من صفحة المحتوى.
- الحد الحقيقي: الويب مش بيمنع سكرين شوت من نظام التشغيل. العلامة بتخلي أي تسريب قابل للتتبع، لكن منع التصوير نفسه محتاج تطبيق native (FLAG_SECURE على أندرويد؛ iOS مفيش فيه منع، بس كشف وتعتيم).

### 2. مكتبة محتوى
- Admin uploads PDF, image, video, **audio** or a link. Files are stored outside the web root with random
  names; the original name and MIME type are kept in the database.
- All approved members see the same library, filtered by type, with an inline viewer: image, video, audio
  player, PDF open, external link. Media is fetched with the session token and rendered from a blob URL.
- Other admins can be added (role `admin`) and they upload/delete too.

### 3. بوابة الدفع (manual, no gateway)
- A member can register and sign in, but `/api/content`, and every `/api/content/:id/file` request returns
  **403 `payment_required`** until `payment_status = approved`.
- Payment methods are **data, not code**: the admin panel manages a list (`payment_methods` table) — InstaPay
  link plus Vodafone Cash / Orange Cash / Etisalat Cash / WE Pay wallets are seeded, and the admin can add,
  edit, deactivate or delete any of them. The member sees only the active ones, picks one, transfers, then
  submits proof (screenshot and/or reference number). Each payment row stores `method_key` + a label snapshot.
- Admin approves or rejects from the panel; approval flips the member to `approved` and unlocks content
  instantly. Rejection carries a note back to the member.

### 4. لوحة المشرف
Pending/approved/rejected payments with the uploaded proof, members list with payment state, status and the
device they are on, activate/suspend (suspend revokes their sessions), content upload/delete, payment-method
editor, live device list plus recently revoked sessions, and an audit trail table.

### 5. التثبيت كتطبيق / Install as an app (PWA)
- **مانيفست** (`web/manifest.webmanifest`): الاسم، الاسم المختصر، `display: standalone` (يعني يفتح من غير شريط
  المتصفح)، `theme_color` و`background_color` بلون الواجهة الغامق `#080f0f`، وأيقونات 192 و512 عادية
  و192 و512 maskable (اللي أندرويد بيقصّها بشكل الجهاز).
- **Service worker** (`web/sw.js`): بيخزّن قشرة التطبيق (الصفحة، الـJS، الـCSS، المانيفست، الأيقونات) فالتطبيق
  بيفتح من غير نت، وطلبات `/api/` دايمًا من الشبكة (مفيش بيانات عضو قديمة بتتخزن).
- **زرار «ثبّت التطبيق»** جوه التطبيق: على أندرويد/كروم بيستخدم `beforeinstallprompt` ويفتح نافذة التثبيت
  بتاعة المتصفح. على سفاري (آيفون) الزر بيعرض خطوات عربية: المشاركة ← «إضافة إلى الشاشة الرئيسية» ← «إضافة».
  البانر بيظهر مرة وله زر إغلاق (بيتخزن في المتصفح)، و«حسابي» فيه مدخل دائم للتثبيت.
- **الآيفون**: `apple-touch-icon` 180 و512، `apple-mobile-web-app-capable`، شريط حالة `black-translucent`،
  وصور إقلاع غامقة بقياسات الآيفون الشائعة (`splash-*.png`) عشان مفيش وميض أبيض عند الفتح،
  و`safe-area-inset` على الشريط العلوي والشريط السفلي والمحتوى عشان مفيش حاجة تحت النوتش أو شريط الهوم.
- الفحص: `npm run test:pwa` — 40 فحص (مانيفست، مقاسات الأيقونات من البايتات، service worker،
  ظهور زرار التثبيت ونداء `prompt()`، الإغلاق الدائم، خطوات سفاري على UA آيفون، وفتح التطبيق بدون نت).

`manifest.webmanifest` (Arabic, RTL, standalone, maskable icons) + service worker caching the app shell, so
"Add to Home Screen" gives an app icon on Android and iPhone. Code is a normal React SPA + REST API, so it can
be wrapped later with Capacitor/TWA without touching the server.

---

## بنية المشروع / Layout

```
server/
  index.js          Express app, security headers, static hosting, error handling
  db.js             SQLite schema (users, sessions, content, payments, payment_methods, settings, audit)
  security.js       scrypt hashing, HMAC token sign/verify
  auth.js           session resolution, revocation helpers, device fingerprint capture
  routes-auth.js    register / login (email or mobile) / logout / me / me/phone
  phone.js          one canonical form for mobile numbers, used by sign-in and the watermark
  routes-member.js  library, file streaming with access check, payment submission
  routes-admin.js   payments, members, content, devices, payment methods, settings, audit
  seed.js           admin from env, demo members, sample library
web/
  app.jsx           React app (auth, library, payment, account, admin panel)
  styles.css        RTL design system
  manifest.webmanifest, sw.js, icons, apple-touch-icon, splash-*.png
scripts/
  e2e.mjs           headless-Chrome walkthrough that produces screenshots/
  api-test.mjs      83 API assertions
  watermark-proof.cjs  renders the watermark cases as images
  pwa-test.mjs      40 installability checks (manifest, icons, SW, install prompt, iOS steps)
  gen-ios-assets.mjs  regenerates the iOS icon and launch images
tests/api-test.sh   curl proof of the 403 gate
tests/auth-test.mjs 35 checks for sign-in by email or mobile
seed-assets/        sample PDF, image, video, audio
```

---

## الأمان / Security notes

Done: scrypt password hashing; signed tokens whose authority is the server-side session row; server-side
revocation on new device, suspend, logout; per-request authorization on files (no static file URLs);
uploads limited to 80 MB with an allow-list of MIME types and random stored names; path-traversal guard;
parameterised SQL everywhere; login throttling (8 failures / 10 min per email+IP); CSP and hardening headers;
suspended accounts blocked on every request.

Not done yet (needed before real users): HTTPS (terminate at Caddy/nginx), httpOnly cookies + CSRF tokens
instead of a token in localStorage, per-IP rate limits at the edge, malware scanning of uploads, password reset
by email, refresh-token rotation, audit retention policy, encrypted backups, and moving file storage to S3/R2
with signed URLs if the library grows.

## للنشر / Going live

1. **Hosting:** one small VPS (2 GB) with Docker Compose is enough for this load — `docker compose up -d`
   behind Caddy or nginx for TLS. Alternatives: Fly.io / Render / Railway with a persistent volume.
2. **Domain:** e.g. `app.<clinic-domain>` + a `CNAME`/A record, TLS by Caddy (automatic) or Let's Encrypt.
3. **Storage:** the SQLite file + `data/uploads` on a persistent volume now; switch to S3-compatible storage
   (Cloudflare R2 / Backblaze B2) when the library passes a few GB — the file route already centralises
   access checks, so only the read/write of the object changes.
4. **Backups:** nightly `sqlite3 .backup` + volume snapshot off the box.
5. **Apps:** TWA (Bubblewrap) for Android and the PWA for iPhone now; Capacitor wrapper later if push
   notifications or offline video are needed.
