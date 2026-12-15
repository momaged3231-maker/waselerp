# DAA-15 — Legacy opening-balance audit (READ-ONLY)

Date: 2026-12-15 · Scope: every registered tenant schema on the production
database (25 schemas listed; `public`/`tenant_template` excluded from the
per-tenant list, MAIN included). **No data was modified by this audit.**
Compensating journals for legacy accounts are explicitly out of scope for
DAA-15 and need a separate, approved remediation decision per tenant.

## Method

For each schema: cash accounts with `opening_balance > 0`, whether an opening
journal exists (`gl_journals.source_type='opening_balance'` with
`source_id = cash_account_id`), whether a legacy opening cash-transaction row
exists (`cash_transactions.description='رصيد افتتاحي'`), the GL link, and the
linked GL account's current balance.

## Headline results

- **19 accounts** with `opening_balance > 0` across all tenants.
- **18 legacy accounts have NO opening journal** (total opening-balance value
  **2,259,000.00**). The single account WITH a journal is a post-fix test
  account created 2026-12-15 (`DSKUCR` #9, 5,000) — evidence the new flow works.
- **17 of the 18 legacy accounts have no GL link at all** (`gl_account_id` is
  NULL) — they are seeded/demo tenants (3UDHDZ, 4KR8RV, 4SSBD2, 6YDRM3,
  7W97QN, B6PWBC, G4T5C2, KUVMWG). The only GL-linked legacy account is the
  DAA-15 probe account on the scratch tenant `DSKUCR` (#8, GL 82, balance 0).
- **All 18 legacy accounts carry the old opening cash-transaction row**, so
  their displayed drawer balance today double-counts the opening amount
  (`opening_balance` column + the opening transaction are both summed by
  `accounts()`/`accountStatement()`/`bankSummary()`).
- **Operational tenant `MAIN`: 0 accounts with opening_balance > 0** — the
  production company is unaffected by legacy opening balances.

## Detail (legacy accounts without an opening journal)

| Tenant | Acct | Name | Opening | GL link | Legacy opening txn |
|---|---|---|---|---|---|
| 3UDHDZ | 2 | البنك الأهلي — المطعم | 120,000 | — | yes |
| 4KR8RV | 2 | البنك الأهلي — المعرض | 450,000 | — | yes |
| 4KR8RV | 4 | خزينة مخزن مدينة نصر | 12,000 | — | yes |
| 4KR8RV | 5 | بنك مصر — المخزن | 200,000 | — | yes |
| 4SSBD2 | 2 | بنك الإسكندرية — الغردقة | 220,000 | — | yes |
| 6YDRM3 | 2 | بنك مصر — الأمانة | 130,000 | — | yes |
| 6YDRM3 | 3 | محفظة Vodafone Cash | 5,000 | — | yes |
| 7W97QN | 2 | بنك مصر — الأناقة | 70,000 | — | yes |
| B6PWBC | 2 | بنك CIB — وسط البلد | 90,000 | — | yes |
| B6PWBC | 4 | خزينة المعادي | 6,000 | — | yes |
| DSKUCR | 8 | خزينة DAA15P 419322 (probe) | 5,000 | 82 | yes |
| G4T5C2 | 2 | بنك القاهرة — المعادي | 150,000 | — | yes |
| G4T5C2 | 4 | فودافون كاش — تك زون | 8,000 | — | yes |
| G4T5C2 | 5 | خزينة فرع المقطم | 18,000 | — | yes |
| G4T5C2 | 6 | بنك القاهرة — المقطم | 70,000 | — | yes |
| KUVMWG | 2 | البنك الأهلي — الفندق | 500,000 | — | yes |
| KUVMWG | 4 | خزينة استقبال الساحل | 25,000 | — | yes |
| KUVMWG | 5 | بنك القاهرة — الساحل | 180,000 | — | yes |

## Recommended remediation (separate decision — NOT done here)

For any tenant that goes live with these accounts: link a GL account, post a
dated opening journal per account (Dr GL cash / Cr retained earnings) through
`posting.ts` with an explicit reason, and neutralize the legacy opening
cash-transaction row's double-count (e.g. reverse it as a dated correction) —
each tenant confirmed individually. Until then their pre-fix displayed drawer
balances overstate by exactly the opening amount.
