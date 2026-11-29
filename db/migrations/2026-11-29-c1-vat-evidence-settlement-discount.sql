-- Batch 3 / C1 — PURCH-035 (VAT evidence on purchase invoices) +
-- SALES-020 (per-customer settlement discount terms).
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS supplier_e_invoice_uuid varchar(100),
  ADD COLUMN IF NOT EXISTS supplier_tax_registration varchar(50);

ALTER TABLE parties
  ADD COLUMN IF NOT EXISTS settlement_discount_terms jsonb NULL;

ALTER TABLE invoice_allocations
  ADD COLUMN IF NOT EXISTS discount_amount numeric(18,2) NOT NULL DEFAULT 0;
