-- DAA-14b: commit-order-safe count cutoff.
-- The movement-id cutoff alone is not commit order: a transaction can take a
-- low movement id, stay open, and commit after a higher-id transaction and
-- after the count snapshot (PostgreSQL sequence values are assigned at INSERT
-- regardless of commit order). Lines therefore also store the pg snapshot at
-- count time (xmin/xmax/xip list). At approval, a movement counts as
-- "after the count" iff its xmin was NOT visible in that snapshot
-- (xmin >= xmax OR xmin IN xip) — which includes exactly the delayed-commit
-- case. NULL snapshot columns = legacy lines fall back to the id cutoff.
-- Additive only.

ALTER TABLE stock_count_lines
  ADD COLUMN IF NOT EXISTS counted_snapshot_xmin bigint;

ALTER TABLE stock_count_lines
  ADD COLUMN IF NOT EXISTS counted_snapshot_xmax bigint;

ALTER TABLE stock_count_lines
  ADD COLUMN IF NOT EXISTS counted_snapshot_xip bigint[] NOT NULL DEFAULT '{}';
