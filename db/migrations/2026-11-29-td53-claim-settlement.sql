-- TD-53/54 Phase 4+5 — claim settlement (replacement / cn / cash) + AP→advance.
-- One feature, one migration.
ALTER TABLE supplier_claims
  ADD COLUMN IF NOT EXISTS settlement_mode smallint NULL,   -- 1 replacement, 2 cn, 3 cash
  ADD COLUMN IF NOT EXISTS settled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS settlement_journal_id bigint NULL REFERENCES gl_journals(journal_id),
  ADD COLUMN IF NOT EXISTS settlement_ref text NULL;

-- status 1 open, 4 cancelled, 5 settled (no DB enum — smallint with documented values)
COMMENT ON COLUMN supplier_claims.status IS '1=open, 4=cancelled, 5=settled';
