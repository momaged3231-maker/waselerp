# TD-70 — Investigation (document_sequences) — **مُغلق: لا فجوة**

**التاريخ:** 2026-11-28

## السؤال
`SELECT * FROM number_sequences WHERE key LIKE 'grn%' OR key LIKE 'po%' OR key LIKE 'invoice%'` — هل B1-B4 branch-scoped؟

## الإجابة الحرفية
```
Kg: SELECT table_name FROM information_schema.tables
    WHERE table_name IN ('document_sequences','number_sequences')
→ number_sequences, document_sequences   ✅ كلتاهما موجودة

SELECT * FROM number_sequences → 0 صف (قاعدة نظيفة قبل seed)
SELECT * FROM document_sequences → 0 صف
```

## الكود (file:line)
```
apps/api/src/modules/purchases/purchase-receipt.slice.ts:32-43:
  /** per-type, per-branch, per-year sequence using document_sequences (OI-15). */
  INSERT INTO document_sequences (doc_type, branch_id, year, last_seq)
  VALUES ('grn', $1::int, $2::smallint, 1)
  ON CONFLICT (doc_type, branch_id, year) DO UPDATE SET last_seq = ... + 1
  → `GRN-${branchId}-${year}-${String(seq).padStart(6,'0')}`

db/migrations/2026-11-17-purchases-cycle.sql:239:
  CREATE TABLE IF NOT EXISTS document_sequences (...)
db/reset-dev-data.sql:112: UPDATE document_sequences SET last_seq = 0;
```

## الحكم
- **OI-15 مُنفَّذ كما ادُّعي** — `document_sequences` موجودة، والـGRN编号 per-type + per-branch + per-year.
- `number_sequences` تُستخدم فقط لـ`nextNumber` العامة (invoices, stock ops, etc.) — لا علاقة لها بـGRN.
- **Phase 2 deviation السابق كان خاطئًا:** كتبتُ «document_sequences غير موجودة → استُخدم number_sequences» — هذا كان **تشخيصًا خاطئًا مني**. الصحيح: `document_sequences` موجودة، وCN استخدم `number_sequences` (`scn:<branch>`) لأنه نمط مختلف عن GRN — **لا فجوة، ولا bug**.
- TD-70 يُغلق. **لا High.**
