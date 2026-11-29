-- Batch 2 / B2.1 — TD-71 (2108 is an asset, move it into 11xx) + TD-72
-- (customer advances must remember which cash/bank account funded them).
-- account_id is NEVER changed: gl_entries / gl_mappings reference the id,
-- so every historical journal stays intact; only the code shown in reports
-- changes. Fresh databases get 1112 directly from seed.ts.
UPDATE gl_accounts SET code = '1112' WHERE code = '2108';

ALTER TABLE customer_advances
  ADD COLUMN IF NOT EXISTS cash_account_id integer REFERENCES cash_accounts(cash_account_id);

-- Legacy advances all used the main cash account (GL 1101). Keep their
-- original classification instead of inventing a bank account.
UPDATE customer_advances
   SET cash_account_id = (
     SELECT ca.cash_account_id FROM cash_accounts ca
     JOIN gl_accounts a ON a.account_id = ca.gl_account_id
     WHERE a.code = '1101' LIMIT 1
   )
 WHERE cash_account_id IS NULL;
