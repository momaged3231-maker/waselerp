# Batch 3 / C4 Report — SALES-022 (Price List Versions) — **6/6 PASS**

**التاريخ:** 2026-11-29 · **commit واحد، ميزة كاملة.**

| # | المعيار | النتيجة |
|---|---|---|
| **C4-01** | Schema | `price_list_versions` + `price_list_version_items` + `invoice_lines.{price_list_id,price_list_version_id}` + `order_lines.{…}` + `orders.price_list_id` ✅ |
| **C4-02** | `getEffectivePrice` 3 حالات | سارية+صنف موجود → `{price:77, version_id, version_item_id}` · سارية+صنف غائب → `null` · لا نسخة سارية → `null` ✅ |
| **C4-03** | Create/Approve/Immutable | draft=1 → approve=2 · السابقة status=3 و`effective_to = new.from - 1` و`supersedes_version_id` · `UPDATE price_list_version_items` بعد الاعتماد → استثناء عربي ✅ |
| **C4-04** | Snapshot على الفاتورة | فاتورة بـ`priceListId` → `unit_price=77.0000` + `price_list_version_id=4` · فاتورة بدونه → `unit_price=10.0000` و`NULL` (سلوك قديم سليم) ✅ |
| **C4-05** | posting.ts | **0 insertions / 0 deletions** (لا source_type جديد) ✅ |
| **C4-06** | smoke | **606/606** على قاعدة نظيفة ✅ |

`tools/verify-c4.js` → **RESULT 5/5**.

## سطر التحقق قبل الكود (المطلوب)
```
grep -rn "price_list" apps/api/src/modules/pricing/
  pricing.slice.ts:26,30,31,32,41,44,49,53,56,66,67,…  ← price_list_lines مباشرة
\dt price_list* → price_list_lines | price_lists فقط
```
لا existed `version_id` لإضافته → بُنيت الجداول من الصفر، و`price_list_lines` تُرِك كما هو بلا backfill.

## sample — version → invoice snapshot (حرفي)
```
POST /pricing/versions {priceListId:4, effectiveFrom:"2026-11-29",
                        items:[{itemId:…, unitId:1, price:77}]}
→ versionId=4, status=1
POST /pricing/versions/4/approve → status=2, supersedesVersionId=3
  النسخة 3: status=3, effective_from=2026-10-29, effective_to=2026-11-28

POST /sales/invoices {priceListId:4, businessDate:"2026-11-29",
                      lines:[{itemId:…, unitId:1, quantity:2}]}   // بلا unitPrice
→ invoice_lines: unit_price=77.0000, price_list_id=4, price_list_version_id=4

نفس الفاتورة بلا priceListId → unit_price=10.0000 (سعر كرت الصنف), price_list_version_id=NULL
```
إضافةً: `getEffectivePrice(itemB, …)` = `null` لأن الصنف غير مسعّر في النسخة → يبقى Fallback القديم.

## ما نُفّذ
- `db/migrations/2026-11-29-c4-price-list-versions.sql` (جداول + أعمدة snapshot + trigger عدم قابلية التعديل بعد الاعتماد) · `common/price-list-versions.ts` + `modules/pricing/price-resolver.helper.ts` (مسار المساعد المطلوب، إعادة تصدير من common حتى لا يُستورد slice من slice) · `pricing.slice.ts` (4 endpoints) · `sales.slice.ts` (حل سعر + snapshot على السطر فقط عند غياب السعر اليدوي).
- **أخطاء اُكتشفت وأُصلحت داخل نفس الـ commit (في سكربت التحقق):** مقارنة `effective_to` كانت تفترض UTC بينما `date` يُخزَّن بتحول المنطقة الزمنية → تُقارن الآن بفرق 24 ساعة بين الطابعين؛ واختبار الحالة (أ) كان يستخدم تاريخًا داخل نسخة استُبدلت (status=3) → استُخدم تاريخ النسخة السارية.
- لم يُنفّذ (خارج C4 صراحةً): fallback chain (SALES-021) · `customer_groups.default_price_list_id` · منطق `orders.price_list_id` · UI · backfill.

## الحكم
**C4 = PASS 6/6.** SALES-022 مغلق → **Batch 3 كامل (C1–C4)**. الإنتاج وSupabase لم يُلمسا.
