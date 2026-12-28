-- 2026-12-28-supplier-subledger-backfill.sql
--
-- Closes the gap fixed in 3269e03 (F4): supplier credit notes and supplier
-- claims posted their GL journal and never wrote the matching supplier
-- subledger row (ledger_entries). AP moved, the supplier statement and the
-- payables reconciliation did not, so the two could never tie again once such
-- a document existed.
--
-- The statements below insert exactly what the current service code writes:
--   credit note  create → direction 1 (debit), entry_type 3, dated cn_date
--   credit note  cancel → direction 2 (credit), entry_type 3, dated the cancel day
--   claim settled «من الذمم» → direction 1 (debit), entry_type 3, dated the settlement day
--   claim        cancel → direction 2 (credit), entry_type 3, dated the cancel day,
--                         only when the debit exists (nothing to mirror otherwise)
--
-- Idempotent: every insert is guarded by NOT EXISTS on that document's own row,
-- so re-running changes nothing. A cancelled document that predates the fix and
-- has no subledger row at all is left alone: its GL journal was reversed too, so
-- both sides already net to zero and inserting only half of the pair would
-- unbalance them again.
--
-- Run inside one company schema (search_path must point at it) — the caller is
-- tools/backfill-supplier-subledger.js, which sets the schema, prints the rows
-- it would insert and verifies the reconciliation before and after.

BEGIN;

-- 1) Credit note, document row: the note reduces what we owe → debit.
INSERT INTO ledger_entries
  (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
SELECT cn.branch_id, cn.party_id, cn.cn_date, 1, 3,
       round(cn.subtotal + cn.tax_amount, 2), cn.credit_note_no, cn.reason, cn.created_by
  FROM supplier_credit_notes cn
 WHERE cn.gl_journal_id IS NOT NULL
   AND (
     cn.status = 2
     OR (cn.status = 3 AND cn.cancel_journal_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM ledger_entries m
                      WHERE m.reference_no = cn.credit_note_no
                        AND m.direction = 2 AND m.entry_type = 3))
   )
   AND NOT EXISTS (SELECT 1 FROM ledger_entries l
                    WHERE l.reference_no = cn.credit_note_no
                      AND l.direction = 1 AND l.entry_type = 3);

-- 2) Credit note, cancel mirror: only when the document row is there (above),
--    so the pair always nets to zero exactly like the journal and its reversal.
INSERT INTO ledger_entries
  (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
SELECT cn.branch_id, cn.party_id, COALESCE(cn.cancelled_at::date, cn.cn_date), 2, 3,
       round(cn.subtotal + cn.tax_amount, 2), cn.credit_note_no,
       'إلغاء: ' || COALESCE(cn.cancel_reason, ''), cn.created_by
  FROM supplier_credit_notes cn
 WHERE cn.status = 3
   AND cn.cancel_journal_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM ledger_entries l
                WHERE l.reference_no = cn.credit_note_no
                  AND l.direction = 1 AND l.entry_type = 3)
   AND NOT EXISTS (SELECT 1 FROM ledger_entries m
                    WHERE m.reference_no = cn.credit_note_no
                      AND m.direction = 2 AND m.entry_type = 3);

-- 3) Supplier claim settled «من الذمم»: that settlement debits AP for the party,
--    so it is the only claim moment the subledger follows. A claim's create
--    journal goes to the claim-receivable account and never touches AP, and the
--    cash and replacement settlements do not either: those get no row at all.
INSERT INTO ledger_entries
  (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
SELECT c.branch_id, c.party_id, COALESCE(c.settled_at::date, c.created_at::date), 1, 3,
       round(c.claim_amount, 2), c.claim_no,
       'سداد مطالبة من الذمم — ' || c.claim_no, NULL
  FROM supplier_claims c
 WHERE c.status = 5
   AND c.settlement_mode = 2
   AND c.settlement_journal_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM ledger_entries l
                    WHERE l.reference_no = c.claim_no
                      AND l.direction = 1 AND l.entry_type = 3);

-- 4) Supplier claim, cancel mirror.
INSERT INTO ledger_entries
  (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
SELECT c.branch_id, c.party_id, COALESCE(c.cancelled_at::date, c.created_at::date), 2, 3,
       round(c.claim_amount, 2), c.claim_no, 'إلغاء: ' || COALESCE(c.cancel_reason, ''), NULL
  FROM supplier_claims c
 WHERE c.status = 4
   AND c.cancel_journal_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM ledger_entries l
                WHERE l.reference_no = c.claim_no
                  AND l.direction = 1 AND l.entry_type = 3)
   AND NOT EXISTS (SELECT 1 FROM ledger_entries m
                    WHERE m.reference_no = c.claim_no
                      AND m.direction = 2 AND m.entry_type = 3);

COMMIT;
