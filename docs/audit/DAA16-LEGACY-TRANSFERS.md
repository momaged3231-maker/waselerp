# DAA-16 — Legacy journal-less transfer audit (READ-ONLY)

Date: 2026-12-16 · Scope: every registered tenant schema on the production
database. **No data was modified by this audit**, and no compensating
journals are created for historical transfers (each company would need its
own approved decision, as with DAA-15).

## Method

For each schema: group `cash_transactions` by `transfer_group_id` (the paired
in/out rows written by `treasury.transfer`), and flag groups with no matching
`gl_journals` row (`source_type='cash_transfer' AND source_id =
transfer_group_id`).

## Results

- **Exactly 1 journal-less transfer group exists across all 27 tenant
  schemas** — and it is the DAA-16 probe created during the audit itself on
  the isolated scratch tenant `DSKUCR` (group 1, amount 500.00, one side
  unlinked). It is test evidence, not customer history.
- **Operational tenant `MAIN`: 0 transfer groups at all** — unaffected.
- Every demo/seeded tenant (2A2N5V, 2CYAU6, 3UDHDZ, 4KR8RV, 4SSBD2, 5XABAW,
  6YDRM3, 764MVT, 77B38P, 7BY3HN, 7W97QN, 9UUVV6, B6PWBC, CQ6WP8, E9G657,
  G4T5C2, KUVMWG, PQ2S5T, PQ6E6X, RANN7N, RSQ63W, SCCSH3, SMZ5BZ, VF5NG8,
  ZBNCYB): **0 transfer groups** — the seeded data never used this endpoint,
  so there is no historical silent-journal-skip exposure to remediate.

## Conclusion

Unlike DAA-15 (18 legacy opening balances), DAA-16 has **no legacy backlog**:
the fix is purely prospective. From this change on, a transfer cannot commit
without its balanced journal (both GL links are validated inside the
transaction, before any movement is written).
