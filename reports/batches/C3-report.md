# Batch 3 / C3 Report — SALES-024 (customer advances) + SALES-028 (WHT, schema only) — **6/6 PASS**

**التاريخ:** 2026-11-29 · **commit واحد، ميزة كاملة.**

| # | المعيار | النتيجة |
|---|---|---|
| **C3-01** | Schema + accounts | `customer_advances` (14 عمودًا) + `customer_advance_applications` (7) + `wht_transactions` (13) + 3 أعمدة `parties.wht_*` · الحسابات `1111 / 2111 / 2112` + 3 mappings ✅ |
| **C3-02** | استلام دفعة مقدمة | `POST /sales/customer-advances` → `Dr Cash 1101 / Cr 2111`، `source_type=customer_advance_received`، audit + idempotency ✅ |
| **C3-03** | تطبيق على فاتورة | `POST /sales/customer-advances/:id/apply` → `Dr 2111 / Cr AR 1103`، `source_type=customer_advance_applied`، `applied_amount` + `status=2` عند السداد الكامل، audit ✅ |
| **C3-04** | التحقق + idempotency | مبلغ > الرصيد → 400 · فاتورة لعميل آخر → 400 · فاتورة ملغاة/مدفوعة → 400 · إعادة بنفس المفتاح تُعيد **نفس القيد** (صف واحد في جدول التطبيقات) ✅ |
| **C3-05** | WHT مُعطّل | جداول/أعمدة/حسابات فقط — صفوف `wht_transactions=0`، الافتراضي `wht_applicable=false`، لا endpoints ولا منطق ولا قيود ✅ |
| **C3-06** | posting.ts + smoke | **insert سطر واحد = 2 source_types / 0 deletions** · **606/606** ✅ |

`tools/verify-c3.js` → **RESULT 7/7**.

## التحقق قبل الكود (المطلوب صراحةً)
```
SELECT code FROM gl_accounts WHERE code IN ('1111','2111','2112');
→ rows returned: 1  (2108 فقط — TD-71؛ الثلاثة المطلوبة حرة)
```
استُخدمت `1111` (WHT Receivable، أصل), `2111` (Customer Advances، التزام), `2112` (WHT Payable، التزام). لم يُمسّ `2108` — TD-71 مؤجل لـ Batch 2.

## sample — استلام (حرفي)
```
POST /sales/customer-advances  {partyId:…, cashAccountId:…, amount:500,
                                clientRequestId:"adv2-…"}
→ CA-1-000003 · advanceId=3 · journalId=7
JV-2026-000007  source_type=customer_advance_received
  Dr 1101 (Cash)   500.00
  Cr 2111 (Customer Advances) 500.00
activity_log: sales.customer_advance.received  ip=127.0.0.1
```

## sample — تطبيق (حرفي)
```
POST /sales/customer-advances/3/apply  {invoiceId:3, amount:500,
                                        clientRequestId:"apply-…"}
→ invoice S-2026-000003 (1000.00) · journalId=10
JV-2026-000010  source_type=customer_advance_applied
  Dr 2111 (Customer Advances) 500.00
  Cr 1103 (AR) 500.00
customer_advances: applied_amount=500.00 status=2
invoices.paid_amount: 550.00
activity_log: sales.customer_advance.applied  ip=127.0.0.1
```
إعادة النداء بنفس مفتاح التطبيق أعادت `journalId=12` نفسه (`duplicate=true`) دون قيد جديد.

## ما نُفّذ
- `db/migrations/2026-11-29-c3-advances-wht.sql` · `seed.ts` (3 حسابات + 3 mappings) · `modules/sales/customer-advances.slice.ts` · `app.module.ts` · `common/posting.ts` (+2 source types فقط).
- **خطأ اُكتشف وأُصلح داخل نفس الـ commit:** مفتاح idempotency للتطبيق كان مُخزَّنًا في `customer_advances.client_request_id` (يتصادم مع مفتاح الاستلام ولا يُعيد القيد نفسه) → جدول `customer_advance_applications` بمفتاح فريد يُعيد `journal_id` الأصلي.
- التأثير على **حد ائتمان العميل**: الدفعات المقدمة التزام (`2111`) ولا تدخل أي حساب من حسابات التعرّض الائتماني — لم يُعدَّل أي منطق ائتماني.
- `ERP-GAP-REGISTER.md`: أُضيف TD-70 (مُغلق) + TD-71 (تصنيف `2108`، Batch 2).

## الحكم
**C3 = PASS 6/6.** SALES-024 وSALES-028 مغلقان (WHT كـ schema معطّل). الإنتاج وSupabase لم يُلمسا.
