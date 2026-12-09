-- Multi-barcode support: an item may carry several barcodes.
-- items.barcode stays the PRIMARY (legacy-compatible) barcode; every barcode,
-- including the primary one, is also kept here so a barcode resolves to exactly
-- one item and the POS lookup can search all of them.
CREATE TABLE IF NOT EXISTS item_barcodes (
  barcode_id  bigserial PRIMARY KEY,
  item_id     integer NOT NULL REFERENCES items(item_id) ON DELETE CASCADE,
  barcode     varchar(60) NOT NULL,
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_item_barcodes_barcode ON item_barcodes(barcode);
CREATE INDEX IF NOT EXISTS ix_item_barcodes_item ON item_barcodes(item_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_item_barcodes_primary ON item_barcodes(item_id) WHERE is_primary;

-- Backfill: the existing single barcode becomes the primary alias of its item.
INSERT INTO item_barcodes (item_id, barcode, is_primary)
SELECT i.item_id, i.barcode, true
  FROM items i
 WHERE i.barcode IS NOT NULL AND btrim(i.barcode) <> ''
ON CONFLICT (barcode) DO NOTHING;
