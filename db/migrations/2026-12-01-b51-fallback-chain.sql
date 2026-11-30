-- Batch 5 / 5.1 — SALES-025 price-list fallback chain.
-- All defaults are NULL: existing documents keep their current pricing.
ALTER TABLE parties
  ADD COLUMN IF NOT EXISTS default_price_list_id integer REFERENCES price_lists(price_list_id);
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS default_price_list_id integer REFERENCES price_lists(price_list_id);
INSERT INTO app_settings (setting_key, setting_value)
VALUES ('default_price_list_id', NULL)
ON CONFLICT (setting_key) DO NOTHING;
