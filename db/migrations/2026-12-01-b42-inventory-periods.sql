-- Batch 4 / 4.2 — TD-14 unique serial per inbound movement + TD-25 period status.
-- Verified before: stock_movements.move_type is the direction column; inbound
-- codes are 1/3/5/7/9/10 (purchase, salesReturn, transferIn, countGain, opening,
-- adjustment). Duplicate check on inbound serial_no returned 0 rows.
CREATE UNIQUE INDEX IF NOT EXISTS ux_stock_movements_serial_in
  ON stock_movements (serial_no)
  WHERE serial_no IS NOT NULL AND move_type IN (1, 3, 5, 7, 9, 10);

ALTER TABLE periods
  ADD COLUMN IF NOT EXISTS status smallint NOT NULL DEFAULT 1, -- 1 open, 2 closed, 3 filed, 4 hard_closed
  ADD COLUMN IF NOT EXISTS filed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS filing_reference varchar(100) NULL;

UPDATE periods SET status = 2 WHERE is_closed = true AND status = 1;
