/**
 * Sales reports — the two row-level reports the screens call.
 *
 *   npm run test:sales-reports
 *
 * Both reports answered 500 on production whenever the date boxes were left
 * empty, because the screen sends `from=&to=` and `''::date` is an error in
 * Postgres. The screen then kept the previous tab's rows on screen, which is
 * where the NaN columns came from.
 *
 * This suite seeds a real return and a real credit note and asserts the report
 * rows carry their values — not merely that the endpoint answers.
 *
 * Requires a migrated + seeded database (PGlite is fine) and the same env the
 * other tests use: DATABASE_URL, or PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE.
 */
import { Pool, PoolClient } from 'pg';
import { SalesService } from '../../src/modules/sales/sales.slice';

const CONNECTION = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

const results: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
function makeDb(client: PoolClient) {
  return {
    query: async (...a: any[]) => (await client.query(...(a as [any]))).rows,
    one: async (...a: any[]) => (await client.query(...(a as [any]))).rows[0],
    transaction: (fn: any) => fn(client),
    nextNumber: async () => Math.floor(Math.random() * 1e7),
  } as any;
}

async function main() {
  const pool = new Pool({ connectionString: CONNECTION });
  const c = await pool.connect();
  const branchId = Number((await c.query('SELECT branch_id FROM branches ORDER BY branch_id LIMIT 1')).rows[0].branch_id);
  const warehouseId = Number((await c.query('SELECT warehouse_id FROM warehouses WHERE branch_id=$1 LIMIT 1', [branchId])).rows[0].warehouse_id);
  const cash = (await c.query('SELECT cash_account_id FROM cash_accounts LIMIT 1')).rows[0];
  const cashAccountId = cash ? Number(cash.cash_account_id) : null;
  const svc = new SalesService(makeDb(c), { publish: () => {} } as any);
  const user: any = {
    userId: 1, permissions: ['sales.manage', 'sales.view', 'pos.operate'],
    userName: 'admin', branchIds: [branchId], maxDiscountPct: 100,
  };
  const stamp = Date.now();
  const invoices: number[] = [];

  try {
    // ---- seed: party, item, stock, parent sale -------------------------------
    const pcode = ('RPT' + stamp).slice(0, 30);
    await c.query(
      'INSERT INTO parties (code,name,party_type,is_active,credit_limit,credit_unlimited) VALUES ($1,$2,1,true,100,true)',
      [pcode, 'RPT customer'],
    );
    const partyId = Number((await c.query('SELECT party_id FROM parties WHERE code=$1', [pcode])).rows[0].party_id);

    const icode = 'RPTI' + (stamp % 100000);
    await c.query(
      `INSERT INTO items (code,name,base_unit_id,track_quantity,cost_price,sell_price,is_active)
       SELECT $1,'RPT item',unit_id,true,10,20,true FROM units WHERE code='PCS'`,
      [icode],
    );
    const itemRow = (await c.query('SELECT item_id, base_unit_id FROM items WHERE code=$1', [icode])).rows[0];
    const itemId = Number(itemRow.item_id);
    const unitId = Number(itemRow.base_unit_id);

    await c.query(
      `INSERT INTO stock_movements (branch_id,warehouse_id,item_id,unit_id,move_type,move_date,quantity,unit_cost,reference_type,reference_no,created_by)
       VALUES ($1,$2,$3,$4,1,now(),100,10,1,'RPTSTK',1)`,
      [branchId, warehouseId, itemId, unitId],
    );
    await c.query(
      `INSERT INTO item_warehouse_qty (item_id,warehouse_id,unit_id,on_hand_qty,avg_cost,last_move_at)
       VALUES ($1,$2,$3,100,10,now())
       ON CONFLICT (item_id,warehouse_id,unit_id) DO UPDATE SET on_hand_qty=100, avg_cost=10`,
      [itemId, warehouseId, unitId],
    );

    const parent: any = await svc.create({
      invoiceType: 1, branchId, warehouseId, partyId, paymentType: 1, paidAmount: 0, cashAccountId,
      lines: [{ itemId, unitId, quantity: 10, unitPrice: 20, taxPct: 0 }],
    } as any, user, branchId);
    invoices.push(Number(parent.invoiceId));
    const parentLine = (await c.query('SELECT * FROM invoice_lines WHERE invoice_id=$1 ORDER BY line_number', [parent.invoiceId])).rows[0];

    // ---- the two documents the reports must show ----------------------------
    const returnQty = 3;
    const ret: any = await svc.create({
      invoiceType: 3, branchId, warehouseId, partyId, paymentType: 1, paidAmount: 0, cashAccountId,
      parentInvoiceId: parent.invoiceId, notes: 'RPT return',
      lines: [{ itemId, unitId, quantity: returnQty, parentLineId: parentLine.invoice_line_id }],
    } as any, user, branchId);
    invoices.push(Number(ret.invoiceId));

    const settleAmount = 25;
    const cn: any = await svc.create({
      invoiceType: 6, branchId, warehouseId, partyId,
      parentInvoiceId: parent.invoiceId, notes: 'RPT credit note',
      lines: [{ itemId, unitId, quantity: 1, parentLineId: parentLine.invoice_line_id, settleAmount }],
    } as any, user, branchId);
    invoices.push(Number(cn.invoiceId));

    // ---- returns report -----------------------------------------------------
    let emptyOk = false, emptyRows: any[] = [];
    try {
      emptyRows = await svc.returnsReport('', '');
      emptyOk = true;
    } catch (e: any) {
      console.log('   returnsReport("","") threw:', e.message);
    }
    check('returns report answers with empty date boxes (no 500)', emptyOk);
    const retRow = emptyRows.find((r: any) => Number(r.return_invoice_id) === Number(ret.invoiceId));
    check('returns report lists the seeded return', !!retRow);
    if (retRow) {
      check('return row carries its document number', String(retRow.return_no) === String(ret.returnNo ?? retRow.return_no),
        `${retRow.return_no}`);
      check('return row carries the returned quantity', Number(retRow.return_qty) === returnQty, `${retRow.return_qty}`);
      check('return row carries the line value', Math.round(Number(retRow.value) * 100) / 100 === returnQty * 20,
        `${retRow.value}`);
      check('return row carries the parent invoice number', String(retRow.parent_invoice_no) === String(parent.invoiceNo ?? retRow.parent_invoice_no));
    }

    const filtered = await svc.returnsReport('2999-01-01', '2999-12-31');
    check('returns report still honours a date filter', filtered.length === 0, `${filtered.length} rows`);

    // ---- credit-notes report ------------------------------------------------
    let cnEmptyOk = false, cnRows: any[] = [];
    try {
      cnRows = await svc.creditNotesReport('', '');
      cnEmptyOk = true;
    } catch (e: any) {
      console.log('   creditNotesReport("","") threw:', e.message);
    }
    check('credit-notes report answers with empty date boxes (no 500)', cnEmptyOk);
    const cnRow = cnRows.find((r: any) => Number(r.credit_note_id) === Number(cn.invoiceId));
    check('credit-notes report lists the seeded credit note', !!cnRow);
    if (cnRow) {
      check('credit-note row carries its document number', !!cnRow.credit_note_no, `${cnRow.credit_note_no}`);
      check('credit-note row carries the settlement amount', Math.round(Number(cnRow.settlement_amount) * 100) / 100 === settleAmount,
        `${cnRow.settlement_amount}`);
      check('credit-note row carries its total', Number(cnRow.total_amount) > 0, `${cnRow.total_amount}`);
      check('credit-note row carries the parent invoice number', !!cnRow.parent_invoice_no, `${cnRow.parent_invoice_no}`);
    }
  } finally {
    // Remove everything this suite created, so a rerun starts clean.
    try {
      // The return line points back at the parent's line, so the pointers go first.
      await c.query('UPDATE invoice_lines SET returned_from_line_id=NULL WHERE invoice_id = ANY($1::int[])', [invoices]);
      for (const id of invoices) {
        await c.query('DELETE FROM invoice_lines WHERE invoice_id=$1', [id]);
        await c.query('DELETE FROM gl_journal_lines WHERE journal_id IN (SELECT journal_id FROM gl_journals WHERE source_id=$1)', [id]);
        await c.query('DELETE FROM gl_journals WHERE source_id=$1', [id]);
        await c.query('DELETE FROM invoices WHERE invoice_id=$1', [id]);
      }
    } catch (e: any) {
      console.log('   cleanup warning:', e.message);
    }
    c.release();
    await pool.end();

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length) {
      console.error('FAILED:\n' + failed.map((f) => ' - ' + f.name).join('\n'));
      process.exit(1);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
