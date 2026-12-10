# تقرير إضافي — DAA-06: سباق إنشاء رابط الفاتورة مع عكس المحضر

**الطلب:** إثبات أو نفي ثغرة التزامن التي أثارها المراجع قبل الاعتماد النهائي. **لا تغيير كود قبل الإثبات** — نُفِّذ الاختبار أولًا على الكود قبل الإصلاح الإضافي.

## 1) التحليل قبل الاختبار (دليل الكود)
| المسار | القفل | فحص حالة المحضر | الحكم قبل الاختبار |
|---|---|---|---|
| صريح `receiptLinks` (`sales.slice.ts:1250`) | `FOR UPDATE` على **صف السطر** فقط (`prl.line_id`) | `status === 5` فقط — والعكس يضبط `posting_status = 3` لا `status = 5` | ثغرة محتملة |
| FIFO (`sales.slice.ts:1294`) | **لا قفل** | `pr.status <> 5` فقط | ثغرة محتملة |
| استثناء المطابقة (`purchase-match.slice.ts:166`) | **لا قفل** | لا فحص حالة إطلاقًا | ثغرة محتملة |

مسار العكس (`purchase-receipt.slice.ts:377`) يقفل **صف المحضر** — أي أن الطرفين لا يتشاركان نفس القفل ⇒ لا تسلسل بينهما.

## 2) اختبار الإثبات قبل الإصلاح — `tools/daa-06-race-test.js`
الاتجاه «العكس أولًا» (عكس محضر غير مرتبط ⇒ مسموح، ثم محاولة ربط فاتورة به):

```
[explicit] after reverse: postingStatus=3, activeLinks=0, qty=0
[explicit] link status: 201 → final: postingStatus=3, activeLinks=1   ❌ عيب
[fifo]     link status: 201 → final: postingStatus=3, activeLinks=1   ❌ عيب
[override] link status: 200 → final: postingStatus=3, activeLinks=2   ❌ عيب
```
**العيب مؤكد على المسارات الثلاثة**: إنشاء رابط نشط على محضر معكوس. الملف `<receipt_id>` استُخدم في كل حالة، والرصيد `qty=0` مع رابط «مستحق» — أي بضاعة غير موجودة مرتبطة بفاتورة.

## 3) الإصلاح الإضافي (بعد الإثبات فقط)
كل مسارات الإنشاء تقفل الآن **نفس صف المحضر** وتعيد فحص `posting_status = 2`:
- `sales.slice.ts` — المسار الصريح: `FOR UPDATE OF prl, pr` + رفض `posting_status !== 2`.
- `sales.slice.ts` — FIFO: `AND pr.posting_status = 2` + `FOR UPDATE OF prl, pr`.
- `purchase-match.slice.ts` — الاستثناء: `FOR UPDATE OF prl, pr` + رفض `status = 5 أو posting_status !== 2`.

النتيجة: الطرفان يتسلسلان على نفس الصف — من يأخذ القفل أولًا يكمل والآخر يعيد الفحص بعده.

## 4) الاختبار بعد الإصلاح — الاتجاهان
**العكس أولًا (محاكاة سباق متسلسل):**
```
[explicit] link 400 «محضر الاستلام معكوس أو غير مرحّل» · activeLinks=0 ✅
[fifo]     invoice 201 لكن activeLinks=0 (الاستعلام يستبعد المحضر المعكوس) ✅
[override] link 400 «محضر الاستلام معكوس أو ملغي» · activeLinks=0 ✅
```
**طلبات متوازية فعليًا (`Promise.allSettled`) — 6 تكرارات:**
```
1  link=201 rev=400 posting=2 links=1 qty=20 ✅ (الرابط فاز → العكس انتظر ورفض)
2  link=400 rev=201 posting=3 links=0 qty=0  ✅ (العكس فاز → الرابط رُفض بعد إعادة الفحص)
3–6 نفس نمط 2 ✅
```
**لا تكرار واحد انتهى بمحضر معكوس + رابط نشط.**

## 5) المطابقة النهائية (المسار المعتمد: فاتورة ← إلغاء ← عكس)
```
link:    postingStatus=2 links=1 qty=20 movements=1 grnJournals=1
cancel:  postingStatus=2 links=0 qty=20 movements=1 grnJournals=1   (201)
reverse: postingStatus=3 links=0 qty=0  movements=2 grnJournals=1   (201)
GRNI party net = 0.00
✅ مطابقة نهائية سليمة — لا قيد مكرر ولا حركة يتيمة
```
(حركة واحدة IN + حركة عكس `purchaseReturn` = 2؛ قيد GRN واحد + قيد عكس بـ`source_type='reversal'` لا يُحسب ضمن `grn` — لذلك الأرقام الصحيحة 2 و1 لا 4 و2.)

## 6) الانحدار
- `npm test` على قاعدة نظيفة → **607/607** ✅
- `tools/daa-phase1-test.js` → **30/30** ✅
- Playwright للمشتريات → **15/15** ✅ بعد تصحيح عيب في أداة الاختبار (`tests/helpers.ts`: الجلسة كانت تُنشأ بـ`expiresAt` منتهي في عامل طويل العمر، وendpoint غير مُغشّى كان يعيد 401 فيُسقط الجلسة). هذا العيب ظهر أيضًا في اختبارات لم تُلمس (sidebar) — أي أنه بيئي/أداة، لا انحدار من تعديل المحاسبة.
- `posting.ts` = 0/0 · لا migration · لا إنتاج · لا Push.

## 7) الملفات والـcommit
`apps/api/src/modules/sales/sales.slice.ts` (مساران) · `apps/api/src/modules/purchases/purchase-match.slice.ts` · `tools/daa-06-race-test.js` (جديد) · `apps/web/tests/helpers.ts` (إصلاح أداة).
الـcommit المحلي: يُضاف بعد اكتمال الحزمة الكاملة.

## 8) الفجوات المتبقية
قيد تشغيلي موثّق: المحضر المرتبط جزئيًا يُمنع عكسه كاملًا حتى يُلغى الرابط — قرار محافظ مقبول محاسبيًا. التالي بعد الاعتماد: **DAA-01**.

