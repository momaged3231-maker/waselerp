import { PoolClient } from 'pg';

export interface EffectivePrice {
  price: number;
  version_id: number;
  version_item_id: number;
}

/**
 * SALES-022 — price of an item/unit inside the active version of a price list
 * that covers `atDate`. Returns null when no version applies or the item is
 * not priced in that version; callers must fall back to their old behaviour.
 */
export async function getEffectivePrice(
  client: PoolClient,
  params: { itemId: number; unitId: number; priceListId: number; atDate: string },
): Promise<EffectivePrice | null> {
  const { rows } = await client.query<any>(
    `SELECT plvi.price, plvi.version_id, plvi.version_item_id
       FROM price_list_versions plv
       JOIN price_list_version_items plvi ON plvi.version_id = plv.version_id
      WHERE plv.price_list_id = $1::int
        AND plv.status = 2
        AND plv.effective_from <= $4::date
        AND (plv.effective_to IS NULL OR plv.effective_to >= $4::date)
        AND plvi.item_id = $2::int AND plvi.unit_id = $3::int
      ORDER BY plv.effective_from DESC
      LIMIT 1`,
    [params.priceListId, params.itemId, params.unitId, params.atDate],
  );
  if (!rows.length) return null;
  return {
    price: Number(rows[0].price),
    version_id: Number(rows[0].version_id),
    version_item_id: Number(rows[0].version_item_id),
  };
}
