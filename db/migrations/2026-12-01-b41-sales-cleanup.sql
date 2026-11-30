-- Batch 4 / 4.1 — TD-06: customer-level price-list and discount defaults.
-- NULL means "no fallback" (fallback resolution itself is SALES-025, later).
ALTER TABLE customer_groups
  ADD COLUMN IF NOT EXISTS default_price_list_id integer REFERENCES price_lists(price_list_id),
  ADD COLUMN IF NOT EXISTS default_trade_discount_pct numeric(5,2)
    CHECK (default_trade_discount_pct BETWEEN 0 AND 100);
