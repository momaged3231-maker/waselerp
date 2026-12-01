-- Batch 5 / 5.3 — TD-18: blind counts, self-approval guard, discrepancy limits.
-- Defaults preserve the legacy workflow exactly (non-blind, 2% threshold).
ALTER TABLE stock_counts
  ADD COLUMN IF NOT EXISTS blind_count boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS discrepancy_threshold_pct numeric(5,2) DEFAULT 2.00,
  ADD COLUMN IF NOT EXISTS discrepancy_reason text NULL;
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS stocktake_threshold_pct numeric(5,2) NULL;
