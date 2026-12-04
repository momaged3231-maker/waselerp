/**
 * Cross-layer verification (UI-equivalent API actions → DB → GL) for 5 critical paths.
 * Uses pg directly for assertions; @testerarmy/web|db are not published on npm.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4194/api';
const PORT = Number(process.env.PGPORT ?? 5794);
let token = '';
const out = [];
const check = (id, ok, d) => { out.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': '1' },
    body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const n = (v) => Number(v ?? 0);
(async () => {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  token = (await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' })).body.accessToken;
  const acc = async (key) => {
    const r = await db.query(`SELECT a.account_id, a.code FROM gl_mappings m JOIN gl_accounts a ON a.account_id=m.account_id WHERE m.mapping_key=$1`, [key]);
    return r.rows[0];
  };
  const glFor = async (sourceType, sourceId) => {
    const j = await db.query('SELECT journal_id FROM gl_journals WHERE source_type=$1 AND source_id=$2 ORDER BY journal_id DESC LIMIT 1', [sourceType, sourceId]);
    if (!j.rows[0]) return [];
    return (await db.query(`SELECT a.code, e.debit, e.credit FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id WHERE e.journal_id=$1 ORDER BY e.entry_id`, [j.rows[0].journal_id])).rows;
  };
  const wh = (await api('GET', '/catalog/warehouses')).body[0].warehouseId;
  const cash = (await api('GET', '/treasury/accounts')).body[0].cashAccountId;
  const item = (await api('POST', '/items', { code: `TA-${Date.now()}`, name: 'TA item', baseUnitId: 1, costPrice: 100, sellPrice: 150 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: wh, notes: 'TA stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 100 }] });

  // Path 1 — purchase cycle: GRN → purchase invoice → payment
  const supplier = (await api('POST', '/parties', { name: `TA supplier ${Date.now()}`, partyType: 2, creditLimit: 1000000 })).body.partyId;
  const po = (await api('POST', '/orders', { orderType: 2, partyId: supplier, warehouseId: wh,
    lines: [{ itemId: item, unitId: 1, quantity: 10, unitPrice: 100, taxPct: 0 }] })).body.orderId;
  await api('POST', `/orders/${po}/status`, { status: 2 });
  const poDetail = (await api('GET', `/orders/${po}`)).body;
  const grn = (await api('POST', '/purchases/receipts', { orderId: po, warehouseId: wh, receivedBy: 1, inspectedBy: 1,
    lines: [{ orderLineId: poDetail.lines[0].lineId, acceptedQty: 10, unitCost: 100 }] })).body;
  const grnRow = (await db.query('SELECT posting_status FROM purchase_receipts WHERE receipt_id=$1', [grn.receiptId])).rows[0];
  const grnLines = await glFor('grn', grn.receiptId);
  const invAcc = await acc('INVENTORY'), grniAcc = await acc('GRNI');
  const grnDr = grnLines.find((l) => l.code === invAcc.code)?.debit;
  const grnCr = grnLines.find((l) => l.code === grniAcc.code)?.credit;
  const receiptLines = (await db.query('SELECT line_id FROM purchase_receipt_lines WHERE receipt_id=$1', [grn.receiptId])).rows;
  const purchase = await api('POST', '/sales/invoices', { invoiceType: 2, branchId: 1, warehouseId: wh, partyId: supplier,
    paymentType: 2, paidAmount: 0, receiptLinks: receiptLines.map((r) => ({ receiptLineId: r.line_id, qty: 10 })),
    lines: [{ itemId: item, unitId: 1, quantity: 10, unitPrice: 100, taxPct: 0 }] });
  const invLines = await glFor('purchase_invoice', purchase.body.invoiceId);
  const grniDebit = invLines.filter((l) => l.code === grniAcc.code).reduce((s, l) => s + n(l.debit), 0);
  const grniNet = n((await db.query(`SELECT COALESCE(SUM(e.credit)-SUM(e.debit),0) AS bal FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id WHERE a.code=$1`, [grniAcc.code])).rows[0]?.bal);
  const voucher = await api('POST', '/accounting/vouchers', { voucherType: 2, partyId: supplier, cashAccountId: cash, amount: 1000, description: 'TA payment' });
  check('3.1 purchase cycle GRN→invoice→payment', Number(grnRow.posting_status) === 2 && grnLines.length >= 2
    && n(grnDr) === 1000 && n(grnCr) === 1000 && purchase.status === 201 && Math.abs(grniDebit - 1000) < 0.01
    && Math.abs(grniNet) < 0.01 && voucher.status === 201,
    JSON.stringify({ grnDr, grnCr, grniDebit, grniNet, invLines: invLines.length, voucher: voucher.status }));

  // Path 2 — sales cycle: order → invoice → receipt, AR = 0
  const customer = (await api('POST', '/parties', { name: `TA customer ${Date.now()}`, partyType: 1, creditLimit: 1000000 })).body.partyId;
  const so = (await api('POST', '/orders', { orderType: 1, partyId: customer, warehouseId: wh,
    lines: [{ itemId: item, unitId: 1, quantity: 5, unitPrice: 150, taxPct: 14 }] })).body.orderId;
  await api('POST', `/orders/${so}/status`, { status: 2 });
  const reserved = n((await db.query('SELECT reserved_qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [item, wh])).rows[0]?.reserved_qty);
  const sale = await api('POST', `/orders/${so}/convert`, { paymentType: 2 });
  const reservedAfter = n((await db.query('SELECT reserved_qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [item, wh])).rows[0]?.reserved_qty);
  const saleLines = await glFor('invoice', sale.body.invoiceId);
  const pay = await api('POST', '/accounting/vouchers', { voucherType: 1, partyId: customer, cashAccountId: cash,
    amount: sale.body.totalAmount, description: 'TA collection', allocations: [{ invoiceId: sale.body.invoiceId, amount: sale.body.totalAmount }] });
  const arBalance = n((await db.query(`SELECT COALESCE(SUM(e.credit)-SUM(e.debit),0) AS bal FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id WHERE a.code='1103' AND e.party_id=$1`, [customer])).rows[0]?.bal);
  check('3.2 sales cycle order→invoice→collection', reserved === 5 && reservedAfter === 0 && sale.status === 201
    && saleLines.length >= 4 && pay.status === 201 && Math.abs(arBalance) < 0.01,
    JSON.stringify({ reserved, reservedAfter, glLines: saleLines.length, pay: pay.status, arBalance }));

  // Path 3 — return uses ORIGINAL cost, not current average
  const parent = (await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: customer,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 5, unitPrice: 150, taxPct: 0 }] })).body;
  await db.query('UPDATE items SET cost_price=200 WHERE item_id=$1', [item]);
  await db.query('UPDATE item_warehouse_qty SET avg_cost=200 WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [item, wh]);
  const ret = await api('POST', '/sales/invoices', { invoiceType: 3, branchId: 1, warehouseId: wh, partyId: customer,
    parentInvoiceId: parent.invoiceId, paymentType: 2,
    lines: [{ itemId: item, unitId: 1, quantity: 2, unitPrice: 150, taxPct: 0 }] });
  const cogsAcc = await acc('COGS');
  const retLines = await glFor('sale_return', ret.body.invoiceId);
  const cogsCr = retLines.filter((l) => l.code === cogsAcc.code).reduce((s, l) => s + n(l.credit), 0);
  check('3.3 return uses original cost 100 not 200', ret.status === 201 && Math.abs(cogsCr - 200) < 0.01,
    JSON.stringify({ cogsCr, expected: 200, currentAvg: 200 }));

  // Path 4 — claim settlement modes
  const claimBody = { partyId: supplier, claimAmount: 500, claimType: 1, receiptId: grn.receiptId, notes: 'TA damage' };
  const c1 = (await api('POST', '/purchases/claims', claimBody)).body.claimId;
  const setA = await api('POST', `/purchases/claims/${c1}/settle`, { mode: 'replacement' });
  const aLines = await glFor('supplier_claim_replacement', c1);
  const c2 = (await api('POST', '/purchases/claims', claimBody)).body.claimId;
  const setB = await api('POST', `/purchases/claims/${c2}/settle`, { mode: 'cn' });
  const bLines = await glFor('supplier_claim', c2);
  const c3 = (await api('POST', '/purchases/claims', claimBody)).body.claimId;
  const setC = await api('POST', `/purchases/claims/${c3}/settle`, { mode: 'cash', cashAccountId: cash });
  const cLines = await glFor('supplier_claim', c3);
  check('3.4 claim settlement 3 modes', setA.status === 201 && setB.status === 201 && setC.status === 201
    && aLines.length >= 2 && bLines.length >= 2 && cLines.length >= 2,
    JSON.stringify({ A: setA.status, B: setB.status, C: setC.status, gl: [aLines.length, bLines.length, cLines.length] }));

  // Path 5 — advance VAT at receipt + settlement (fresh OPEN invoice)
  const advInv = (await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: customer,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 1, unitPrice: 114, taxPct: 0 }] })).body;
  const adv = (await api('POST', '/sales/customer-advances', { partyId: customer, cashAccountId: cash, amount: 114 })).body;
  const advLines = await glFor('customer_advance_received', adv.advanceId);
  const apply = await api('POST', `/sales/customer-advances/${adv.advanceId}/apply`, { invoiceId: advInv.invoiceId, amount: 114 });
  const setLines = await glFor('customer_advance_applied', adv.advanceId);
  const advJournals = await db.query(`SELECT journal_id FROM gl_journals
    WHERE (source_type='customer_advance_received' OR source_type='customer_advance_applied') AND source_id=$1`, [adv.advanceId]);
  const ids = advJournals.rows.map((r) => Number(r.journal_id));
  const advBal = ids.length ? n((await db.query(`SELECT COALESCE(SUM(e.credit)-SUM(e.debit),0) AS bal FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id WHERE a.code='2111' AND e.journal_id = ANY($1::int[])`, [ids])).rows[0]?.bal) : -1;
  check('3.5 advance VAT + settlement', advLines.some((l) => l.code === '2102' && n(l.credit) === 14)
    && setLines.some((l) => l.code === '2111' && n(l.debit) === 100)
    && setLines.some((l) => l.code === '1103' && n(l.credit) === 114) && apply.status === 201 && Math.abs(advBal) < 0.01,
    JSON.stringify({ advLines, setLines, advBal, apply: apply.status }));

  console.log(`RESULT ${out.filter((x) => x.ok).length}/${out.length}`);
  await db.end(); process.exit(out.every((x) => x.ok) ? 0 : 1);
})().catch((e) => { console.error(e.stack); process.exit(2); });
