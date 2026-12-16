# DAA-18 — Legacy cash-movement silent-posting audit (READ-ONLY)

Date: 2026-12-17 · Scope: every registered tenant schema on the production
database. **No data was modified**; no compensating journals are created
(separate per-company decision, as with DAA-15/16/17).

## Question

Did any `cash_transactions` row commit through the old SILENT path — GL
posting enabled, the account with no GL link, and no `CASH` company mapping
to fall back on, so the movement survived with no journal and no error?

## Method

Per schema: cash rows whose account has `gl_account_id IS NULL` and no GL
journal referencing the row. The historical `CASH`-mapping fallback and
invoice-payment flows that legitimately share one invoice journal across
many movements are called out below.

## Results

- **`EnableGLPosting=true` and a `CASH` mapping present on every tenant** —
  the silent null path (`cashAccountGlId` returning null with no fallback)
  was never reachable in production: with `CASH` mapped, an unlinked account
  always fell back to the company cash account and posted a real journal.
  The defect was latent, not exercised.
- **29 candidate rows** matched the raw heuristic (unlinked account, no
  journal by `source_id`), all on demo/seeded tenants, all dated 2026-12-09,
  all **invoice-settlement movements** (description `فاتورة S-…`, linked to
  an invoice and a party). These are NOT DAA-18 silent-null cases: they are
  the sales/payment flow, where one invoice journal covers the sale and its
  cash side under `AR/INVOICE` sources rather than a per-`cash_transaction_id`
  journal. They predate and are outside the treasury write paths this change
  governs (`addTransaction` / `transfer` / `closeShift`).
- **Operational tenant `MAIN`: 0.** Every other tenant: 0 on the treasury
  paths.

## Conclusion

No legacy remediation is required for DAA-18. The fix is prospective: the
silent `number | null` is replaced by an explicit
`{ status: 'posted' | 'disabled' }` result plus a clear configuration error
when posting is enabled and neither the account nor the company `CASH`
mapping resolves — so a future misconfiguration cannot pass as a silent
journal-less success. The 29 demo rows are an invoice-flow artifact, noted
for completeness, not a defect.
