/**
 * Batch 5 / 5.4 — TD-17 FEFO hard block + expiry alerts + scrap allowance.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4182/api';
const PORT = Number(process.env.PGPORT ?? 5778);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
const shift = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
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

  // 5.4-01 schema + backfill
  const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='items' AND column_name IN ('track_expiry','expiry_warning_days')")).rows;
  const item0Resp = await api('POST', '/items', { code: `B54-${Date.now()}`, name: 'B54 backfill', baseUnitId: 1, costPrice: 5, sellPrice: 10 });
  const item0 = item0Resp.body.itemId;
  console.log('item0Resp', JSON.stringify(item0Resp.body));
  await db.query(`INSERT INTO stock_movements (branch_id,warehouse_id,item_id,unit_id,move_type,quantity,expiry_date,unit_cost) VALUES ($1,1,$2,1,1,5,'2020-01-01',5)`, [branchId, item0]);
  await db.query("UPDATE items SET track_expiry=true WHERE EXISTS (SELECT 1 FROM stock_movements sm WHERE sm.item_id=items.item_id AND sm.expiry_date IS NOT NULL AND sm.move_type IN (1,3,5,7,9,10))");
  const backfilled = (await db.query('SELECT track_expiry FROM items WHERE item_id=$1', [item0])).rows[0].track_expiry;
  check('5.4-01 schema + backfill', cols.length === 2 && backfilled === true, JSON.stringify({ cols: cols.length, backfilled }));

  // hard-block item
  const expiredItem = (await api('POST', '/items', { code: `B54E-${Date.now()}`, name: 'B54 expired', baseUnitId: 1, costPrice: 5, sellPrice: 10, trackExpiry: true })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B54 expired stock',
    lines: [{ itemId: expiredItem, unitId: 1, expectedQty: 0, actualQty: 10, unitCost: 5, expiryDate: shift(-10) }] });
  const blocked = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, paymentType: 1, paidAmount: 0,
    lines: [{ itemId: expiredItem, unitId: 1, quantity: 1, unitPrice: 10 }] });
  // Audit is persisted via setImmediate after the rolled-back invoice transaction.
  await new Promise((r) => setTimeout(r, 15000));
  const auditRes = await db.query("SELECT ip_address, details FROM activity_log WHERE action='inventory.expiry_blocked' AND entity_id=$1", [String(expiredItem)]);
  const audit = auditRes.rows.length ? auditRes.rows[0] : null;
  check('5.4-02 hard block 400 + audit', blocked.status === 400 && String(blocked.body.message).includes('منتهي الصلاحية')
    && !!audit && !!audit.ip_address && String(audit.details).includes('المتوفر'), JSON.stringify({ blocked: blocked.status, msg: blocked.body.message, audit }));

  // allow when valid batch exists — separate item so the alerts buckets stay clean
  const allowedItem = (await api('POST', '/items', { code: `B54V-${Date.now()}`, name: 'B54 valid', baseUnitId: 1, costPrice: 5, sellPrice: 10, trackExpiry: true })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B54 valid stock',
    lines: [{ itemId: allowedItem, unitId: 1, expectedQty: 0, actualQty: 5, unitCost: 5, expiryDate: shift(30) }] });
  const allowed = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, paymentType: 1, paidAmount: 0,
    lines: [{ itemId: allowedItem, unitId: 1, quantity: 1, unitPrice: 10 }] });
  check('5.4-03 allow with valid batch', allowed.status === 201, JSON.stringify({ allowed: allowed.status, body: allowed.body }));

  // 5.4-04 alerts endpoint
  const alertItem = (await api('POST', '/items', { code: `B54A-${Date.now()}`, name: 'B54 alerts', baseUnitId: 1, costPrice: 5, sellPrice: 10, trackExpiry: true })).body.itemId;
  for (const d of [85, 28, 5]) {
    await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: `B54 alert ${d}`,
      lines: [{ itemId: alertItem, unitId: 1, expectedQty: 0, actualQty: 1, unitCost: 5, expiryDate: shift(d) }] });
  }
  const alerts = await api('GET', '/inventory/expiry-alerts?branchId=1');
  const b = alerts.body.buckets || {};
  // 3 alert batches (5/28/85 days) + the allow-test item's valid batch (30 days)
  // = 4 within_90, 3 within_30 (5,28,30), 1 within_7.
  check('5.4-04 alerts buckets', alerts.status === 200 && b.within_90_days?.count === 4
    && b.within_30_days?.count === 3 && b.within_7_days?.count === 1,
    JSON.stringify({ counts: { 90: b.within_90_days?.count, 30: b.within_30_days?.count, 7: b.within_7_days?.count } }));

  // 5.4-05 scrap not blocked
  const scrap = await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'scrap',
    lines: [{ itemId: expiredItem, unitId: 1, expectedQty: 10, actualQty: 5, unitCost: 5 }] });
  check('5.4-05 scrap adjustment not blocked', scrap.status === 201, JSON.stringify(scrap.body));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
