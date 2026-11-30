/**
 * Batch 5 / 5.2 — TD-02 reservation expiry: confirm, convert, job + manual release.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4136/api';
const PORT = Number(process.env.PGPORT ?? 5734);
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

  // 5.2-01 schema
  const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='orders' AND column_name LIKE 'reservation_%' ORDER BY column_name")).rows;
  const setting = (await db.query("SELECT setting_value FROM app_settings WHERE setting_key='reservation_expiry_days'")).rows[0];
  check('5.2-01 schema', cols.length === 2 && setting?.setting_value === '90', JSON.stringify({ cols, setting }));

  const item = (await api('POST', '/items', { code: `B52-${Date.now()}`, name: 'B52 item', baseUnitId: 1, costPrice: 5, sellPrice: 20 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B52 stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 500, unitCost: 5 }] });
  const party = (await api('POST', '/parties', { name: `B52 ${Date.now()}`, partyType: 1, branchId, creditLimit: 10000000 })).body.partyId;
  const reserved = async () => Number((await db.query('SELECT reserved_qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=1 AND unit_id=1', [item])).rows[0]?.reserved_qty ?? 0);
  const newOrder = async (qty) => {
    const o = (await api('POST', '/orders', { orderType: 1, partyId: party, warehouseId: 1,
      lines: [{ itemId: item, unitId: 1, quantity: qty, taxPct: 0 }] })).body.orderId;
    return o;
  };
  const confirm = (id) => api('POST', `/orders/${id}/status`, { status: 2 });

  // 5.2-02 confirm sets 90-day expiry, re-confirm does not extend
  const o1 = await newOrder(10);
  await confirm(o1);
  const first = (await db.query('SELECT reservation_expires_at FROM orders WHERE order_id=$1', [o1])).rows[0];
  await confirm(o1);
  const second = (await db.query('SELECT reservation_expires_at FROM orders WHERE order_id=$1', [o1])).rows[0];
  const days = (new Date(first.reservation_expires_at) - new Date()) / 86400000;
  check('5.2-02 confirm → 90 days, no extension', !!first.reservation_expires_at && Math.abs(days - 90) < 1
    && String(first.reservation_expires_at) === String(second.reservation_expires_at) && await reserved() === 10,
    JSON.stringify({ first, second, reserved: await reserved() }));

  // 5.2-03 convert releases + decrements
  const conv = await api('POST', `/orders/${o1}/convert`, { paymentType: 2, quantity: 10 });
  const afterConv = (await db.query('SELECT reservation_released_at FROM orders WHERE order_id=$1', [o1])).rows[0];
  check('5.2-03 convert → released_at + reserved_qty down', conv.status === 201 && !!afterConv.reservation_released_at
    && await reserved() === 0, JSON.stringify({ conv: conv.status, afterConv, reserved: await reserved() }));

  // 5.2-04 job releases expired only, idempotent
  const oExpired = await newOrder(7); await confirm(oExpired);
  const oFuture = await newOrder(3); await confirm(oFuture);
  await db.query('UPDATE orders SET reservation_expires_at=now() - interval \'1 day\' WHERE order_id=$1', [oExpired]);
  const job1 = await api('POST', '/admin/jobs/release-expired-reservations', {});
  const expRow = (await db.query('SELECT reservation_released_at FROM orders WHERE order_id=$1', [oExpired])).rows[0];
  const futRow = (await db.query('SELECT reservation_released_at FROM orders WHERE order_id=$1', [oFuture])).rows[0];
  const audit = (await db.query("SELECT ip_address FROM activity_log WHERE action='order.reservation_expired' AND entity_id=$1", [String(oExpired)])).rows;
  const convAfter = await api('POST', `/orders/${oExpired}/convert`, { paymentType: 2, quantity: 7 });
  const job2 = await api('POST', '/admin/jobs/release-expired-reservations', {});
  check('5.2-04 job expired/idempotent/no-crash', job1.status === 201 && job1.body.released === 1
    && !!expRow.reservation_released_at && futRow.reservation_released_at === null
    && audit.length === 1 && !!audit[0].ip_address && convAfter.status === 201
    && job2.status === 201 && job2.body.released === 0,
    JSON.stringify({ job1: job1.body, expRow, futRow, audit, convAfter: convAfter.status, job2: job2.body }));

  // 5.2-05 manual release
  const oManual = await newOrder(5); await confirm(oManual);
  const m1 = await api('POST', `/orders/${oManual}/release-reservation`, {});
  const m2 = await api('POST', `/orders/${oManual}/release-reservation`, {});
  const oDraft = await newOrder(2);
  const m3 = await api('POST', `/orders/${oDraft}/release-reservation`, {});
  const mAudit = (await db.query("SELECT ip_address FROM activity_log WHERE action='order.reservation_manual_release' AND entity_id=$1", [String(oManual)])).rows;
  check('5.2-05 manual release', m1.status === 201 && m2.status === 400 && m3.status === 400
    && mAudit.length === 1 && !!mAudit[0].ip_address,
    JSON.stringify({ m1: m1.status, m2: m2.status, m3: m3.status, mAudit }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
