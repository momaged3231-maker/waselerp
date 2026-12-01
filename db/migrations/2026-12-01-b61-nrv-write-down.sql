-- Batch 6 / 6.1 — TD-16 NRV write-down (IAS 2 §28/§33).
ALTER TABLE item_warehouse_qty
  ADD COLUMN IF NOT EXISTS nrv_write_down numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nrv_last_tested_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS nrv_notes text NULL;
INSERT INTO app_settings (setting_key, setting_value) VALUES
  ('nrv_test_window_days', '90'),
  ('nrv_write_down_pct', '50')
ON CONFLICT (setting_key) DO NOTHING;
