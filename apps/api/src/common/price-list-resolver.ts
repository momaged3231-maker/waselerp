import { PoolClient } from 'pg';

export interface PriceListResolutionParams {
  customerId?: number;
  branchId: number;
  explicitPriceListId?: number;
}

/**
 * SALES-025 — resolve the price list that applies to a document:
 * explicit → customer → customer group → branch → company → null.
 * Every step is a single indexed lookup; null means "no list, keep legacy pricing".
 */
export async function resolvePriceListId(
  client: PoolClient,
  params: PriceListResolutionParams,
): Promise<number | null> {
  if (params.explicitPriceListId) return Number(params.explicitPriceListId);

  if (params.customerId) {
    const party = await client.query<{ default_price_list_id: number | null }>(
      'SELECT default_price_list_id FROM parties WHERE party_id=$1::int', [params.customerId]);
    if (party.rows.length && party.rows[0].default_price_list_id != null) {
      return Number(party.rows[0].default_price_list_id);
    }
    const group = await client.query<{ default_price_list_id: number | null }>(
      `SELECT g.default_price_list_id
         FROM parties p JOIN customer_groups g ON g.customer_group_id = p.customer_group_id
        WHERE p.party_id=$1::int`, [params.customerId]);
    if (group.rows.length && group.rows[0].default_price_list_id != null) {
      return Number(group.rows[0].default_price_list_id);
    }
  }

  const branch = await client.query<{ default_price_list_id: number | null }>(
    'SELECT default_price_list_id FROM branches WHERE branch_id=$1::int', [params.branchId]);
  if (branch.rows.length && branch.rows[0].default_price_list_id != null) {
    return Number(branch.rows[0].default_price_list_id);
  }

  const company = await client.query<{ setting_value: string | null }>(
    "SELECT setting_value FROM app_settings WHERE setting_key='default_price_list_id'");
  const value = company.rows[0]?.setting_value;
  return value && /^\d+$/.test(value) ? Number(value) : null;
}
