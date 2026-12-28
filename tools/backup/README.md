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

**شرط الإصدار:** إصدار `pg_dump` لا بد أن يطابق الإصدار الرئيسي للسيرفر تمامًا — لا أقدم (يرفض) ولا أحدث (يكتب إعدادات لا يفهمها السيرفر عند الاستعادة، مثل `transaction_timeout` من 17 على 16). الإنتاج الآن PostgreSQL **17**، وقاعدة CI على 16، فكل بيئة تثبّت عميلها: `PG_DUMP`/`PG_RESTORE` في الـ workflows.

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

`.github/workflows/backup.yml` يشغّل النسخة + تجربة الاستعادة يوميًا (02:00 UTC) عبر GitHub Actions:

- `backup` كل يوم.
- `restore-drill` بعدها مباشرة — النسخة تُثبت في نفس التشغيل.
- فحص تقادم (`list.js --check`) يفشل التشغيل لو لم تُنتج نسخة ناجحة.

الأسرار المطلوبة في المستودع (Settings → Secrets and variables → Actions):

| السر | الغرض |
|---|---|
| `DATABASE_URL` | اتصال القاعدة الحية (نسخة للقراءة فقط) |
| `SUPABASE_URL` | مشروع التخزين |
| `SUPABASE_SERVICE_ROLE_KEY` | رفع النسخ إلى bucket |
| `BACKUP_BUCKET` | اسم الـ bucket (افتراضي `wasel-backups`) |
تجربة الاستعادة لا تحتاج اتصالًا بقاعدة الإنتاج: الـ workflow يبدأ حاوية `postgres:16` خاصة به ويستعيد فيها النسخة، فالتجربة لا تلمس بيانات حقيقية ولا تحتاج صلاحية إنشاء قواعد على Supabase (وهي غير متاحة أصلًا على الخطة المُدارة).

بدون `SUPABASE_*` يرفض الـ workflow العمل (لا سقوط صامت على artifacts بعمر 90 يومًا).

## 5) كيف يظهر الفشل

- أي خطأ في أي خطوة (غياب الأسرار، مفتاح تخزين خاطئ، فشل النسخ، فشل الاستعادة، تقادم النسخة) = تشغيل أحمر.
- وفوق الأحمر: خطوة أخيرة `if: failure()` تفتح Issue بعنوان «فشل النسخة الاحتياطية — Backup workflow» وتُسنِده إلى مالك المستودع (أو تضيف تعليقًا على Issue مفتوح)، فيصل إشعار إلى بريده. التشغيل الأحمر وحده لا يراه أحد في الرابعة صباحًا.
- سجل `platform.backup_runs` و`GET /api/admin/backup/health` يظهران آخر نسخة ناجحة وعمرها، و`list.js --check` يفشل لو تجاوزت الحد.

**تحذير معروف:** جيت‌هاب يعطّل الـ workflows المجدولة تلقائيًا بعد 60 يومًا بلا نشاط في المستودع. لو توقفت النسخ بلا أي تشغيل أحمر، هذا هو السبب المرجَّح، ويُعاد تفعيله من تبويب Actions.

## 6) الاختبار

```bash
node tools/backup/backup-test.js
```

يُشغَّل في CI على كل PR: نسخة → استعادة → مطابقة أعداد → احتفاظ → فشل مقصود يظهر في القائمة.
