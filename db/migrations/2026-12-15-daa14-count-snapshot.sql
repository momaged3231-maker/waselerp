-- DAA-14: stock-count temporal settlement.
-- Each counted line records WHEN its counted quantity was taken (counted_at)
-- and the stock-movement cutoff at that moment (counted_after_movement_id =
-- MAX(stock_movement_id) for the item/warehouse). At approval the book
-- quantity at count time is recomputed as:
--   expected_at_count = current_balance - SUM(quantity of movements with id > cutoff)
-- so movements before the count are (correctly) inside the expected figure,
-- movements after the count are preserved on top of the counted quantity,
-- and the applied difference compares counted vs book AT COUNT TIME.
-- Legacy lines (counted_at IS NULL, drafted before this migration) keep the
-- old frozen expected_qty behaviour.
-- Additive only — no existing column changed, no historical data rewritten.

ALTER TABLE stock_count_lines
  ADD COLUMN IF NOT EXISTS counted_at timestamptz;

ALTER TABLE stock_count_lines
  ADD COLUMN IF NOT EXISTS counted_after_movement_id bigint NOT NULL DEFAULT 0;
