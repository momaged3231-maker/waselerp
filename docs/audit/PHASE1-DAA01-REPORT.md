# تقرير المرحلة 1 — DAA-01: إلغاء سند بخصم سداد

**الحالة:** مُصلَح ومُختبر · **الترتيب:** أول بند بعد OPEN APPROVAL · **لا migration**.

## 1) المشكلة الأصلية ودليلها
`createVoucher` يحسب خصم السداد ويضيفه إلى `invoices.paid_amount` (`accounting.slice.ts:650`: `paid + allocation.amount + settlementDiscount`) ويُرحّل قيدًا منفصلًا `source_type='settlement_discount'` / `sourceId=invoiceId` (Dr `SETTLEMENT_DISCOUNT_SALES` / Cr `AR`).
`cancelVoucher` كان يطرح **`allocation.amount` فقط** من `paid_amount` ويُبطل قيد السند دون لمس قيد الخصم ⇒ الفاتورة تبقى مسددة زيادة بمقدار الخصم، وقيد الخصم مرحّل بلا سند مقابل (انفصال GL عن دفتر العميل).

**إثبات قبل الإصلاح (`tools/daa-phase1-test.js DAA-01`):**
```
paid=1254 (الإجمالي 1140 + خصم 114) · قيد الخصم #19 مرحّل
بعد الإلغاء: paid=114 · القيد #19 ما زال مرحّلًا · لا عكس له
```

## 2) الملفات والأسطر التي تغيرت
| الملف | التغيير |
|---|---|
| `apps/api/src/modules/accounting/accounting.slice.ts` (`cancelVoucher`) | قراءة `discount_amount` من `invoice_allocations`؛ طرح `amount + discount` من `paid_amount`؛ البحث عن قيد الخصم المرحّل غير المعكوس (بالمصدر والمبلغ) وعكسه عبر `reverseJournal` — **داخل نفس المعاملة** |
| `tools/daa-phase1-test.js` | قسم `DAA-01` — 17 فحصًا (العيب قبل + الحالة بعد + الذرّية + التكرار + مطابقة GL) |

**مقتطف الإصلاح:**
```ts
const discount = Number(allocation.discount_amount ?? 0);
const newPaid = Math.max(0, paid - Number(allocation.amount) - discount);
if (discount > 0.005) {
  const rows = await client.query(
    `SELECT j.journal_id FROM gl_journals j
      WHERE j.source_type='settlement_discount' AND j.source_id=$1::bigint
        AND j.status=2 AND ABS(j.total_credit-$2::numeric)<0.005
        AND NOT EXISTS (SELECT 1 FROM gl_journals r
                         WHERE r.source_type='reversal' AND r.source_id=j.journal_id)
      ORDER BY j.journal_id DESC LIMIT 1`, [allocation.invoice_id, discount]);
  if (rows.rows[0]) await reverseJournal(client, Number(rows.rows[0].journal_id), {
    userId: user.userId, description: `عكس خصم سداد سند ${voucher.voucher_no}`,
  });
}
```
القيد الأصلي يحتفظ بـ`status=2` (تاريخ تدقيقي) والعكس مرتبط به بـ`source_id` — لا محو.

## 3) الاختبارات بعد الإصلاح (17/17)
```
paid بعد السند 1254 (إعداد السيناريو) · قيد الخصم مرحّل
بعد الإلغاء: paid=0 · لا قيد خصم يتيم · عكس مسجّل (#35)
إلغاء ثانٍ → 400 · لا عكس مكرر (1)
دفتر العميل = GL AR: ledger=1140.00  gl=1140.00
```
**ذرّية:** كل التغييرات داخل `this.db.transaction` — فشل العكس يُعيد السند والفاتورة والقيود لحالتها. **تكرار:** الإلغاء الثاني مرفوض بلا أثر إضافي.

## 4) الانحدار (قاعدة نظيفة)
- `npm test` → **607/607** ✅
- `tools/daa-phase1-test.js` → **48/48** ✅ (DAA-01 + DAA-06 + DAA-27 + DAA-35)
- Playwright مُغشّاة `--workers=4` → **85 passed · 0 failed · 2 flaky** ✅ (كلاهما للجلسة تحت التوازي، عادتا 6/6 عند التكرار)
- Playwright مرآة `--workers=1` → **18 passed · 0 failed · 4 skipped** ✅
- `posting.ts` لم يُلمس · لا migration · لا تغيير في الواجهة.

## 5) ملاحظة جانبية مُسجَّلة (ليست ضمن DAA-01)
`POST /parties` لا يحفظ `settlementDiscountTerms` رغم أن الـDTO يعرفه؛ `PUT /parties/:id` فقط يحفظه. اكتُشف أثناء إعداد الاختبار — يُسجَّل كفجوة واجهة/API منفصلة، لم يُصلَّح هنا.

## 6) بوابة النشر
لا push قبل اكتمال مراجعة الـdiff + تأكيد أن بوابات السلامة محققة (مطابقة GL، لا قيد يتيم، لا تعديل `posting.ts`، كل الاختبارات خضراء/مُفسَّرة).
