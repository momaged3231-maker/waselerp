-- Batch 5 / 5.4 — TD-17 FEFO hard block + expiry alerts.
ALTER TABLE items
  ADD COLUMN IF NOT EXISTS track_expiry boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expiry_warning_days integer NOT NULL DEFAULT 90;
UPDATE items SET track_expiry = true
WHERE EXISTS (
  SELECT 1 FROM stock_movements sm
   WHERE sm.item_id = items.item_id
     AND sm.expiry_date IS NOT NULL
     AND sm.move_type IN (1, 3, 5, 7, 9, 10)
);
