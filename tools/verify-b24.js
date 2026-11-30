/**
 * Batch 2 / B2.4 — TD-65: direct activity_log samples for item.components
 * and order.move (the two actions never sampled in Phase B3).
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4110/api';
const PORT = Number(process.env.PGPORT ?? 5708);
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

  // item.components — PUT /items/:id/components
  const child = (await api('POST', '/items', { code: `B24C-${Date.now()}`, name: 'B24 child', baseUnitId: 1, costPrice: 5, sellPrice: 10 })).body.itemId;
  const parent = (await api('POST', '/items', { code: `B24P-${Date.now()}`, name: 'B24 parent', baseUnitId: 1, costPrice: 5, sellPrice: 20, isGrouped: true })).body.itemId;
  const comp = await api('PUT', `/items/${parent}/components`, { lines: [{ childItemId: child, quantity: 1, unitId: 1 }] });
  const compLog = (await db.query("SELECT action, entity_id, ip_address FROM activity_log WHERE action='item.components' ORDER BY activity_log_id DESC LIMIT 1")).rows[0];
  check('B2.4-02 item.components sample', comp.status === 200 && !!compLog && !!compLog.ip_address && compLog.ip_address !== 'unknown',
    JSON.stringify({ comp: comp.status, compLog }));

  // order.move — POST /pos/table-orders/:id/move
  const t1 = (await api('POST', '/pos/tables', { name: `B24-A-${Date.now()}`, tableType: 1, capacity: 4 })).body.tableId;
  const t2 = (await api('POST', '/pos/tables', { name: `B24-B-${Date.now()}`, tableType: 1, capacity: 4 })).body.tableId;
  const order = await api('POST', '/pos/table-orders', { tableId: t1, guestCount: 2,
    lines: [{ itemId: child, unitId: 1, quantity: 1, unitPrice: 10, taxPct: 0 }] });
  const move = await api('POST', `/pos/table-orders/${order.body.tableOrderId}/move`, { tableId: t2 });
  const moveLog = (await db.query("SELECT action, entity_id, ip_address FROM activity_log WHERE action='order.move' ORDER BY activity_log_id DESC LIMIT 1")).rows[0];
  check('B2.4-03 order.move sample', order.status === 201 && move.status === 201 && !!moveLog
    && !!moveLog.ip_address && moveLog.ip_address !== 'unknown' && moveLog.entity_id === String(order.body.tableOrderId),
    JSON.stringify({ order: order.status, move: move.status, moveLog }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
