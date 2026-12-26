-- F2 — invoices.due_date was never written by any path, so every invoice was
-- "due" on the day it was issued: aging showed every invoice overdue from
-- day one and a customer on a credit limit was blocked the next day.
-- The due date now comes from the party's payment terms (days from the
-- document date), which had nowhere to live: add the column.
ALTER TABLE parties ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0
  CHECK (payment_terms_days >= 0);

COMMENT ON COLUMN parties.payment_terms_days IS
  'F2 — credit days granted to this party; the invoice due date is the document date plus these days.';
