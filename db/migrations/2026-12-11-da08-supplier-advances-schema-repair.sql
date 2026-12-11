-- 2026-12-11-da08-supplier-advances-schema-repair.sql
-- DAA-08 Schema Repair: Add missing columns to supplier_advances table
-- This migration adds columns that were missing from the original purchases-cycle migration

-- Add missing columns to supplier_advances
ALTER TABLE supplier_advances 
  ADD COLUMN IF NOT EXISTS created_by integer REFERENCES users(user_id),
  ADD COLUMN IF NOT EXISTS cash_account_id integer REFERENCES cash_accounts(cash_account_id),
  ADD COLUMN IF NOT EXISTS client_request_id varchar(64),
  ADD COLUMN IF NOT EXISTS journal_id bigint REFERENCES gl_journals(journal_id);

-- Ensure advance_date is NOT NULL (in case date migration missed it)
UPDATE supplier_advances SET advance_date = created_at::date WHERE advance_date IS NULL;
ALTER TABLE supplier_advances ALTER COLUMN advance_date SET NOT NULL;

-- Add indexes for performance
CREATE INDEX IF NOT EXISTS ix_supplier_advances_created_by ON supplier_advances(created_by);
CREATE INDEX IF NOT EXISTS ix_supplier_advances_journal ON supplier_advances(journal_id);
