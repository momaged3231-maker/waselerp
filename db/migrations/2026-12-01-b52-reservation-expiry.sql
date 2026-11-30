-- Batch 5 / 5.2 — TD-02: reservation expiry for confirmed sales orders.
-- Defaults are NULL: existing orders are untouched and never expire.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS reservation_expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reservation_released_at timestamptz NULL;
INSERT INTO app_settings (setting_key, setting_value)
VALUES ('reservation_expiry_days', '90')
ON CONFLICT (setting_key) DO NOTHING;
