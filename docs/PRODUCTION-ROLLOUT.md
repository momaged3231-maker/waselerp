# 🚀 WaselERP — Production Rollout Runbook

> **قرار المالك 2026-12-05 (التصريح المنفصل الذي كانت تنتظره كل البوابات):**
> API سحابي (VPS/Render) · قاعدة Supabase قائمة **بتصريح WIPE صريح على كل البيانات** · قاعدة فاضية تمامًا (schema + seed أساسي فقط، بلا ديمو وبلا بيانات).
> هذا المستند هو سير التنفيذ. **الرموز والروابط السرية لا تُلصق في أي شات أو commit** — كل ما يتعلق بها يُنفَّذ محليًا على جهاز المالك.

---

## 0) بوابة الأمان — إلزامية قبل أول دخول حقيقي

| # | البند | متى |
|---|---|---|
| 1 | **تغيير `admin/admin123` فورًا** بعد أول دخول (كلمة السر هذه منشورة في الريبو) | بعد أول تسجيل دخول |
| 2 | إنشاء مستخدمين حقيقيين بأدوار صحيحة (كاشير/محاسب/أمين مخزن) — **لا يعمل أحد على admin** | قبل التشغيل الفعلي |
| 3 | `FRONTEND_URL` مضبوط على رابط Vercel (CORS) | عند نشر الـAPI |
| 4 | **نسخة احتياطية فورية** (`/admin/backup` ← JSON كامل) بعد إدخال بيانات التأسيس | بعد المرحلة 4 |
| 5 | لا يُنشر `DATABASE_URL` في أي ملف/شات/commit — يُضبط كمتغير بيئة في لوحة الاستضافة فقط | دائمًا |
| 6 | TD-48 مغلق (رمز قديم revoked + audit نضيف) — أي رمز جديد يُستخدم من لوحة المالك مباشرة | ✓ تم |

---

## 1) تجهيز قاعدة الإنتاج — من جهاز المالك (15 دقيقة)

> الرابط السري يُضبط كمتغير بيئة **محليًا** فقط. جرّب أولًا أن الرابط **بدون `?sslmode=`** (مصدر أعطال معروف — انظر AGENTS.md §7).

```powershell
$env:DATABASE_URL = "postgresql://...pooler.supabase.com:6543/postgres"   # بدون sslmode
powershell -File tools\prod\prod-setup.ps1          # تفاعلي: يطبع ملخص القاعدة ويطلب كتابة WIPE
# أو بلا تفاعل (بعد مراجعة الملخص):
powershell -File tools\prod\prod-setup.ps1 -ConfirmWipe
```

**السكربت ينفّذ بالترتيب:** ملخص أمان (عدد الجداول وأكبر الجداول قبل المسح) ← `wipe-db.js --yes` (DROP SCHEMA) ← `migrate-all.js` (schema + كل الترحيلات + سجل migrations) ← `seed.ts` (admin + فرع + خزينة + شجرة الحسابات + mappings) ← `seed-reference.js` (محافظات + بنوك/ألوان/مقاسات + ربط خزائن) ← **تحقق حرفي**.

**المخرج المتوقع في خطوة التحقق (أرقام مرجعية):**
```
tables: 101+   users: 1 (admin)   branches: 1   gl_accounts: 50+
gl_mappings: كامل   cash_accounts: 1   warehouses: 1   tax_categories: 3
invoices: 0   parties: 0   items: 0    ← قاعدة فاضية كما قرر المالك
```
أي «SEED FAILED» = توقف وراجع رسالة الخطأ — لا تتابع النشر.

---

## 2) نشر الـAPI سحابيًا — اختَر مسارًا

### 2أ) Render (الأسرع — Docker جاهز في الريبو)
1. Render Dashboard ← **New ← Blueprint** ← اختر الريبو (يقرأ `render.yaml`).
2. عند الطلب أدخل السرّين: `DATABASE_URL` (بدون sslmode) و `FRONTEND_URL` = رابط Vercel.
3. Deploy ← انتظر البناء ← سجّل الرابط العام (مثال `https://wasel-api-xxxx.onrender.com`).

### 2ب) VPS (تحكم كامل — PM2 جاهز)
```bash
git clone <repo> && cd waselerp-main
docker build -t wasel-api . && docker run -d --name wasel-api -p 4000:4000 \
  -e DATABASE_URL="postgresql://..." -e FRONTEND_URL="https://web-xxx.vercel.app" wasel-api
# أو بدون Docker:
npm ci --prefix apps/api && npm run api:build
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
```
> VPS يفضَّل مع نقطة دخول HTTPS (Caddy/Nginx) أمام البورت 4000 إن كانت الواجهة على دومين حقيقي.

### متغيرات البيئة المطلوبة للـAPI
| المتغير | القيمة | ملاحظة |
|---|---|---|
| `DATABASE_URL` | رابط Supabase pooler | **بدون `?sslmode=`** |
| `FRONTEND_URL` | رابط Vercel | يضبط CORS (بدونه CORS يفتح للجميع `origin:true`) |
| `PORT` | 4000 | افتراضي |
| `DB_POOL_MAX` | `2` | pooler وضع المعاملات — لا ترفعه (كل اتصال ياخد اتصال pooler حقيقي) |
| `JWT_SECRET` | سر طويل عشوائي | **لازم** — التوكنات موقّعة بيه |
| `PLATFORM_ADMIN_USERNAME` | `superadmin` | مدير المنصة (اختياري — افتراضي `superadmin`) |
| `PLATFORM_ADMIN_PASSWORD` | كلمة مرور قوية | **ينشئ مدير المنصة عند أول إقلاع** لو `platform_users` كانت فاضية — غيّرها بعد أول دخول |
| `REGISTER_LIMIT_PER_HOUR` | `10` | عدد محاولات التسجيل الذاتي في الساعة لكل IP (فرملة على الباب العام) |

> **Multi-tenancy (2026-12-09):** الـAPI ينشئ مخطط `platform` (السجلّ المركزي) عند الإقلاع
> تلقائيًا ويسجّل `public` كالشركة الافتراضية (كود الدخول `MAIN`). لا يحتاج أي إعداد إضافي.
> لو الـDB user لا يملك صلاحية `CREATE SCHEMA` (بعض الخطط المدفوعة) يشتغل الـAPI لكن
> تسجيل الدخول بالشركة يفشل — سجّل الدخول كـ `superadmin` بعد ضبط الصلاحيات.
> **التسجيل الذاتي (2026-12-09):** الـAPI يبني مخطط `tenant_template` (قالب الشركات) عند
> أول إقلاع — وهذا يحتاج نفس صلاحية `CREATE SCHEMA`. لو كانت الصلاحية ناقصة، التسجيل
> يرجع رسالة عربية واضحة والباقي يعمل كالمعتاد.
> التفاصيل: `docs/MULTI-TENANT.md`.

---

## 3) نشر الواجهة — Vercel (مشروع `web` موجود)

1. Vercel ← Project **web** ← Settings ← Environment Variables ← أضف:
   `NEXT_PUBLIC_API_BASE = https://<api-host>/api` ← **إعادة Build**.
   > أهم خطوة: بدونها الواجهة تحلّ الـAPI على نفس دومينها ويفشل كل طلب (Failed to fetch).
2. نشر: `vercel --prod` (أو Deploy من اللوحة). يبني static export من `apps/web/out`.
3. بعد النشر: افتح الموقع ← يجب أن تظهر شاشة الدخول وتعمل (`admin` مؤقتًا).

---

## 4) أول تشغيل حقيقي (30 دقيقة)

1. دخول admin ← **غيّر كلمة السر فورًا** (الإعدادات ← المستخدمون).
2. أنشئ المستخدمين الحقيقيين بأدوارهم (لا أحد يعمل على admin).
3. **التحقق السريع:** /accounting ← ميزان المراجعة = **صفر** · /definitions ← التبويبات تفتح.
4. **نسخة احتياطية أولى:** /admin/backup ← تنزيل JSON (حالة القاعدة الافتتاحية النظيفة).
5. **إدخال التأسيس** ← نفّذ **`docs/PRACTICAL-GUIDE.html`** من أوله: بيانات الشركة ← رأس المال (سند قبض على 3101) ← الأصول ← أرصدة أول المدة (/tools) ← بضاعة أول المدة (إذن افتتاحي) ← التكويد ← ميزان = 0 بعد كل مرحلة.
6. نسخة احتياطية **ثانية** بعد إدخال التأسيس.

---

## 5) بعد الإطلاق

- **Print Agent** على جهاز الكاشير: `apps/print-agent` ← يشير إلى رابط الـAPI السحابي + توكن الوكيل (راجع `apps/print-agent/README.md`).
- **فترات العمل والورديات:** فعّل السياسات المناسبة من /settings (RequireCashierShift) حسب طريقة العمل.
- **GAP-04/05 (ETA/ZATCA):** الفواتير تعمل محليًا (XML+QR+توقيع) — ربط بوابة الهيئة لاحقًا ببيانات اعتماد رسمية (لا يحجب الإطلاق).
- **النسخ الاحتياطي الدوري:** /admin/backup أسبوعيًا كحد أدنى + قبل أي إغلاق شهري.
- **الإقفال الشهري:** /accounting/periods — للمدير فقط (E6: فحص مسبق 6 فحوص + قيد متوازن).

## الممنوعات (ثابتة)
- ❌ `tools/pg/wipe-db.js` على أي قاعدة إنتاج إلا بقرار مالك مكتوب جديد (هذه المرة تصريحه موثق أعلاه).
- ❌ لصق أي رمز/رابط سرّي في الشات أو الـcommits.
- ❌ تعديل `posting.ts` — الترحيل يمشي عبره حصريًا (قاعدة TD-69).
- ❌ تشغيل ديمو (`tools/demo-*.js`) على الإنتاج — القاعدة قررت المالك: فاضية.

---

## 6) سجل التنفيذ الفعلي — 2026-12-05

**قاعدة الإنتاج:** Supabase `lkrywkixijclebyjxxoo` عبر `aws-1-eu-west-2.pooler.supabase.com:5432` (الرابط المباشر `db.…supabase.co` كان موقوف DNS). نُفّذ `tools/prod/prod-setup.ps1 -ConfirmWipe` بتصريح المالك: مسح → 150 جدولًا → كل الترحيلات → seed → seed-reference. التحقق: `users 1 · branches 1 · gl_accounts 58 · gl_mappings 46 · invoices/parties/items = 0 · admin YES`. كدة قاعدة فاضية كما قرر المالك. ✅

**الـAPI فعلًا على Vercel (مش Render):** مشروع Vercel `waselerp` — Root `apps/api` · NestJS preset · نفس الريبو `momaged3231-maker/waselerp` · الفرع `main` → `https://waselerp.vercel.app/api`. متغيراته: `DATABASE_URL` (رابط الـpooler الجديد) · `DB_POOL_MAX=5` · `JWT_SECRET` · `FRONTEND_URL=https://web-two-alpha-85.vercel.app`. ملفات Render في الريبو (`Dockerfile`/`render.yaml`/`ecosystem.config.cjs`) تظل بديلًا جاهزًا لو احتجنا ترحيلًا.

**حادثة الدخول «Internal server error» — تشخيص وإصلاح نهائي (مؤثّق بالأرقام):**
- الواجهة `web` كانت تكلّم `https://waselerp.vercel.app/api` (متغير `NEXT_PUBLIC_API_BASE` مخبوز في `page-*.js` و`layout-*.js`) — **العنوان كان صحيحًا**، والمشكلة في الـAPI: `/api/auth/login` بيرجع 500.
- **السبب الحقيقي من اللوجات (region `fra1`):** `Error: getaddrinfo ENOTFOUND base` من `pg-pool` ← `pg-connection-string.parse('base')` بيحوّل أي نص عاري إلى `{host:'base', database:'base'}`. يعني الـfunction استلمت `DATABASE_URL = "base"` حرفيًا — متغير قديم بباسورد مات + إضافة `vercel env add` عبر stdin بوّظت القيمة (حسّاسة type).
- **الإصلاح الحاسم:** عبر **Vercel REST API** (`GET/DELETE/POST /v9/projects/waselerp/env`): حذف المتغيرين القدامى (`sensitive/production` + `encrypted/preview`) وإضافة واحد `type=plain` للـ`production` و`preview` مع التحقق الحرفي: `host=aws-1-eu-west-2.pooler.supabase.com · port=5432 · user=postgres.lkry… · passLen=16`، وضبط `FRONTEND_URL=https://web-two-alpha-85.vercel.app` ← ثم `vercel redeploy https://waselerp.vercel.app`.
- **إثبات التشغيل النهائي (بـOrigin المتصفح الحقيقي):** `LOGIN 201 + accessToken` · `ACAO=https://web-two-alpha-85.vercel.app` · `trial-balance 200 balanced=true 0/0` · `warehouses 200` · `settings 200 (87 مفتاحًا)` · `accounts 200`.
- **درسَان مستقبليان:** (1) أي Reset لكلمة سر قاعدة البيانات لازم يتتبعه تحديث `DATABASE_URL` فورًا. (2) **ما تضيفوش connection strings بـ`vercel env add` عبر stdin** — استخدموا REST API مع `type=plain` وتحققوا من الـhost المقروء بعد الإضافة.

**حادثة ثانية: «Internal server error» داخل شاشة الإعدادات بعد الدخول الناجح:**
- اللوجات: `(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15` على `/api/admin/settings` و`/api/treasury/accounts` و`/api/settings/features` وغيرها — الرابط كان على **المنفذ 5432 (session mode: 15 عميل كحد أقصى)**، وكل lambda على Vercel بيفتح `pg.Pool` مستقل → استنفاد فوري لمLOAD صفحة بعت عشرات الطلبات بالتوازي.
- **الإصلاح:** `DATABASE_URL` على **المنفذ 6543 (transaction mode)** + `DB_POOL_MAX=2` (عبر REST API، `plain`) ← `vercel redeploy`.
- **التحقق:** الدخول 201 · `20 طلبًا متوازيًا → 20/200` (صفر 500) · CORS سليم · ميزان 0/0.
- **قاعدة النشر:** على Vercel serverless استخدموا **transaction pooler (6543)** دائمًا، مش session mode (5432). الـsession mode مكانه التهيئة المحلية/الـmigrations فقط.

> ⚠️ أمنيًا: كلمة سر القاعدة والـVercel token اكتبوا في سجل المحادثة — بعد الاستقرار لازم يعملوا **Rotate** من لوحتي Supabase وVercel، ويُحدَّث `DATABASE_URL` في مشروع `waselerp`.

### مزامنة `apps/api/.env` مع الإنتاج

كلمة سر القاعدة تغيّرت على Supabase (الProduction يستعمل كلمة السر الجديدة، بينما
ملف `apps/api/.env` المحلي كان على القديمة — فأي تشغيل محلي بدون تجاوز
`DATABASE_URL` كان يفشل بـ `password authentication failed`). الأداة:

```bash
node tools/sync-env.js     # ينسخ DATABASE_URL من مشروع Vercel إلى apps/api/.env
```

> بعد أي **Rotate** لكلمة سر القاعدة: شغّل الأداة ← `node tools/pg/migrate-all.js postgres`
> للتأكد من الاتصال ← أعد نشر الـAPI (أو `vercel redeploy`).

