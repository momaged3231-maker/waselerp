/**
 * Batch 5 / 5.1 — SALES-025 price-list fallback chain + trade discount.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const { resolvePriceListId } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'price-list-resolver'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4132/api';
const PORT = Number(process.env.PGPORT ?? 5730);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
const iso = (d) => d.toISOString().slice(0, 10);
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

  // 5.1-01 schema
  const cols = (await db.query("SELECT table_name,column_name FROM information_schema.columns WHERE (table_name='parties' OR table_name='branches') AND column_name='default_price_list_id'")).rows;
  const key = (await db.query("SELECT setting_value FROM app_settings WHERE setting_key='default_price_list_id'")).rows[0];
  check('5.1-01 schema', cols.length === 2 && key && key.setting_value === null, JSON.stringify({ cols, key }));

  // six price lists
  const lists = [];
  for (const label of ['explicit', 'party', 'group', 'branch', 'company', 'unused']) {
    const r = await db.query(
      `INSERT INTO price_lists (name,code,list_type,priority,discount_pct,is_active)
       VALUES ($1,$2,1,0,0,true) RETURNING price_list_id`, [`B51 ${label}`, `B51-${label}-${Date.now()}`]);
    lists.push(Number(r.rows[0].price_list_id));
  }
  const party = (await api('POST', '/parties', { name: `B51 ${Date.now()}`, partyType: 1, branchId, creditLimit: 1000000 })).body.partyId;
  const group = (await db.query("INSERT INTO customer_groups (name,is_active,default_price_list_id,default_trade_discount_pct) VALUES ($1,true,$2,0) RETURNING customer_group_id", [`B51-${Date.now()}`, lists[2]])).rows[0].customer_group_id;
  const branch2 = (await db.query("INSERT INTO branches (code,name,is_active) VALUES ($1,$2,true) RETURNING branch_id", [`B51-${Date.now()}`, 'B51 branch'])).rows[0].branch_id;
  await db.query('UPDATE parties SET customer_group_id=$2::int WHERE party_id=$1::int', [party, group]);
  await db.query("UPDATE app_settings SET setting_value=$1 WHERE setting_key='default_price_list_id'", [String(lists[4])]);

  // 5.1-02 resolver: 6 cases
  let pOut = 0, gOut = 0, bOut = 0;
  await db.query('UPDATE parties SET default_price_list_id=NULL WHERE party_id=$1', [party]);
  await db.query('UPDATE branches SET default_price_list_id=NULL WHERE branch_id=$1', [branch2]);
  const a = await resolvePriceListId(db, { customerId: party, branchId: branch2, explicitPriceListId: lists[0] });
  const b = await resolvePriceListId(db, { customerId: party, branchId: branch2 });
  await db.query('UPDATE parties SET default_price_list_id=$2::int WHERE party_id=$1::int', [party, lists[1]]);
  const c = await resolvePriceListId(db, { customerId: party, branchId: branch2 });
  await db.query('UPDATE parties SET default_price_list_id=NULL WHERE party_id=$1', [party]);
  const d = await resolvePriceListId(db, { customerId: party, branchId: branch2 });
  // Group precedes branch in the chain — clear it to exercise the next levels.
  await db.query('UPDATE customer_groups SET default_price_list_id=NULL WHERE customer_group_id=$1', [group]);
  await db.query('UPDATE branches SET default_price_list_id=$2::int WHERE branch_id=$1::int', [branch2, lists[3]]);
  const e = await resolvePriceListId(db, { customerId: party, branchId: branch2 });
  await db.query('UPDATE branches SET default_price_list_id=NULL WHERE branch_id=$1', [branch2]);
  await db.query("UPDATE app_settings SET setting_value=NULL WHERE setting_key='default_price_list_id'");
  const f = await resolvePriceListId(db, { customerId: party, branchId: branch2 });
  check('5.1-02 resolver 6 cases', a === lists[0] && b === lists[2] && c === lists[1] && d === lists[2] && e === lists[3] && f === null,
    JSON.stringify({ a, b, c, d, e, f, expected: lists }));

  // 5.1-03/04 — group list price + trade discount
  const item = (await api('POST', '/items', { code: `B51-${Date.now()}`, name: 'B51 item', baseUnitId: 1, costPrice: 5, sellPrice: 10 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B51 stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 5 }] });
  const v = (await api('POST', '/pricing/versions', { priceListId: lists[2], effectiveFrom: iso(new Date()),
    items: [{ itemId: item, unitId: 1, price: 88 }] })).body.versionId;
  await api('POST', `/pricing/versions/${v}/approve`, {});
  await db.query('UPDATE customer_groups SET default_price_list_id=$2::int, default_trade_discount_pct=10 WHERE customer_group_id=$1', [group, lists[2]]);
  const inv = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, partyId: party,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 2 }] });
  const line = inv.body.invoiceId ? (await db.query('SELECT unit_price, discount_pct, price_list_id, price_list_version_id FROM invoice_lines WHERE invoice_id=$1', [inv.body.invoiceId])).rows[0] : null;
  const audit = (await db.query("SELECT ip_address FROM activity_log WHERE action='sales.trade_discount.applied' AND entity_id=$1", [String(inv.body.invoiceId)])).rows;
  check('5.1-03 group list snapshot + price', inv.status === 201 && Number(line?.unit_price) === 88
    && String(line?.price_list_id) === String(lists[2]) && String(line?.price_list_version_id) === String(v),
    JSON.stringify({ inv: inv.status, line }));
  check('5.1-04 trade discount + audit', Number(line?.discount_pct) === 10 && audit.length === 1 && !!audit[0].ip_address,
    JSON.stringify({ discountPct: line?.discount_pct, audit }));

  // 5.1-05 — active version without this item → manual unit_price, no throw
  const item2 = (await api('POST', '/items', { code: `B51X-${Date.now()}`, name: 'B51 missing', baseUnitId: 1, costPrice: 5, sellPrice: 10 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B51 stock2',
    lines: [{ itemId: item2, unitId: 1, expectedQty: 0, actualQty: 50, unitCost: 5 }] });
  const manual = await api('POST', '/sales/invoices', { invoiceType: 1, branchId, warehouseId: 1, partyId: party,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: item2, unitId: 1, quantity: 1, unitPrice: 42 }] });
  const mline = manual.body.invoiceId ? (await db.query('SELECT unit_price, price_list_version_id FROM invoice_lines WHERE invoice_id=$1', [manual.body.invoiceId])).rows[0] : null;
  check('5.1-05 missing version item → manual price', manual.status === 201 && Number(mline?.unit_price) === 42
    && mline?.price_list_version_id === null, JSON.stringify({ manual: manual.status, mline }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
