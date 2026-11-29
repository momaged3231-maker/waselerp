/**
 * Batch 3 / C4 — SALES-022 price list versions (6 criteria, two verified outside).
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const { getEffectivePrice } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'price-list-versions'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4094/api';
const PORT = Number(process.env.PGPORT ?? 5692);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
const iso = (d) => d.toISOString().slice(0, 10);
const shift = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return iso(d); };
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

  // C4-01 schema
  const t = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename IN ('price_list_versions','price_list_version_items')");
  const cols = await db.query("SELECT table_name,column_name FROM information_schema.columns WHERE (table_name='invoice_lines' OR table_name='order_lines' OR table_name='orders') AND column_name LIKE 'price_list%'");
  const n = {}; for (const r of cols.rows) n[r.table_name] = (n[r.table_name] || 0) + 1;
  check('C4-01 schema', t.rows.length === 2 && n.invoice_lines === 2 && n.order_lines === 2 && n.orders === 1,
    `tables=${t.rows.map(r => r.tablename).join(',')} cols=${JSON.stringify(n)}`);

  // items
  const itemA = (await api('POST', '/items', { code: `C4A-${Date.now()}`, name: 'C4 priced item', baseUnitId: 1, costPrice: 10, sellPrice: 10 })).body.itemId;
  const itemB = (await api('POST', '/items', { code: `C4B-${Date.now()}`, name: 'C4 unpriced item', baseUnitId: 1, costPrice: 10, sellPrice: 10 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'C4 stock', lines: [
    { itemId: itemA, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 10 },
    { itemId: itemB, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 10 },
  ] });
  const pl = (await api('POST', '/pricing/lists', { name: `C4-${Date.now()}`, code: `C4-${Date.now()}`, listType: 1, priority: 0, discountPct: 0, isActive: true })).body.priceListId;

  // C4-03 create draft + approve + supersede
  const from1 = shift(-30), from2 = shift(0);
  const v1 = (await api('POST', '/pricing/versions', { priceListId: pl, effectiveFrom: from1, items: [{ itemId: itemA, unitId: 1, price: 55 }] })).body.versionId;
  const s1 = (await db.query('SELECT status FROM price_list_versions WHERE version_id=$1', [v1])).rows[0].status;
  const ap1 = await api('POST', `/pricing/versions/${v1}/approve`, {});
  const v2 = (await api('POST', '/pricing/versions', { priceListId: pl, effectiveFrom: from2, items: [{ itemId: itemA, unitId: 1, price: 77 }] })).body.versionId;
  const ap2 = await api('POST', `/pricing/versions/${v2}/approve`, {});
  const states = await db.query('SELECT version_id, status, effective_from, effective_to, supersedes_version_id FROM price_list_versions WHERE version_id IN ($1,$2) ORDER BY version_id', [v1, v2]);
  const oldV = states.rows.find(r => Number(r.version_id) === Number(v1));
  const newV = states.rows.find(r => Number(r.version_id) === Number(v2));
  const oneDayMs = 86400000;
  check('C4-03 draft→active→superseded', Number(s1) === 1 && ap1.status === 201 && ap2.status === 201
    && Number(oldV.status) === 3 && Date.parse(oldV.effective_to) === Date.parse(newV.effective_from) - oneDayMs
    && Number(newV.status) === 2 && String(newV.supersedes_version_id) === String(v1),
    JSON.stringify({ s1, oldV, newV }));

  // C4-02 getEffectivePrice 3 cases
  const p1 = await getEffectivePrice(db, { itemId: itemA, unitId: 1, priceListId: pl, atDate: from2 });
  const p2 = await getEffectivePrice(db, { itemId: itemB, unitId: 1, priceListId: pl, atDate: from2 });
  const p3 = await getEffectivePrice(db, { itemId: itemA, unitId: 1, priceListId: pl, atDate: shift(-60) });
  check('C4-02 resolver 3 cases', p1?.price === 77 && String(p1?.version_id) === String(v2) && p2 === null && p3 === null,
    JSON.stringify({ p1, p2, p3 }));

  // C4-03 immutability
  let immutable = false, immMsg = '';
  try { await db.query('UPDATE price_list_version_items SET price=1 WHERE version_id=$1', [v2]); }
  catch (e) { immutable = true; immMsg = e.message; }
  check('C4-03 immutability after approve', immutable, immMsg || 'UPDATE unexpectedly succeeded');

  // C4-04 invoice snapshot + legacy fallback
  const invV = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, paymentType: 2, paidAmount: 0, businessDate: from2,
    priceListId: pl, lines: [{ itemId: itemA, unitId: 1, quantity: 2 }] });
  const snap = await db.query('SELECT unit_price, price_list_id, price_list_version_id FROM invoice_lines WHERE invoice_id=$1', [invV.body.invoiceId]);
  const invLegacy = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, paymentType: 2, paidAmount: 0, businessDate: from2,
    lines: [{ itemId: itemA, unitId: 1, quantity: 2 }] });
  const legacy = await db.query('SELECT unit_price, price_list_id, price_list_version_id FROM invoice_lines WHERE invoice_id=$1', [invLegacy.body.invoiceId]);
  check('C4-04 version price + snapshot; legacy unchanged',
    invV.status === 201 && Number(snap.rows[0].unit_price) === 77 && String(snap.rows[0].price_list_version_id) === String(v2)
    && invLegacy.status === 201 && Number(legacy.rows[0].unit_price) === 10 && legacy.rows[0].price_list_version_id === null,
    JSON.stringify({ version: snap.rows[0], legacy: legacy.rows[0] }));

  // C4-05 / C4-06 verified outside (posting.ts git diff + smoke)
  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
