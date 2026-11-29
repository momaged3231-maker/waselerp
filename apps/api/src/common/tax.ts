import { PoolClient } from 'pg';

export interface ResolvedTaxCategory {
  tax_category_id: number;
  code: string;
  rate: number;
}

/**
 * SALES-026 — 3-layer tax category resolution.
 * Fallback: line → item → party → default (`standard`, normally 15%).
 * Returns a concrete category (never undefined); callers set `tax_pct = rate`.
 */
export async function resolveTaxCategory(
  client: PoolClient,
  params: {
    lineCategoryId?: number | null;
    itemCategoryId?: number | null;
    partyCategoryId?: number | null;
  },
): Promise<ResolvedTaxCategory> {
  const id = params.lineCategoryId ?? params.itemCategoryId ?? params.partyCategoryId
    ?? (await oneDefaultId(client));
  if (id) {
    const r = await client.query<ResolvedTaxCategory>(
      `SELECT tax_category_id, code, rate::numeric AS rate FROM tax_categories
        WHERE tax_category_id = $1::int AND is_active = true`, [id]);
    if (r.rows.length) {
      return { ...r.rows[0], rate: Number(r.rows[0].rate) };
    }
  }
  // last resort: any default category; if none, standard P&L 15 (never throw — preserves legacy invoices)
  const d = await client.query<ResolvedTaxCategory>(
    `SELECT tax_category_id, code, rate::numeric AS rate FROM tax_categories
      WHERE is_default = true AND is_active = true ORDER BY tax_category_id LIMIT 1`, []);
  if (d.rows.length) return { ...d.rows[0], rate: Number(d.rows[0].rate) };
  return { tax_category_id: 0, code: 'standard', rate: 15 };
}

async function oneDefaultId(client: PoolClient): Promise<number | null> {
  const r = await client.query<{ tax_category_id: number }>(
    `SELECT tax_category_id FROM tax_categories WHERE is_default=true AND is_active=true ORDER BY tax_category_id LIMIT 1`, []);
  return r.rows.length ? Number(r.rows[0].tax_category_id) : null;
}
