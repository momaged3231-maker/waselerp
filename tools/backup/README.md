# النسخ الاحتياطي واستعادة مُثبتة (Backups)

النسخة الاحتياطية التي لم تُستعد ليست نسخة. هذا المجلد يحتوي الثلاثة معًا: النسخ، القائمة المرئية، وتجربة الاستعادة التي تُثبت أن النسخة تعمل.

```
tools/backup/
  backup.js         نسخة كاملة من القاعدة (كل المخططات: public + platform + tenant_*) + بيان أعداد السطور
  list.js           قائمة آخر النسخ (نجاح/فشل/الحجم/العمر) + فحص تقادم يرجع رمز فشل
  restore-drill.js  استعادة النسخة في قاعدة مؤقتة + فحص migrations + مقارنة أعداد السطور، ثم حذف القاعدة
  storage.js        تخزين: مجلد محلي أو bucket على Supabase Storage
  backup-test.js    إثبات كامل end-to-end (يُشغَّل في CI على كل PR)
```

## 1) النسخة

```bash
# كل المتغيرات تُقرأ من البيئة
export DATABASE_URL='postgresql://...'          # أو PGHOST/PGUSER/PGPASSWORD/PGDATABASE
export BACKUP_STORAGE=supabase                  # أو local (الافتراضي)
export SUPABASE_URL='https://<ref>.supabase.co'
export SUPABASE_SERVICE_ROLE_KEY='...'          # service role — لا anon
export BACKUP_BUCKET='wasel-backups'
export BACKUP_RETENTION=14                      # عدد النسخ المحفوظة

node tools/backup/backup.js --label nightly
```

ما يحدث بالترتيب:

1. يكتشف مخططات التطبيق (`public`, `platform`, وكل `tenant_*`)، ويتجاهل مخططات Supabase الداخلية (`auth`, `storage`, `realtime`, …).
2. يسجّل عدد سطور كل جدول في **بيان** (manifest) — هذا ما تقارنه تجربة الاستعادة.
3. `pg_dump` بصيغة custom مضغوطة، `--no-owner --no-privileges` — تُستعاد في أي قاعدة وأي مالك.
4. يرفع `<الاسم>.dump` و`<الاسم>.manifest.json` إلى التخزين **خارج الجهاز** الذي أنتج النسخة.
5. يطبّق سياسة الاحتفاظ (أحدث N نسخة، الافتراضي 14).
6. يسجّل النتيجة — نجاحًا أو فشلًا — في `platform.backup_runs`، فتظهر في القائمة وفي `GET /api/admin/backup/runs`.

آمن على قاعدة حية: `pg_dump` يأخذ snapshot واحدًا ولا يكتب شيئًا في المصدر.

**شرط الإصدار:** إصدار `pg_dump` لا بد أن يكون ≥ إصدار السيرفر (16 للسيرفر الحالي). لو كان أقدم يفشل السكربت برسالة واضحة بدلًا من إنتاج نسخة ناقصة.

## 2) القائمة والفحص

```bash
node tools/backup/list.js                 # جدول آخر النسخ
node tools/backup/list.js --check         # يرجع 1 لو آخر نسخة ناجحة أقدم من 30 ساعة أو آخر محاولة فاشلة
```

`--max-age-hours` يضبط حد التقادم. هذا هو ما يُربط بالمراقبة: فشل صامت في النسخ يظهر كفشل في الفحص.

## 3) تجربة الاستعادة (النصف الذي يُثبت أن النسخة تعمل)

```bash
export RESTORE_ADMIN_URL='postgresql://.../postgres'   # اتصال قادر على CREATE/DROP DATABASE
node tools/backup/restore-drill.js --backup 2026-12-28_01-00-00-nightly
```

1. ينشئ قاعدة مؤقتة `wasel_drill_<وقت>` (لا يلمس قاعدة الإنتاج).
2. `pg_restore` للنسخة داخلها — أي خطأ = فشل.
3. يتأكد أن كل المخططات رجعت.
4. يشغّل `tools/pg/migrate-all.js` على القاعدة المستعادة: يجب ألا يجد شيئًا جديدًا (سجل `schema_migrations` جاء مع النسخة). لو النسخة أقدم من الكود، يُظهر عدد الـ migrations التي طُبّقت أثناء التجربة.
5. يقارن عدد سطور كل جدول (456 جدولًا في القاعدة الحالية) ببيان النسخة — فرق واحد = فشل.
6. يحذف القاعدة المؤقتة (`--keep` يبقيها للتحقيق) ويسجّل النتيجة في `platform.backup_runs` كـ `restore_drill`.

## 4) الجدولة

`.github/workflows/backup.yml` يشغّل النسخة + تجربة الاستعادة يوميًا:

- `backup` كل يوم.
- `restore-drill` بعدها مباشرة — النسخة تُثبت في نفس التشغيل.
- فحص تقادم (`list.js --check`) يفشل التشغيل لو لم تُنتج نسخة ناجحة.

### مَن يوقظ التشغيل

| الطبقة | ماذا تفعل | لماذا |
|---|---|---|
| Vercel cron (`0 2 * * *`) | تنادي `GET /api/cron/backup` بالسر | مجدول آخر، على بنية أخرى — لا يسقط التشغيلات |
| `GET/POST /api/cron/backup` | تنادي GitHub `workflow_dispatch` | الـ dump نفسه يبقى في مكان واحد: على runner فيه `pg_dump` |
| `schedule: 0 2 * * *` في الـ workflow | النسخة الثانية (الحزام) | لو سقط Vercel، GitHub قد يشغّلها |
| `ops/backup-age-watchdog` (uptime.yml) | تنبيه لو أقدم نسخة أكبر من 30 ساعة | الحارس الأخير |

لماذا لا يأخذ الـ endpoint النسخة بنفسه: `pg_dump` ملف تنفيذي أصلي غير موجود في بيئة Vercel، والنسخة الكاملة (603 جدولًا عبر الـ pooler) تستغرق 4-6 دقائق مقابل حد 300 ثانية للدالة على خطة Hobby. أي نسخة مكتوبة بجافاسكربت ستكون أثرًا مختلفًا عن الذي تختبره تجربة الاستعادة — وهذا بالضبط الانفصال الذي يجب ألا يحدث.

**ماذا يتحقق منه الـ endpoint:** أن GitHub قبل الطلب، وأن التشغيل ظهر فعلًا (مع `?wait=30` يرجّع رقم التشغيل ورابطه وأحدث صف في `platform.backup_runs`). أما حجم النسخة وأعداد صفوف البيان وتأكيد الرفع بقائمة من الـ bucket وتسجيل التشغيل — فكلها تبقى داخل التشغيل نفسه، في `backup.js`، بلا تنفيذ ثانٍ.

الأسرار: `BACKUP_DISPATCH_TOKEN` (متغيّر بيئة على Vercel، ليس في المستودع) — توكن كلاسيكي بصلاحية `workflow`، لأن التوكنات المقيّدة (fine-grained) لا تعمل على هذا الحساب. بدونه يردّ الـ endpoint بـ 503 ولا يدّعي نجاحًا.

الأسرار المطلوبة في المستودع (Settings → Secrets and variables → Actions):

| السر | الغرض |
|---|---|
| `DATABASE_URL` | اتصال القاعدة الحية (نسخة للقراءة فقط) |
| `SUPABASE_URL` | مشروع التخزين |
| `SUPABASE_SERVICE_ROLE_KEY` | رفع النسخ إلى bucket |
| `BACKUP_BUCKET` | اسم الـ bucket (افتراضي `wasel-backups`) |
تجربة الاستعادة لا تحتاج اتصالًا بقاعدة الإنتاج: الـ workflow يبدأ حاوية `postgres:16` خاصة به ويستعيد فيها النسخة، فالتجربة لا تلمس بيانات حقيقية ولا تحتاج صلاحية إنشاء قواعد على Supabase (وهي غير متاحة أصلًا على الخطة المُدارة).

بدون `SUPABASE_*` يرفض الـ workflow العمل (لا سقوط صامت على artifacts بعمر 90 يومًا).

## 5) الاختبار

```bash
node tools/backup/backup-test.js
```

يُشغَّل في CI على كل PR: نسخة → استعادة → مطابقة أعداد → احتفاظ → فشل مقصود يظهر في القائمة.
