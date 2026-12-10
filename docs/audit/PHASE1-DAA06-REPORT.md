# تقرير المرحلة 1 — DAA-06: عكس محضر استلام مُفوتر

**الحالة:** مُصلَح ومُختبر · **لا Push ولا نشر** · **البيئة:** قاعدة اختبار محلية PGlite نظيفة.

## 1) المشكلة الأصلية ودليلها
`POST /purchases/receipts/:id/reverse` كان يفحص: فرع المحضر، `posting_status = 2`، ووجود `gl_journal_id` — **ولا يفحص `purchase_invoice_links`**. فاتورة الشراء تُخصم GRNI بمقدار المطابق من المحضر؛ عكس المحضر يُعيد قيد المرآة فيخصم GRNI **مرة ثانية** ويُرجع `Cr INVENTORY` لبضاعة ربما بِيعت.

**كل المستدعين والمسارات البديلة (فحص قبل التعديل):**
- Endpoint واحد يعكس المحضر: `purchases/receipts/:id/reverse` (`purchase-receipt.slice.ts:377`). لا يوجد مستدعٍ آخر.
- الروابط تُنشأ في `sales.slice.ts:1278/1309` (صريحة وFIFO) و`purchase-match.slice.ts:187` (تجاوز غير مطابق بـ`receipt_line_id = NULL`) — وكلها تحمل `receipt_id` و`voided_at`.
- **المسار المعتمد للتراجع**: إلغاء فاتورة الشراء (`POST /purchases/invoices/:id/cancel`) يُبطل الروابط (`voided_at`) ويعيد GRNI بقيد مرآة — بعدها يصبح عكس المحضر مسموحًا. هذا هو التصحيح الذي اتبعناه.

## 2) الملفات والأسطر التي تغيرت
| الملف | السطر | التغيير |
|---|---|---|
| `apps/api/src/modules/purchases/purchase-receipt.slice.ts` | 389–402 داخل `reverse()` | استعلام عن أي رابط **غير مُبطل** للمحضر داخل نفس المعاملة، ورفض 400 قبل أي كتابة |
| `tools/daa-phase1-test.js` | قسم `DAA-06` | 10 فحوص (إثبات العيب قبل + الحالة المُصلَحة + المسار البديل + التكرار) |
| `docs/audit/DEEP-ACCOUNTING-AUDIT-V1.md` | صف DAA-06 |状态 مُصلَحة |

**قبل:**
```ts
if (Number(receipt.posting_status) !== 2) throw new BadRequestException('يمكن عكس محضر مُرحَّل فقط');
if (!receipt.gl_journal_id) throw new BadRequestException('لا يوجد قيد مرتبط بمحضر الاستلام');
await reverseJournal(client, Number(receipt.gl_journal_id), ...);  // linked invoice ignored
```
**بعد:**
```ts
if (!receipt.gl_journal_id) throw new BadRequestException('لا يوجد قيد مرتبط بمحضر الاستلام');
const linked = await client.query<{ link_id: string }>(
  `SELECT link_id FROM purchase_invoice_links
    WHERE receipt_id = $1::bigint AND voided_at IS NULL LIMIT 1`,
  [id],
);
if (linked.rows.length) {
  throw new BadRequestException('لا يمكن عكس محضر استلام مرتبط بفاتورة شراء — ألغِ الفاتورة أولًا');
}
await reverseJournal(client, Number(receipt.gl_journal_id), ...);
```
الاستعلام داخل `this.db.transaction` نفسه وقبل `reverseJournal` و`applyMovement` — لا توجد كتابة جزئية عند الرفض.

## 3) الاختبار الذي فشل قبل الإصلاح — إثبات العيب (6/6)
```
✅ محضر استلام مُرحّل — 1 · فاتورة شراء مرتبطة — 201
✅ [العيب] عكس محضر مُفوتر مقبول — 201
✅ [العيب] GRNI/Mخزون انحرفا — GRNI 2000→0 · 1104 4000→2000 · qty 20→0
```
GRNI انخفض إلى صفر بسبب الخصم المزدوج، والمخزون والكمية انخفضا رغم أن البضاعة كانت مُفوترة.

## 4) الاختبار بعد الإصلاح (10/10)
```
✅ عكس محضر مُفوتر مرفوض — 400 «لا يمكن عكس محضر استلام مرتبط بفاتورة شراء — ألغِ الفاتورة أولًا»
✅ GRNI/المخزون لم يتحركا — GRNI 2000→2000 · 1104 6000→6000 · qty 20→20
✅ إلغاء فاتورة الشراء معتمد — 201
✅ عكس المحضر متاح بعد إلغاء الفاتورة — 201   ← المسار البديل المعتمد
✅ عكس المحضر للمرة الثانية مرفوض — 400
✅ عكس محضر غير مُفوتر مسموح — 201   ← المسار الشرعي لم يُكسر
```

## 5) الانحدار والفروق المحاسبية
- `npm test` → **607/607** ✅ · `tools/daa-phase1-test.js` (كامل: DAA-06 + DAA-27 + DAA-35) → **31/31** ✅
- لا فروق GL↔دفاتر فرعية جديدة: GRNI و1104 وكمية المخزون ثابتة بعد محاولة العكس المرفوضة.
- `posting.ts` = 0/0 · لا migration · لا إنتاج.

## 6) Commit SHA
`f6e2e19` — `fix(purchases): DAA-06 منع عكس محضر استلام مرتبط بفاتورة شراء` — **محلي فقط، دون Push أو نشر**.

## 7) المتبقي والمخاطر الجانبية
- **الاعتماد النهائي معلّق**: مراجعة إضافية للسباق بين إنشاء رابط الفاتورة وعكس المحضر مطلوبة — نتائجها في `docs/audit/PHASE1-DAA06-CONCURRENCY-REPORT.md`. لا يُنتقل إلى DAA-01 قبل اعتمادها.
- التالي بعد الاعتماد: **DAA-01** (إلغاء سند السداد بخصم).
- حد معروف: المحضر المرتبط **جزئيًا** بفاتورة (بعض الأصناف فقط) يُمنع عكسه كاملًا حتى يُلغى ذلك الرابط — قرار محافظ مقبول، يمنع أي خصم مزدوج.
- `voidJournal`/مسارات الصيانة لم تُلمس.
