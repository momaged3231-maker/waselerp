# TesterArmy Cross-Layer Report — Commit 3 (2026-12-04)

## Setup
| البند | التفاصيل |
|---|---|
| `@testerarmy/web` / `@testerarmy/db` | **غير منشورين على npm** (E404) — لم يُثبّتا |
| `@testerarmy/e2e` | 0.1.1 موجود لكنه «browser-engine infrastructure» فقط، لا runner ولا DB layer |
| البديل المطبَّق | `@playwright/test` 1.65.2 (من Commit 2) + `pg` مباشرة للتحقق من DB/GL |
| السكربت | `tools/testerarmy-cross-layer.js` — 5 مسارات، كل خطوة API + assertion على DB/GL |
| القاعدة | PGlite نظيفة (5806) + API 4194 + seed |

## المعايير الستة
| # | المعيار | النتيجة |
|---|---|---|
| 3.0 | TD-85 مُغلق — اسم المورد ظاهر على الشاشة | ✅ `data-testid=selected-supplier-name` + e2e assertion |
| 3.1 | دورة الشراء: GRN → فاتورة → سداد | ✅ PASS |
| 3.2 | دورة البيع: أمر → فاتورة → تحصيل (AR=0) | ✅ PASS |
| 3.3 | المرتجع يستخدم التكلفة الأصلية لا المتوسط | ✅ PASS |
| 3.4 | المطالبة: 3 أوضاع تسوية | ✅ A/B/C PASS |
| 3.5 | المقدمة: VAT عند القبض + تصفية | ✅ PASS |
| + | `posting.ts` | **0/0** |

## مسارات حرفية بالأرقام
```
3.1 purchase: GRN Dr 1104 1000 / Cr GRNI 1000 · posting_status=2
              invoice GRNI Dr 1000 · GRNI net after both journals = 0 · payment voucher 201
3.2 sales:    reserved_qty 5 → 0 بعد التحويل · GL 5 سطور · AR balance = 0 بعد السند
3.3 return:   items.cost_price=200 و avg_cost=200 قبل المرتجع
              COGS credit = 200 (2 × 100 الأصلية) — ليس 400 ✅
3.4 claims:   replacement 201 (GL 2) · CN 201 (GL 2) · cash 201 (GL 2)
3.5 advance:  Dr 1101 114 / Cr 2111 100 / Cr 2102 14 عند القبض
              apply: Dr 2111 100 / Dr 2102 14 / Cr 1103 114
              2111 balance (لهذاAdvance) = 0 · VAT إجمالي = 28 بلا ازدواج
```
`RESULT 5/5` · e2e **8/8** (بعد إضافة assertion الخاص بـ TD-85) · verdict **0 findings**.

## خطأ حقيقي اكتُشف وأُصلح في نفس الـ commit
**`supplier-claims.slice.ts` — وضع التسوية `replacement` كان يعطي 500:**
```
ERROR: column l.base_unit_id does not exist
```
الاستعلام كان يختار `l.base_unit_id` من `purchase_receipt_lines` (العمود غير موجود). **الإصلاح:** `JOIN items i ON i.item_id=l.item_id` وقراءة `i.base_unit_id` + استخدام `l.unit_id` كوحدة الحركة. بعد الإصلاح: A=201 يسجّل قيدين وحركة مخزون IN.

## ملاحظة إشرافية
أول تشغيل أعطى `3/5` — ثلاثة فحوص فشلت: اثنان كانا **أخطاء في السكربت** (GRNI قيس على قيد الفاتورة وحده؛ المقدمة طُبّقت على فاتورة مدفوعة)، وواحد **bug حقيقي** في `replacement`. بعد التصحيح + إصلاح الـ bug: **5/5**. هذا بالضبط ما كان يهدف إليه Commit 3.

## الملفات
`tools/testerarmy-cross-layer.js` · `apps/web/app/purchases/supplier-statement/page.tsx` (TD-85) · `apps/api/src/modules/purchases/supplier-claims.slice.ts` (bug fix) · `apps/web/tests/purchases/supplier-statement.spec.ts` · `ERP-GAP-REGISTER.md` (TD-85/86 مُغلقان) · `TESTERARMY-REPORT.md`.

**لا `posting.ts` change، لا Supabase، لا إنتاج.**
