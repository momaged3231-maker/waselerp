/**
 * Supplier claims and the supplier subledger.
 *
 * A claim's create journal is Dr «ذمم مطالبات الموردين» / Cr INVENTORY — it never
 * touches AP 2101, so the supplier subledger must not move at create. It moves
 * only at the settlement that debits the payable («من الذمم»), and stays still
 * for the cash and replacement settlements, which never touch AP.
 *
 * The whole run happens inside one transaction that is rolled back at the end,
 * so it can be pointed at a real company schema without leaving anything behind.
 *
 * Run:  DATABASE_URL=... CLAIM_TEST_SCHEMA=tenant_79dytd npm run test:claim-subledger
 */
import { Client } from 'pg';
import { SupplierClaimsService } from '../../src/modules/purchases/supplier-claims.slice';

const CONNECTION = process.env.DATABASE_URL ?? null;
const SCHEMA = process.env.CLAIM_TEST_SCHEMA ?? 'public';
const BRANCH_ID = Number(process.env.CLAIM_TEST_BRANCH ?? 1);
const MANAGED = CONNECTION
  ? /sslmode=require|pooler\.|supabase\.|neon\.tech|render\.com/i.test(CONNECTION)
  : /pooler\.|supabase\.|neon\.tech|render\.com/i.test(process.env.PGHOST ?? '');

const round2 = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

let results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

/** The service only needs these four calls; everything runs on the one client. */
function makeDb(client: Client) {
  return {
    query: async (...a: any[]) => (await client.query(...(a as [any]))).rows,
    one: async (...a: any[]) => (await client.query(...(a as [any]))).rows[0],
    transaction: (fn: any) => fn(client),
    nextNumber: async (_client: Client, key: string) => {
      const { rows } = await client.query<{ last_number: string }>(
        `INSERT INTO number_sequences (sequence_key, last_number) VALUES ($1, 1)
         ON CONFLICT (sequence_key) DO UPDATE SET last_number = number_sequences.last_number + 1
         RETURNING last_number`,
        [key],
      );
      return Number(rows[0].last_number);
    },
  } as any;
}

async function main() {
  const client = new Client(CONNECTION
    ? { connectionString: CONNECTION, ssl: MANAGED ? { rejectUnauthorized: false } : undefined }
    : {
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
      ssl: MANAGED ? { rejectUnauthorized: false } : undefined,
    });
  await client.connect();
  const svc = new SupplierClaimsService(makeDb(client) as any);
  const user = { userId: 1, userName: 'test', permissions: [] } as any;

  const scalar = async (sql: string, params: any[] = []) =>
    Number((await client.query(sql, params)).rows[0]?.v ?? 0);

  /** Supplier subledger and AP 2101, summed exactly as the reconciliation report does. */
  const snapshot = async () => {
    const subsidiary = await scalar(
      `SELECT COALESCE(SUM(CASE WHEN l.direction = 1 THEN l.amount ELSE -l.amount END), 0) AS v
         FROM parties p JOIN ledger_entries l ON l.party_id = p.party_id
        WHERE p.party_type IN (2, 3)`,
    );
    const ap = await scalar(
      `SELECT COALESCE(SUM(e.debit - e.credit), 0) AS v
         FROM gl_entries e JOIN gl_accounts a ON a.account_id = e.account_id
        WHERE a.code = '2101'`,
    );
    return { subsidiary: round2(subsidiary), ap: round2(ap), gap: round2(subsidiary - ap) };
  };

  /** Inventory control account (1104) and the stock value it must agree with. */
  const inventory = async () => {
    const gl = await scalar(
      `SELECT COALESCE(SUM(e.debit - e.credit), 0) AS v
         FROM gl_entries e JOIN gl_accounts a ON a.account_id = e.account_id
        WHERE a.code = '1104'`,
    );
    const stock = await scalar(
      `SELECT COALESCE(SUM(q.on_hand_qty * q.avg_cost) - SUM(q.nrv_write_down), 0) AS v
         FROM item_warehouse_qty q JOIN warehouses w ON w.warehouse_id = q.warehouse_id
        WHERE w.branch_id = $1`,
      [BRANCH_ID],
    );
    return { gl: round2(gl), stock: round2(stock), gap: round2(gl - stock) };
  };

  const ledgerRows = async (reference: string) => (await client.query(
    `SELECT direction, entry_type, amount FROM ledger_entries WHERE reference_no = $1 ORDER BY ledger_entry_id`,
    [reference],
  )).rows.map((row: any) => ({
    direction: Number(row.direction), entryType: Number(row.entry_type), amount: round2(Number(row.amount)),
  }));

  await client.query(`SET search_path TO ${SCHEMA}`);
  await client.query('BEGIN');
  try {
    const party = await client.query(
      `SELECT party_id FROM parties WHERE party_type = 2 AND branch_id = $1 ORDER BY party_id LIMIT 1`, [BRANCH_ID]);
    if (!party.rows.length) throw new Error(`no supplier party in ${SCHEMA} branch ${BRANCH_ID}`);
    const partyId = Number(party.rows[0].party_id);
    const cash = await client.query(
      `SELECT cash_account_id FROM cash_accounts WHERE branch_id = $1 ORDER BY cash_account_id LIMIT 1`, [BRANCH_ID]);
    const cashAccountId = cash.rows.length ? Number(cash.rows[0].cash_account_id) : null;

    const base = await snapshot();
    console.log(`[claim-subledger] ${SCHEMA} baseline: supplier ledger ${base.subsidiary} vs AP 2101 ${base.ap} (gap ${base.gap})`);

    // ---- 1. create moves neither AP nor the supplier ledger -----------------
    const created = await svc.create({ partyId, claimAmount: 500, claimType: 1, notes: 'test claim' }, user, BRANCH_ID, '127.0.0.1');
    check('create writes no supplier ledger row', (await ledgerRows(created.claimNo)).length === 0);
    let now = await snapshot();
    check('create leaves AP 2101 alone', round2(now.ap - base.ap) === 0, `moved ${round2(now.ap - base.ap)}`);
    check('create keeps the reconciliation gap unchanged', now.gap === base.gap, `gap ${now.gap}`);

    // ---- 2. settling from the payable moves AP and the ledger together ------
    await svc.settle(created.claimId, { mode: 'cn' }, user, BRANCH_ID, '127.0.0.1');
    const settledRows = await ledgerRows(created.claimNo);
    check('settling from the payable writes one supplier debit',
      settledRows.length === 1 && settledRows[0].direction === 1 && settledRows[0].entryType === 3 && settledRows[0].amount === 500,
      JSON.stringify(settledRows));
    now = await snapshot();
    check('settling from the payable debits AP 2101 by the claim amount',
      round2(now.ap - base.ap) === 500, `moved ${round2(now.ap - base.ap)}`);
    check('settling from the payable moves the supplier ledger by the same amount',
      round2(now.subsidiary - base.subsidiary) === 500, `moved ${round2(now.subsidiary - base.subsidiary)}`);
    check('reconciliation still ties after settling from the payable', now.gap === base.gap, `gap ${now.gap}`);

    // ---- 3. cash settlement moves neither ----------------------------------
    if (cashAccountId) {
      const cashClaim = await svc.create({ partyId, claimAmount: 300, claimType: 1 }, user, BRANCH_ID, '127.0.0.1');
      const before = await snapshot();
      await svc.settle(cashClaim.claimId, { mode: 'cash', cashAccountId }, user, BRANCH_ID, '127.0.0.1');
      check('cash settlement writes no supplier ledger row', (await ledgerRows(cashClaim.claimNo)).length === 0);
      now = await snapshot();
      check('cash settlement leaves AP 2101 alone', round2(now.ap - before.ap) === 0, `moved ${round2(now.ap - before.ap)}`);
      check('cash settlement leaves the supplier ledger alone',
        round2(now.subsidiary - before.subsidiary) === 0, `moved ${round2(now.subsidiary - before.subsidiary)}`);
      check('reconciliation still ties after a cash settlement', now.gap === base.gap, `gap ${now.gap}`);
    } else {
      console.log('[claim-subledger] no cash account in this branch — cash settlement case skipped');
    }

    // ---- 4. replacement settlement moves neither ---------------------------
    const replaceClaim = await svc.create({ partyId, claimAmount: 200, claimType: 1 }, user, BRANCH_ID, '127.0.0.1');
    const beforeReplace = await snapshot();
    await svc.settle(replaceClaim.claimId, { mode: 'replacement' }, user, BRANCH_ID, '127.0.0.1');
    check('replacement settlement writes no supplier ledger row', (await ledgerRows(replaceClaim.claimNo)).length === 0);
    now = await snapshot();
    check('replacement settlement leaves AP 2101 alone',
      round2(now.ap - beforeReplace.ap) === 0, `moved ${round2(now.ap - beforeReplace.ap)}`);
    check('replacement settlement leaves the supplier ledger alone',
      round2(now.subsidiary - beforeReplace.subsidiary) === 0, `moved ${round2(now.subsidiary - beforeReplace.subsidiary)}`);
    check('reconciliation still ties after a replacement settlement', now.gap === base.gap, `gap ${now.gap}`);

    // ---- 5. cancelling a claim that never moved AP writes no mirror --------
    const cancelClaim = await svc.create({ partyId, claimAmount: 100, claimType: 1 }, user, BRANCH_ID, '127.0.0.1');
    const beforeCancel = await snapshot();
    await svc.cancel(cancelClaim.claimId, { cancelReason: 'test cancel' }, user, BRANCH_ID, '127.0.0.1');
    check('cancelling an unsettled claim writes no mirror row', (await ledgerRows(cancelClaim.claimNo)).length === 0);
    now = await snapshot();
    check('cancelling an unsettled claim leaves the supplier ledger alone',
      round2(now.subsidiary - beforeCancel.subsidiary) === 0, `moved ${round2(now.subsidiary - beforeCancel.subsidiary)}`);
    check('reconciliation still ties after cancelling an unsettled claim', now.gap === base.gap, `gap ${now.gap}`);
    // ---- 6. a money claim never touches inventory --------------------------
    const invBase = await inventory();
    await svc.create({ partyId, claimAmount: 120, claimType: 3, notes: 'test price difference' }, user, BRANCH_ID, '127.0.0.1');
    const invAfterMoney = await inventory();
    check('a price-difference claim leaves the inventory control account alone',
      round2(invAfterMoney.gl - invBase.gl) === 0, `moved ${round2(invAfterMoney.gl - invBase.gl)}`);
    check('a price-difference claim leaves the stock value alone',
      round2(invAfterMoney.stock - invBase.stock) === 0, `moved ${round2(invAfterMoney.stock - invBase.stock)}`);
    check('inventory and stock still agree after a price-difference claim', invAfterMoney.gap === invBase.gap);

    // ---- 7. a goods claim takes stock out and credits inventory by the same value
    const receipt = await client.query<any>(
      `SELECT r.receipt_id, l.unit_cost
         FROM purchase_receipts r JOIN purchase_receipt_lines l ON l.receipt_id = r.receipt_id
        WHERE r.party_id = $1 AND l.unit_cost > 0 ORDER BY r.receipt_id, l.line_id LIMIT 1`,
      [partyId],
    );
    if (receipt.rows.length) {
      const row = receipt.rows[0];
      const qty = 2;
      const stockValue = round2(qty * Number(row.unit_cost));
      const before = await inventory();
      await svc.create({
        partyId, claimAmount: stockValue, claimType: 1, receiptId: Number(row.receipt_id), claimedQty: qty,
        notes: 'test damaged goods',
      }, user, BRANCH_ID, '127.0.0.1');
      const after = await inventory();
      check('a goods claim takes the stock value out of inventory',
        round2(after.stock - before.stock) === -stockValue, `moved ${round2(after.stock - before.stock)} expected ${-stockValue}`);
      check('a goods claim credits the inventory control account by the same value',
        round2(after.gl - before.gl) === -stockValue, `moved ${round2(after.gl - before.gl)} expected ${-stockValue}`);
      check('inventory and stock still agree after a goods claim', after.gap === before.gap,
        `gap ${after.gap} was ${before.gap}`);

      const beforeOver = await inventory();
      await svc.create({
        partyId, claimAmount: round2(stockValue + 75), claimType: 1, receiptId: Number(row.receipt_id), claimedQty: qty,
        notes: 'test damaged goods with a price difference',
      }, user, BRANCH_ID, '127.0.0.1');
      const afterOver = await inventory();
      check('only the stock value of an over-valued claim leaves inventory',
        round2(afterOver.gl - beforeOver.gl) === -stockValue, `moved ${round2(afterOver.gl - beforeOver.gl)} expected ${-stockValue}`);
      check('inventory and stock still agree after an over-valued claim', afterOver.gap === beforeOver.gap);
    } else {
      console.log('[claim-subledger] no receipt line for this supplier — goods-claim cases skipped');
    }
  } catch (error: any) {
    check('run completed without throwing', false, error?.message ?? String(error));
  } finally {
    // Nothing this test did is kept: it is a probe of a real schema.
    await client.query('ROLLBACK');
    await client.end();
  }

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log(failed.map((row) => `  ❌ ${row.name}${row.detail ? ' — ' + row.detail : ''}`).join('\n'));
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('[claim-subledger] error:', error);
  process.exit(1);
});
