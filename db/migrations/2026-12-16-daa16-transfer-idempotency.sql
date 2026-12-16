-- DAA-16: treasury transfer idempotency. A transfer writes a paired
-- in/out cash_transactions row; both rows carry the caller's
-- client_request_id so a replayed or concurrent duplicate submission
-- returns the original group instead of a second pair (+ second journal).
-- Additive only — historical rows untouched (client_request_id NULL).

ALTER TABLE cash_transactions
  ADD COLUMN IF NOT EXISTS client_request_id varchar(80);

CREATE UNIQUE INDEX IF NOT EXISTS ux_cash_tx_client_request_dir
  ON cash_transactions (branch_id, client_request_id, direction)
  WHERE client_request_id IS NOT NULL;
