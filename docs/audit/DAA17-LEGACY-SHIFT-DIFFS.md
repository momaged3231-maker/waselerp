# DAA-17 — Legacy journal-less shift-difference audit (READ-ONLY)

Date: 2026-12-16 · Scope: every registered tenant schema on the production
database. **No data was modified by this audit**; no compensating journals
are created for historical movements (separate per-company decision, as with
DAA-15/16).

## Method

Shift-difference cash movements (`cash_transactions` with
`description IN ('زيادة في وردية الكاشير','عجز في وردية الكاشير')` and a
`shift_id`) that have **no** matching GL journal
(`gl_journals.source_type='shift' AND source_id = shift_id`).

## Results

- **Exactly 1 journal-less shift-difference movement exists production-wide**
  — the DAA-17 pre-fix probe created during this audit on the isolated
  scratch tenant `DSKUCR` (shift 2, overage +50.00, 2026-12-16). It is test
  evidence, not customer history.
- **Operational tenant `MAIN`: 0.** Every demo/seeded tenant: **0**.

## Conclusion

Like DAA-16, DAA-17 has **no legacy backlog**: on every real tenant the
`CASH_DIFF` mapping was present whenever a difference was ever posted, so no
drawer movement is missing its journal. From this change on, a shift with a
difference cannot close at all unless both GL accounts resolve (cash GL via
account link or the `CASH` mapping, and `CASH_DIFF`) — the close is rejected
before any movement is written and the shift stays open for a retry.
