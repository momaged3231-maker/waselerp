-- F10 — logo and signature on the printed invoice.
--
-- Both are optional and empty means "print exactly as before": a company with
-- no images must get byte-for-byte the same paper it gets today. A print
-- profile may override the company default, the same way its other switches
-- (tax line, branch name, customer name, totals) already do.
ALTER TABLE print_profiles ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE print_profiles ADD COLUMN IF NOT EXISTS signature_url text;
