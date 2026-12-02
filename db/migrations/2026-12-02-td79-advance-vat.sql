-- Batch 6 / TD-79 — VAT on customer advances (prospective only; no backfill).
ALTER TABLE customer_advances
  ADD COLUMN IF NOT EXISTS vat_amount numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS advance_invoice_ref varchar(60) NULL;
-- Existing 2111 balances keep vat_amount = 0 (no retrospective effect).
-- VAT rate correction: Egypt general rate = 14% (15% was ZATCA Saudi).
UPDATE tax_categories SET rate = 14.00 WHERE code = 'standard';
