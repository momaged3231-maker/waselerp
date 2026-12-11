# تحليل إخفاقات Playwright — المرحلة 1 (DAA-06)

**الطلب:** استخراج أسباب الفشل، تصنيفها، مراجعة G1–G10 (خصوصًا G7)، إعادة التشغيل، وملخص Passed/Failed/Skipped — دون حذف أو تعطيل اختبار، ودون تعديل كود المنتج لإسكاته.

## 1) أسباب الفشل والتصنيف

| التصنيف | العيب | الدليل | الحل |
|---|---|---|---|
| **Test Environment** | قاعدة الاختبار PGlite ماتت بـSIGTERM بعد 2h؛ الـAPI أعاد `500 Internal server error` على `/auth/login` | `error-context`: "Internal server error" على شاشة الدخول؛ `fetch /auth/login` → 500؛ المنفذ 5450 DOWN | قاعدة نظيفة جديدة (5451) + migrate/seed |
| **Test Environment** | السيرفر الثابت (منفذ 3000) مات بـSIGTERM أثناء التشغيل | `page.goto net::ERR_ABORTED`، ثم `3000 DOWN` | إعادة تشغيل `tools/web-serve.js` |
| **Test Bug** | `signIn` حقن جلسة بـtoken وهمي `e2e-token`؛ أي endpoint غير مُغشّى يعيد 401 فـ`apiFetch` يُسقط الجلسة ويعيد إلى `/login` | لقطات `error-context` كلها تُظهر شاشة الدخول رغم حقن الجلسة | `helpers.injectSession` الآن يحقن **token حقيقيًا** من الـAPI المحلي |
| **Test Bug** | `gaps-g1-g10.spec.ts:57` استدعى `signIn(page)` **بلا `await`** فتُسجَّل routes قبل اكتمال الدخول | `page.goto ERR_ABORTED` داخل `helpers.ts:25` | أُضيف `await` |
| **Test Bug** | G5/G7 أكّدا `captured.method` / `captured.exception` فور النقر قبل وصول الـPOST غير المتزامن | `TypeError: Cannot read properties of undefined (reading 'name'/'reason')` | `await expect.poll(() => captured.*).toBeTruthy()` |
| **Test Bug** | أنماط route دقيقة بلا `**` فلم تُطابق الطلب الفعلي | نفس الـTypeError بعد الإصلاح | توسيع النمط بـ`**` |
| **Test Bug** | اختبار «خطأ المنصة ظاهر» سجّل route عامًا بعد المحدد فطغى عليه (Playwright: الأحدث يفوز) | واجهة تعرض 0 شركة بلا رسالة خطأ | ترتيب الطريقين معكوس + تعليق يشرح الأولوية |
| **Missing Configuration** | الـAPI المحلي بُدئ بدون `PLATFORM_ADMIN_*` ⇒ لا مستخدم منصة ⇒ A4 وR2 فشلا | `platform login` → 401 قبل الإصلاح، 201 بعده | إعادة تشغيل API بـ`PLATFORM_ADMIN_USERNAME/PASSWORD` |

**Product Bug: صفر.** لم يُغيّر أي كود منتج لإسكات اختبار؛ الإصلاحات كلها في `tests/` فقط. كود المنتج (`sales.slice.ts`, `purchase-match.slice.ts`) بقي كما هو في `141fae0`.

## 2) مراجعة G1–G10 وG7 تحديدًا
- **G7 (استثناء مطابقة المشتريات)** فشل بـ`captured.exception.reason` undefined — ليس خللًا في مسار الاستثناء نفسه: `page.on('request')` أكّد أن `POST /api/purchases/invoices/9/exception` يُرسل فعليًا بالسبب «فرق سعر». العيب كان انتظارًا مفقودًا + نمط route. بعد الإصلاح: **G7 ناجح** في كل تشغيل.
- G1–G10 الآن **10/10** (`pw-gaps-final.log`), من ضمنها G7.

## 3) إعادة التشغيل والنتائج النهائية
| التشغيل | النتيجة |
|---|---|
| `npx playwright test --grep-invert mirror --workers=4` | **84 passed · 0 failed · 3 flaky · 0 skipped** (خرج 0) |
| `npx playwright test tests/mirror --workers=1` | **17 passed · 0 failed · 1 flaky · 4 skipped** (خرج 0) |
| G1–G10 وحدها | **10 passed** |
| `npm test` (قاعدة نظيفة) | **607/607** |
| `tools/daa-phase1-test.js` | **30/30** |
| `tools/daa-06-race-test.js` | المسارات الثلاثة + 6 تكرارات متوازية + مطابقة GRNI = 0.00 |

**الإجمالي: 101 passed · 0 failed · 4 flaky (نجحت في المحاولة الثانية) · 4 skipped (اختبارات مشروطة موجودة سلفًا).**
لا حذف ولا تعطيل لأي اختبار؛ الـ4 skipped مشروطة في الكود الأصلي (مثل تجربة الكاميرا غير المدعومة).

## 4) الحالات الأربع Flaky — تفصيل ومعالجة
| الاختبار | رسالة المحاولة الأولى | التصنيف | السبب الجذري | الإصلاح | إثبات الاستقرار |
|---|---|---|---|---|---|
| `gaps G5: shipping method + rate` | `expect(received).toBeTruthy()` — `captured.rate` undefined | Test Bug | تأكيد قبل وصول POST غير المتزامن | `await expect.poll(() => captured.rate)` | `--repeat-each=3 --workers=4` → **9/9** (مع G8 وإلغاء الفاتورة) |
| `gaps G8: treasury transfer` | `received value must be a non-null object` — `captured.transfer` undefined | Test Bug | نفس السبب | `await expect.poll(() => captured.transfer)` | نفس الإثبات **9/9** |
| `invoices-screen: cancel invoice` | `toEqual` — `captured.cancel` undefined؛ وفي تشغيل الضغط `test login failed: 401` وعدم ظهور نافذة التأكيد | Test Bug | تأكيد قبل الـPOST + تسجيل دخول متزامن مع 4 workers + غياب انتظار النافذة | `expect.poll` + إعادة محاولة واحدة للدخول + `toBeVisible()` قبل النص | **9/9** في ضغط 3×/4 workers |
| `mirror A1 — login form` | `getByText('لوحة المعلومات')` غير مرئي خلال 20s | Test Bug / Timeout | مهلة انتظار لوحة المعلومات ضيقة تحت حمل الـAPI | رفع المهلة إلى 30s في `loginViaUI` | `--repeat-each=3 --workers=1` → **3/3** |

**الخلاصة:** الأربع حالات كانت **instability في أدوات الاختبار** (توقيت/جلسة/ضغط)، لا خللًا محاسبيًا ولا Product Bug. بعد إصلاحها، إعادة التشغيل المكثفة (3 تكرارات لكل اختبار) خضراء بالكامل — لا حذف ولا تعطيل لأي اختبار.

## 5) الملاحظة المنهجية
الاختبارات «الخضراء» لا تعني وحدها سلامة محاسبية — لذلك بقيت أدلة DAA-06 (سباق الاتجاهين، GRNI = 0.00، لا رابط على محضر معكوس) هي معيار الاعتماد، والـPlaywright مجرد regression للتأكد أن الإصلاح لم يكسر الشاشات.

