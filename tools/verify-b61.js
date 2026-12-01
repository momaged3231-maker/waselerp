/**
 * Batch 6 / 6.1 — TD-16 NRV write-down.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4194/api';
const PORT = Number(process.env.PGPORT ?? 5790);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // 6.1-01 schema
  const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='item_warehouse_qty' AND column_name IN ('nrv_write_down','nrv_last_tested_at','nrv_notes')")).rows;
  const keys = (await db.query("SELECT setting_key FROM app_settings WHERE setting_key IN ('nrv_test_window_days','nrv_write_down_pct')")).rows;
  check('6.1-01 schema + settings', cols.length === 3 && keys.length === 2, JSON.stringify({ cols: cols.length, keys }));

  const item = (await api('POST', '/items', { code: `NRV-${Date.now()}`, name: 'NRV item', baseUnitId: 1, costPrice: 100, sellPrice: 200, trackExpiry: true })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'NRV stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 10, unitCost: 100, expiryDate: new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10) }] });

  // 6.1-02 basic write-down at 50%
  const test1 = await api('POST', '/inventory/nrv-test', {});
  const row1 = (await db.query('SELECT nrv_write_down, on_hand_qty, avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=1 AND unit_id=1', [item])).rows[0];
  const j1 = test1.body.tested > 0 ? (await db.query("SELECT source_type, total_debit, total_credit FROM gl_journals WHERE source_type='nrv_write_down' ORDER BY journal_id DESC LIMIT 1")).rows[0] : null;
  check('6.1-02 write-down 50%', test1.status === 201 && Number(row1.nrv_write_down) === 500
    && j1?.source_type === 'nrv_write_down' && Number(j1.total_debit) === 500 && Number(j1.total_credit) === 500,
    JSON.stringify({ test1: test1.body, row1, j1 }));

  // 6.1-03 reversal when pct drops to 30%
  await db.query("UPDATE app_settings SET setting_value='30' WHERE setting_key='nrv_write_down_pct'");
  const test2 = await api('POST', '/inventory/nrv-test', {});
  const row2 = (await db.query('SELECT nrv_write_down FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=1 AND unit_id=1', [item])).rows[0];
  const j2 = (await db.query("SELECT source_type, total_debit, total_credit FROM gl_journals WHERE source_type='nrv_write_down_reversal' ORDER BY journal_id DESC LIMIT 1")).rows[0];
  check('6.1-03 reversal 50→30', test2.status === 201 && Number(row2.nrv_write_down) === 300
    && Number(j2.total_debit) === 200 && Number(j2.total_credit) === 200,
    JSON.stringify({ test2: test2.body, row2, j2 }));

  // 6.1-04 sale uses effective cost
  await db.query("UPDATE app_settings SET setting_value='50' WHERE setting_key='nrv_write_down_pct'");
  await api('POST', '/inventory/nrv-test', {}); // back to 500
  const party = (await api('POST', '/parties', { name: `NRV ${Date.now()}`, partyType: 1, branchId, creditLimit: 1000000 })).body.partyId;
  const inv = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, partyId: party,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 1, unitPrice: 200 }] });
  // COGS account code lookup
  const cogsAcct = (await db.query("SELECT code FROM gl_accounts WHERE code='5101'")).rows[0]?.code;
  const row3 = (await db.query('SELECT nrv_write_down, on_hand_qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=1 AND unit_id=1', [item])).rows[0];
  // find COGS line by account_id instead of code
  const saleJournal = inv.body.invoiceId ? (await db.query("SELECT journal_id FROM gl_journals WHERE source_type='invoice' AND source_id=$1 ORDER BY journal_id DESC LIMIT 1", [inv.body.invoiceId])).rows[0] : null;
  const cogsLine2 = saleJournal ? (await db.query(
    `SELECT a.code, e.debit FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
      WHERE e.journal_id=$1 AND e.debit>0`, [saleJournal.journal_id])).rows : [];
  const cogs = cogsLine2.find((l) => l.code === '5101');
  check('6.1-04 sale effective COGS', inv.status === 201 && Number(cogs?.debit) === 50
    && Number(row3.nrv_write_down) === 450 && Number(row3.on_hand_qty) === 9,
    JSON.stringify({ inv: inv.status, cogs, row3, saleJournal }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
