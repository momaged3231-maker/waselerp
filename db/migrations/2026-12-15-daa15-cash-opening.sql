-- DAA-15: cash account opening balances post a GL journal (in treasury.slice
-- createAccount, same transaction). This migration only adds the idempotency
-- key column used to make account creation replay/concurrency-safe.
-- Additive only — no existing data changed. Legacy accounts are NOT touched
-- (see docs/audit/DAA15-LEGACY-OPENING-BALANCES.md for the read-only audit).

ALTER TABLE cash_accounts
  ADD COLUMN IF NOT EXISTS gl_account_id integer REFERENCES gl_accounts(account_id);

ALTER TABLE cash_accounts
  ADD COLUMN IF NOT EXISTS client_request_id varchar(80);

CREATE UNIQUE INDEX IF NOT EXISTS ux_cash_accounts_client_request
  ON cash_accounts (branch_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
