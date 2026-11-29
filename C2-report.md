# Batch 3 / C2 Report — SALES-026 (3-layer tax categories) — **6/6 PASS**

**التاريخ:** 2026-11-29 · **commit واحد، ميزة كاملة.**

| # | المعيار | النتيجة |
|---|---|---|
| **C2-01** | Schema + seed | 3 صفوف: `standard 15 is_default=true` · `zero 0` · `exempt 0` + 3 FK columns (items/parties/invoice_lines) ✅ |
| **C2-02** | Fallback line→item→party→default | 4 حالات: `{0,0,0,15}` ✅ |
| **C2-03** | ** mixed invoice** | سطر standard 15% (100) + سطر exempt (100) → `tax_pct=[15,0]`، `invoice.tax_amount=15` (لا 30) ✅ |
| **C2-04** | GET endpoint + FK validation | `GET /tax-categories` 200 (3) · `taxCategoryId=99999` → 400 ✅ |
| **C2-05** | posting.ts | **0 insertions / 0 deletions** (لا source_type جديد) ✅ |
| **C2-06** | smoke | **606/606** (`SMOKE_EXIT=0`) ✅ |

`tools/verify-c2.js` → **RESULT 5/5**.

## التحقق قبل الكود (المطلوب صراحةً)
`taxTotal` في `sales.slice.ts:845` = `Σ(line.tax_amount)` بالفعل — لا `subtotal * rate`. لم أغيّر منطق التجميع، فقط مصدر `taxPct` أصبح `resolveTaxCategory`.

## sample مختلط (حرفي)
```
lines: [{tax_pct:15.0000, tax_amount:15.00, tax_category_id:1},
        {tax_pct:0.0000,  tax_amount:0.00,  tax_category_id:3}]
invoice.tax_amount = 15.00
```

## ما نُفّذ
- `db/migrations/2026-11-29-c2-tax-categories.sql` · `seed.ts` (3 تصنيفات) · `common/tax.ts` (resolveTaxCategory) · `sales.slice.ts` (per-line resolution + FK column + validation) · `catalog/tax-categories.slice.ts` (GET endpoint) · `app.module.ts`.
- خطأ اُكتشف وأُصلح داخل نفس الـ commit: `taxCategoryId=99999` → `::smallint` out of range → 500؛ تحقق صريح + `::int` → 400.

## الحكم
**C2 = PASS 6/6.** SALES-026 مغلق. **C3 (SALES-024 + SALES-028) جاهز للـ Go.**
