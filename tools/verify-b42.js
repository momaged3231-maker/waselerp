/**
 * Batch 4 / 4.2 — TD-13 avg_cost floor, TD-14 inbound serial UNIQUE,
 * TD-25 period status/filed + /periods/:id/file.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4126/api';
const PORT = Number(process.env.PGPORT ?? 5724);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const move = (db, wh, item, type, serial) => db.query(
  `INSERT INTO stock_movements (branch_id,warehouse_id,item_id,unit_id,move_type,quantity,serial_no)
   VALUES ($1::int,$2::int,$3::int,1,$4::smallint,1,$5)`, [branchId, wh, item, type, serial]);
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // 4.2-01 — schema + duplicates
  const idx = (await db.query("SELECT indexname FROM pg_indexes WHERE tablename='stock_movements' AND indexname='ux_stock_movements_serial_in'")).rows;
  const pcols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='periods' AND column_name IN ('status','filed_at','filing_reference')")).rows;
  const notBackfilled = (await db.query('SELECT COUNT(*)::int n FROM periods WHERE is_closed=true AND status<>2')).rows[0].n;
  const serial = `B42-${Date.now()}`;
  const item0 = (await api('POST', '/items', { code: serial, name: 'B42 serial item', baseUnitId: 1, costPrice: 1, sellPrice: 1 })).body.itemId;
  await move(db, 1, item0, 1, serial);
  let dupRejected = false, dupMsg = '';
  try { await move(db, 1, item0, 1, serial); } catch (e) { dupRejected = true; dupMsg = e.message; }
  let outOk = false;
  try { await move(db, 1, item0, 2, serial); outOk = true; } catch { /* noop */ }
  check('4.2-01 schema + serial UNIQUE + no duplicates', idx.length === 1 && pcols.length === 3 && notBackfilled === 0
    && dupRejected && outOk, JSON.stringify({ idx, pcols: pcols.length, notBackfilled, dupRejected, dupMsg, outOk }));

  // 4.2-02 — cost floor uses avg_cost per warehouse
  const whA = (await db.query("INSERT INTO warehouses (branch_id,name,is_active) VALUES ($1::int,$2,true) RETURNING warehouse_id", [branchId, `B42-A-${Date.now()}`])).rows[0].warehouse_id;
  const whB = (await db.query("INSERT INTO warehouses (branch_id,name,is_active) VALUES ($1::int,$2,true) RETURNING warehouse_id", [branchId, `B42-B-${Date.now()}`])).rows[0].warehouse_id;
  const item = (await api('POST', '/items', { code: `B42F-${Date.now()}`, name: 'B42 floor item', baseUnitId: 1, costPrice: 10, sellPrice: 20 })).body.itemId;
  for (const [wh, avg] of [[whA, 15], [whB, 5]]) {
    await db.query('DELETE FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [item, wh]);
    await db.query('INSERT INTO item_warehouse_qty (item_id,warehouse_id,unit_id,on_hand_qty,avg_cost) VALUES ($1::int,$2::int,1,100,$3::numeric)', [item, wh, avg]);
  }
  await db.query("UPDATE app_settings SET setting_value='true' WHERE setting_key='BlockBelowCostSale'");
  const invoice = (wh, price) => api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: wh,
    paymentType: 1, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 1, unitPrice: price }] });
  const lowA = await invoice(whA, 12);   // 12 < avg_cost 15 → 400 (cost_price=10 would allow)
  const okA = await invoice(whA, 16);    // 16 > 15 → 201
  const okB = await invoice(whB, 12);    // 12 > avg_cost 5 → 201
  await db.query("UPDATE app_settings SET setting_value='false' WHERE setting_key='BlockBelowCostSale'");
  check('4.2-02 avg_cost floor per warehouse', lowA.status === 400 && okA.status === 201 && okB.status === 201,
    JSON.stringify({ lowA: lowA.status, lowMsg: lowA.body?.message, okA: okA.status, okB: okB.status }));

  // 4.2-03 — close → status 2, file → status 3 + audit
  const p = (await api('POST', '/accounting/periods', { name: `B42 ${Date.now()}`, startDate: '2027-01-01', endDate: '2027-01-31' })).body;
  await api('POST', `/accounting/periods/${p.periodId}/close-month`, {});
  const closed = (await db.query('SELECT status, is_closed FROM periods WHERE period_id=$1', [p.periodId])).rows[0];
  const filed = await api('POST', `/accounting/periods/${p.periodId}/file`, { ref: 'B42-REF' });
  const after = (await db.query('SELECT status, filed_at, filing_reference FROM periods WHERE period_id=$1', [p.periodId])).rows[0];
  const audit = (await db.query("SELECT ip_address FROM activity_log WHERE action='period.filed' AND entity_id=$1", [String(p.periodId)])).rows;
  check('4.2-03 close status=2 + file endpoint', Number(closed?.status) === 2 && closed?.is_closed === true
    && filed.status === 201 && Number(after?.status) === 3 && !!after?.filed_at && after?.filing_reference === 'B42-REF'
    && audit.length === 1 && !!audit[0].ip_address,
    JSON.stringify({ closed, filed: filed.status, after, audit }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
