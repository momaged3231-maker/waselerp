-- Batch 2 / B2.3 — TD-57 (deprecate max_charge), TD-58 (explicit expired
-- warranty override), TD-59 (lead closed_at + closed-cohort summary).

-- TD-57 — keep the column for historical reports, but stop writing to it.
COMMENT ON COLUMN maintenance_tickets.max_charge IS
  'DEPRECATED (TD-57, 2026-11-30) — dead field, not validated, not used in calculations. Do not populate. Preserved for historical data only.';

-- TD-58 — distinguish an expired-warranty charge from a normal warranty charge.
ALTER TABLE maintenance_tickets
  ADD COLUMN IF NOT EXISTS expired_warranty_override boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expired_warranty_override_reason text NULL;

-- TD-59 — closure timestamp for won/lost leads.
ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS closed_at timestamptz NULL;
UPDATE crm_leads
   SET closed_at = COALESCE(converted_at, updated_at, created_at)
 WHERE stage IN (5, 6) AND closed_at IS NULL;
