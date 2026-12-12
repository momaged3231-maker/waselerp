-- DAA-08 Reversal: Add reversal/cancel tracking columns for supplier advances
-- Enables auditable reversal of applications and cancellation of advances

-- Applications: track reversal
ALTER TABLE supplier_advance_applications
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reverse_journal_id bigint NULL REFERENCES gl_journals(journal_id),
  ADD COLUMN IF NOT EXISTS reverse_client_request_id varchar(64),
  ADD COLUMN IF NOT EXISTS reverse_reason text,
  ADD COLUMN IF NOT EXISTS reversed_by integer NULL REFERENCES users(user_id);

-- Advances: track cancellation
ALTER TABLE supplier_advances
  ADD COLUMN IF NOT EXISTS cancel_journal_id bigint NULL REFERENCES gl_journals(journal_id),
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS cancel_client_request_id varchar(64),
  ADD COLUMN IF NOT EXISTS cancelled_by integer NULL REFERENCES users(user_id);

-- Idempotency: unique partial indexes
CREATE UNIQUE INDEX IF NOT EXISTS ux_supp_adv_app_reverse_req 
  ON supplier_advance_applications(reverse_client_request_id) 
  WHERE reverse_client_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_supp_adv_cancel_req 
  ON supplier_advances(cancel_client_request_id) 
  WHERE cancel_client_request_id IS NOT NULL;

-- Performance: active applications lookup
CREATE INDEX IF NOT EXISTS ix_supp_adv_app_active 
  ON supplier_advance_applications(advance_id) WHERE reversed_at IS NULL;
