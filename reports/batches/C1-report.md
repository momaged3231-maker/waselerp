# Batch 3 / C1 Report — PURCH-035 + SALES-020 — **6/6 PASS**

**التاريخ:** 2026-11-29 · **commit واحد، ميزة كاملة.**

| # | المعيار | النتيجة |
|---|---|---|
| **C1-01** | Schema | `invoices.supplier_e_invoice_uuid` + `supplier_tax_registration` + `parties.settlement_discount_terms` + `invoice_allocations.discount_amount` ✅ |
| **C1-02** | POST /invoices type=2 يحفظ evidence · PATCH /parties يتحقق من JSONB | evidence=`UUID-TEST-123/TAX-456` محفوظة · bad terms → 400، good → 200 ✅ |
| **C1-03** | خصم عند التخصيص `Dr 5205 / Cr 1103` + audit | `discount=20.00` · journal#17 `source='settlement_discount'` · `sales.settlement_discount.applied` ip=127.0.0.1 ✅ |
| **C1-04** | حساب 5205 + mapping | `account_id=68` في `gl_accounts` و`gl_mappings.SETTLEMENT_DISCOUNT_SALES` ✅ |
| **C1-05** | posting.ts diff | **1 insertion / 0 deletions** (`'settlement_discount'`) ✅ |
| **C1-06** | smoke | **606/606** على قاعدة نظيفة (`SMOKE_EXIT=0`) ✅ |

`tools/verify-c1.js` → **RESULT 5/5**.

## ما نُفّذ
- `db/migrations/2026-11-29-c1-vat-evidence-settlement-discount.sql` · `seed.ts` (5205) · `posting.ts` (+1) · `sales.slice.ts` (VAT evidence حقول type=2) · `parties.slice.ts` (validateSettlementTerms) · `accounting.slice.ts` (discount داخل voucher allocation) · `tools/smoke-test.js` (إصلاح dayOfMonth≤28).

## انحرافات
لا شيء. 4 أخطاء حقيقية اُكتشفت وأُصلحت داخل نفس الـ commit:
1. `String(Date).slice(0,10)` في فحص نافذة الخصم → `asIsoDate`.
2. smoke `dayOfMonth = today.getDate()` يفشل في اليوم 29-31 (قاعدة 1-28) → `Math.min(28, ...)` في 3 مواضع.
3. القاعدة السنوية `startDate = todayIso` مع `dayOfMonth=28` لا تتطابق في يوم 29 → `startDate = الشهر-01`.
4. حساب 5205 كان بـ `parent:'52'` غير موجود → `parent:'5'`.

## الافتراضي
`settlement_discount_terms = NULL` لكل عميل (مُعطّل) — قرار المالك محترم. الخصم لا يقلل VAT.
