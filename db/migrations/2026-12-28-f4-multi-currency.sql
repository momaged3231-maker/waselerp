-- ================================================================== --
--  F4 — Multi-currency
--
--  The books stay in ONE base currency (currencies.is_base). Every money
--  document may be issued in another currency: it keeps its own amount for
--  printing and for the customer, while the accounting columns (invoices,
--  invoice_lines, ledger_entries, gl_entries) keep carrying the BASE value
--  at the rate of the document date.
--
--  Rate convention: rate = how many units of the base currency one unit of
--  the foreign currency is worth (EGP per USD). Base currency always = 1.
--
--  Nothing here changes the meaning of an existing money column: every
--  existing row is backfilled as "document currency = base currency, rate 1",
--  so reports, aging, statements and the reconciliation keep reading exactly
--  what they read before.
-- ================================================================== --

-- ------------------------------------------------------------------ --
--  1) Currency master: exactly one base currency per company
-- ------------------------------------------------------------------ --
INSERT INTO currencies (currency_code, name, symbol, is_base, rate)
VALUES ('EGP', 'الجنيه المصري', 'ج.م', true, 1)
ON CONFLICT (currency_code) DO NOTHING;

-- A company can never have two base currencies: the newest win would silently
-- re-price the whole ledger. Keep the row that was already flagged base (EGP
-- if several are flagged by hand) and clear the rest before the unique index.
WITH ranked AS (
  SELECT currency_code, row_number() OVER (ORDER BY is_base DESC, (currency_code = 'EGP') DESC, currency_code) AS rn
    FROM currencies
)
UPDATE currencies c
   SET is_base = (r.rn = 1)
  FROM ranked r
 WHERE r.currency_code = c.currency_code
   AND c.is_base IS DISTINCT FROM (r.rn = 1);

CREATE UNIQUE INDEX IF NOT EXISTS ux_currencies_single_base
  ON currencies ((is_base)) WHERE is_base;

-- ------------------------------------------------------------------ --
--  2) Rate history — a document is converted at the rate of ITS date,
--     not at whatever the currencies screen says today.
-- ------------------------------------------------------------------ --
CREATE TABLE IF NOT EXISTS currency_rates (
    currency_code varchar(10) NOT NULL REFERENCES currencies(currency_code) ON DELETE CASCADE,
    rate_date     date NOT NULL,
    rate          numeric(18,8) NOT NULL CHECK (rate > 0),
    source        varchar(40),
    created_by    integer,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (currency_code, rate_date)
);
CREATE INDEX IF NOT EXISTS ix_currency_rates_lookup ON currency_rates(currency_code, rate_date DESC);

-- Seed today's rate from the single rate the currencies screen already keeps,
-- so an existing company keeps converting with the number it sees there.
INSERT INTO currency_rates (currency_code, rate_date, rate, source)
SELECT c.currency_code, CURRENT_DATE, c.rate, 'seed'
  FROM currencies c
 WHERE c.is_base = false AND c.rate > 0
ON CONFLICT (currency_code, rate_date) DO NOTHING;

-- ------------------------------------------------------------------ --
--  3) FX gain / loss accounts (needed by the payment-difference posting)
-- ------------------------------------------------------------------ --
INSERT INTO gl_accounts (code, name, name_en, account_type, normal_side, parent_id, is_group, is_active, currency_code)
SELECT '4108', 'فروق العملة — أرباح', 'FX Gain', 4, 2, p.account_id, false, true, c.currency_code
  FROM (SELECT account_id FROM gl_accounts WHERE code = '4' LIMIT 1) p,
       (SELECT currency_code FROM currencies WHERE is_base = true ORDER BY currency_code LIMIT 1) c
 WHERE NOT EXISTS (SELECT 1 FROM gl_accounts WHERE code = '4108');

INSERT INTO gl_accounts (code, name, name_en, account_type, normal_side, parent_id, is_group, is_active, currency_code)
SELECT '5115', 'فروق العملة — خسائر', 'FX Loss', 5, 1, p.account_id, false, true, c.currency_code
  FROM (SELECT account_id FROM gl_accounts WHERE code = '5' LIMIT 1) p,
       (SELECT currency_code FROM currencies WHERE is_base = true ORDER BY currency_code LIMIT 1) c
 WHERE NOT EXISTS (SELECT 1 FROM gl_accounts WHERE code = '5115');

INSERT INTO gl_mappings (mapping_key, account_id, description)
SELECT 'FX_GAIN', a.account_id, 'أرباح فروق العملة'
  FROM gl_accounts a WHERE a.code = '4108'
ON CONFLICT (mapping_key) DO NOTHING;

INSERT INTO gl_mappings (mapping_key, account_id, description)
SELECT 'FX_LOSS', a.account_id, 'خسائر فروق العملة'
  FROM gl_accounts a WHERE a.code = '5115'
ON CONFLICT (mapping_key) DO NOTHING;

-- ------------------------------------------------------------------ --
--  4) Invoices: the document currency + the base mirrors of its amounts
--     invoices.<existing money column>  = BASE currency (unchanged meaning)
--     invoices.foreign_*                = the amount printed for the customer
-- ------------------------------------------------------------------ --
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS currency_code            varchar(10) NOT NULL DEFAULT 'EGP',
  ADD COLUMN IF NOT EXISTS exchange_rate            numeric(18,8) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS fx_rate_date             date,
  ADD COLUMN IF NOT EXISTS foreign_sub_total        numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_discount_amount  numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_tax_amount       numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_total_amount     numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_paid_amount      numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fx_difference            numeric(18,2) NOT NULL DEFAULT 0;

ALTER TABLE invoice_lines
  ADD COLUMN IF NOT EXISTS foreign_unit_price       numeric(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_discount_amount  numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_tax_amount       numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS foreign_line_total       numeric(18,2) NOT NULL DEFAULT 0;

-- Every document written before F4 is a base-currency document: its printed
-- amount is its accounting amount.
UPDATE invoices
   SET currency_code = COALESCE((SELECT c.currency_code FROM currencies c WHERE c.is_base ORDER BY c.currency_code LIMIT 1), 'EGP'),
       foreign_sub_total = sub_total,
       foreign_discount_amount = discount_amount,
       foreign_tax_amount = tax_amount,
       foreign_total_amount = total_amount,
       foreign_paid_amount = paid_amount,
       fx_rate_date = invoice_date::date
 WHERE foreign_total_amount = 0 AND total_amount <> 0;

UPDATE invoice_lines l
   SET foreign_unit_price = l.unit_price,
       foreign_discount_amount = l.discount_amount,
       foreign_tax_amount = l.tax_amount,
       foreign_line_total = l.line_total
  FROM invoices i
 WHERE i.invoice_id = l.invoice_id
   AND i.exchange_rate = 1
   AND l.foreign_line_total = 0;

-- ------------------------------------------------------------------ --
--  5) Vouchers (سندات القبض/الصرف) — the settlement currency and its FX
-- ------------------------------------------------------------------ --
ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS currency_code varchar(10) NOT NULL DEFAULT 'EGP',
  ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,8) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS fx_rate_date  date,
  ADD COLUMN IF NOT EXISTS base_amount   numeric(18,2),
  ADD COLUMN IF NOT EXISTS fx_difference numeric(18,2) NOT NULL DEFAULT 0;

UPDATE vouchers SET base_amount = amount WHERE base_amount IS NULL;

ALTER TABLE invoice_allocations
  ADD COLUMN IF NOT EXISTS base_amount   numeric(18,2),
  ADD COLUMN IF NOT EXISTS fx_difference numeric(18,2) NOT NULL DEFAULT 0;

UPDATE invoice_allocations SET base_amount = amount WHERE base_amount IS NULL;

-- ------------------------------------------------------------------ --
--  6) Treasury movements — an account in USD records USD, the books EGP
-- ------------------------------------------------------------------ --
ALTER TABLE cash_transactions
  ADD COLUMN IF NOT EXISTS currency_code varchar(10) NOT NULL DEFAULT 'EGP',
  ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,8) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS base_amount   numeric(18,2);

-- Every movement written before F4 was booked in the base currency at rate 1;
-- new movements take the currency of their treasury account.
UPDATE cash_transactions SET base_amount = amount WHERE base_amount IS NULL;
