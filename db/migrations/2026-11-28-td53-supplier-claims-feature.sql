-- TD-53/54 Phase 3 — supplier claims: journal link + cancellation + idempotency,
-- and the rejection→claim link (complete feature in one migration).
-- supplier_claims table already exists from 2026-11-17-purchases-cycle.sql.

ALTER TABLE supplier_claims
  ADD COLUMN IF NOT EXISTS client_request_id varchar(64),
  ADD COLUMN IF NOT EXISTS journal_id bigint NULL REFERENCES gl_journals(journal_id),
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason text NULL,
  ADD COLUMN IF NOT EXISTS cancel_journal_id bigint NULL REFERENCES gl_journals(journal_id);

CREATE UNIQUE INDEX IF NOT EXISTS ux_sc_claim_client_request
  ON supplier_claims(client_request_id)
  WHERE client_request_id IS NOT NULL;

ALTER TABLE purchase_rejections
  ADD COLUMN IF NOT EXISTS claim_id bigint NULL REFERENCES supplier_claims(claim_id);

CREATE INDEX IF NOT EXISTS ix_pr_claim ON purchase_rejections(claim_id);
