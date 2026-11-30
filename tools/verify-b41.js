/**
 * Batch 4 / 4.1 — TD-01 partial order re-conversion + TD-06 customer group defaults.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4122/api';
const PORT = Number(process.env.PGPORT ?? 5720);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function makeOrder(itemId, qty, partyId, db) {
  const o = (await api('POST', '/orders', { orderType: 1, partyId, warehouseId: 1,
    lines: [{ itemId, unitId: 1, quantity: qty, taxPct: 0 }] })).body;
  await api('POST', `/orders/${o.orderId}/status`, { status: 2 });
  await db.query('UPDATE order_lines SET delivered_qty=$2::numeric WHERE order_id=$1::bigint', [o.orderId, 0]);
  return o.orderId;
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // TD-06 — schema
  const cols = (await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name='customer_groups' AND column_name IN ('default_price_list_id','default_trade_discount_pct') ORDER BY column_name")).rows;
  const fk = (await db.query("SELECT confdeltype FROM pg_constraint WHERE conrelid='customer_groups'::regclass AND contype='f' AND confrelid='price_lists'::regclass")).rows;
  check('4.1 TD-06 customer_groups defaults', cols.length === 2 && fk.length === 1, JSON.stringify({ cols, fk }));

  // TD-01 — two partial conversions of one order
  const item = (await api('POST', '/items', { code: `B41-${Date.now()}`, name: 'B41 item', baseUnitId: 1, costPrice: 5, sellPrice: 10 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B41 stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 5 }] });
  const party = (await api('POST', '/parties', { name: `B41 ${Date.now()}`, partyType: 1, branchId, creditLimit: 1000000 })).body.partyId;
  const o1 = await makeOrder(item, 10, party, db);
  const c1 = await api('POST', `/orders/${o1}/convert`, { paymentType: 2, quantity: 6 });
  const c2 = await api('POST', `/orders/${o1}/convert`, { paymentType: 2, quantity: 4 });
  const q1 = c1.body.invoiceId ? (await db.query('SELECT quantity FROM invoice_lines WHERE invoice_id=$1', [c1.body.invoiceId])).rows[0]?.quantity : null;
  const q2 = c2.body.invoiceId ? (await db.query('SELECT quantity FROM invoice_lines WHERE invoice_id=$1', [c2.body.invoiceId])).rows[0]?.quantity : null;
  check('4.1 TD-01 two partial conversions succeed', c1.status === 201 && c2.status === 201
    && Number(q1) === 6 && Number(q2) === 4, JSON.stringify({ c1: c1.status, c2: c2.status, c2msg: c2.body?.message, q1, q2 }));

  // full conversion then a third attempt must be refused
  const o2 = await makeOrder(item, 10, party, db);
  const full = await api('POST', `/orders/${o2}/convert`, { paymentType: 2 });
  const third = await api('POST', `/orders/${o2}/convert`, { paymentType: 2 });
  check('4.1 TD-01 fully converted order refuses', full.status === 201 && third.status === 400
    && String(third.body.message).includes('محوَّل بالكامل'), JSON.stringify({ full: full.status, third: third.status, msg: third.body.message }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
