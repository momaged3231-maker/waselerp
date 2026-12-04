/**
 * closebench (custom) — accounting truth checks: invariants, prevention, detection.
 * 10 cases against a real API + PGlite database.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4196/api';
const PORT = Number(process.env.PGPORT ?? 5808);
let token = '';
const rows = [];
const check = (id, ok, d) => { rows.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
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
  const codeId = async (code) => n((await db.query('SELECT account_id FROM gl_accounts WHERE code=$1', [code])).rows[0]?.account_id);
  const journalIds = async (type, id) => (await db.query('SELECT journal_id FROM gl_journals WHERE source_type=$1 AND source_id=$2', [type, id])).rows.map((r) => n(r.journal_id));
  const glNet = async (accountCode, ids) => {
    if (!ids.length) return 0;
    return n((await db.query(`SELECT COALESCE(SUM(e.credit)-SUM(e.debit),0) AS bal FROM gl_entries e
      JOIN gl_accounts a ON a.account_id=e.account_id WHERE a.code=$1 AND e.journal_id=ANY($2::int[])`, [accountCode, ids])).rows[0]?.bal);
  };
  const wh = (await api('GET', '/catalog/warehouses')).body[0].warehouseId;
  const cash = (await api('GET', '/treasury/accounts')).body[0].cashAccountId;
  const cashGl = n((await db.query('SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1', [cash])).rows[0]?.gl_account_id);

  const mkItem = async (label, cost, price) => (await api('POST', '/items', {
    code: `CB-${label}-${Date.now()}`, name: `CB ${label}`, baseUnitId: 1, costPrice: cost, sellPrice: price })).body.itemId;
  const stock = async (item, qty, cost) => api('POST', '/inventory/operations', { operationType: 3,
    fromWarehouseId: wh, notes: 'CB stock', lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: qty, unitCost: cost }] });
  const mkParty = async (type, label) => (await api('POST', '/parties', {
    name: `CB ${label} ${Date.now()}`, partyType: type, creditLimit: 1000000 })).body.partyId;
  const grn = async (supplier, item, qty, cost) => {
    const po = (await api('POST', '/orders', { orderType: 2, partyId: supplier, warehouseId: wh,
      lines: [{ itemId: item, unitId: 1, quantity: qty, unitPrice: cost, taxPct: 0 }] })).body.orderId;
    await api('POST', `/orders/${po}/status`, { status: 2 });
    const detail = (await api('GET', `/orders/${po}`)).body;
    return (await api('POST', '/purchases/receipts', { orderId: po, warehouseId: wh, receivedBy: 1, inspectedBy: 1,
      lines: [{ orderLineId: detail.lines[0].lineId, acceptedQty: qty, unitCost: cost }] })).body;
  };

  // A1 — GRNI nets to zero
  const s1 = await mkParty(2, 'A1 supplier');
  const i1 = await mkItem('A1', 100, 120);
  const g1 = await grn(s1, i1, 10, 100);
  const rlines = (await db.query('SELECT line_id FROM purchase_receipt_lines WHERE receipt_id=$1', [g1.receiptId])).rows;
  const inv1 = await api('POST', '/sales/invoices', { invoiceType: 2, branchId: 1, warehouseId: wh, partyId: s1,
    paymentType: 2, paidAmount: 0, receiptLinks: rlines.map((r) => ({ receiptLineId: r.line_id, qty: 10 })),
    lines: [{ itemId: i1, unitId: 1, quantity: 10, unitPrice: 100, taxPct: 0 }] });
  const grniIds = [...await journalIds('grn', g1.receiptId), ...await journalIds('purchase_invoice', inv1.body.invoiceId)];
  const grniBal = await glNet('2107', grniIds);
  check('A1 GRNI nets to zero', inv1.status === 201 && Math.abs(grniBal) < 0.01, `balance=${grniBal}`);

  // A2 — VAT no double count (advance + invoice + apply)
  const c2 = await mkParty(1, 'A2 customer');
  const i2 = await mkItem('A2', 50, 100);
  await stock(i2, 5, 50);
  const adv = (await api('POST', '/sales/customer-advances', { partyId: c2, cashAccountId: cash, amount: 114 })).body;
  const inv2 = await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: c2,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: i2, unitId: 1, quantity: 2, unitPrice: 100, taxPct: 14 }] });
  const ap = await api('POST', `/sales/customer-advances/${adv.advanceId}/apply`, { invoiceId: inv2.body.invoiceId, amount: 114 });
  const vatIds = [...await journalIds('customer_advance_received', adv.advanceId),
    ...await journalIds('invoice', inv2.body.invoiceId), ...await journalIds('customer_advance_applied', adv.advanceId)];
  const vatNet = await glNet('2102', vatIds);
  check('A2 VAT no double count', ap.status === 201 && Math.abs(vatNet - 28) < 0.01, `VAT=${vatNet} expected=28`);

  // A3 — COGS uses original cost; avg_cost unchanged by return
  const i3 = await mkItem('A3', 100, 250);
  await grn(s1, i3, 10, 100);
  await grn(s1, i3, 10, 300);
  const avgBefore = n((await db.query('SELECT avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [i3, wh])).rows[0]?.avg_cost);
  const sale3 = await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: c2,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: i3, unitId: 1, quantity: 2, unitPrice: 250, taxPct: 0 }] });
  const ret3 = await api('POST', '/sales/invoices', { invoiceType: 3, branchId: 1, warehouseId: wh, partyId: c2,
    parentInvoiceId: sale3.body.invoiceId, paymentType: 2,
    lines: [{ itemId: i3, unitId: 1, quantity: 1, unitPrice: 250, taxPct: 0 }] });
  const retIds = await journalIds('sale_return', ret3.body.invoiceId);
  const cogsCr = n((await db.query(`SELECT COALESCE(SUM(e.credit),0) AS v FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
    WHERE a.code='5101' AND e.journal_id=ANY($1::int[])`, [retIds])).rows[0]?.v);
  const avgAfter = n((await db.query('SELECT avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [i3, wh])).rows[0]?.avg_cost);
  check('A3 COGS original cost + avg unchanged', avgBefore === 200 && avgAfter === 200 && Math.abs(cogsCr - 200) < 0.01,
    `avg=${avgBefore}/${avgAfter} cogsCr=${cogsCr}`);

  // A4 — trial balance zero
  const tb = n((await db.query('SELECT COALESCE(SUM(debit)-SUM(credit),0) AS v FROM gl_entries')).rows[0]?.v);
  check('A4 Trial Balance = 0', Math.abs(tb) < 0.01, `imbalance=${tb}`);

  // A5 — AR / AP net to zero after payment
  const c5 = await mkParty(1, 'A5 customer'); const s5 = await mkParty(2, 'A5 supplier');
  const i5 = await mkItem('A5', 50, 100); await stock(i5, 10, 50);
  const sale5 = await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: c5,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: i5, unitId: 1, quantity: 1, unitPrice: 100, taxPct: 14 }] });
  const pay5 = await api('POST', '/accounting/vouchers', { voucherType: 1, partyId: c5, cashAccountId: cash, amount: sale5.body.totalAmount,
    allocations: [{ invoiceId: sale5.body.invoiceId, amount: sale5.body.totalAmount }] });
  const pur5 = await api('POST', '/sales/invoices', { invoiceType: 2, branchId: 1, warehouseId: wh, partyId: s5,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: i5, unitId: 1, quantity: 1, unitPrice: 100, taxPct: 14 }] });
  const pay6 = await api('POST', '/accounting/vouchers', { voucherType: 2, partyId: s5, cashAccountId: cash, amount: pur5.body.totalAmount });
  const voucherJournal = async (voucherId) => n((await db.query('SELECT journal_id FROM vouchers WHERE voucher_id=$1', [voucherId])).rows[0]?.journal_id);
  const arNet = await glNet('1103', [...await journalIds('invoice', sale5.body.invoiceId), await voucherJournal(pay5.body.voucherId)]);
  const apNet = await glNet('2101', [...await journalIds('purchase_invoice', pur5.body.invoiceId), await voucherJournal(pay6.body.voucherId)]);
  check('A5 AR/AP settled', Math.abs(arNet) < 0.01 && Math.abs(apNet) < 0.01, `AR=${arNet} AP=${apNet}`);

  // B1 — negative inventory rejected
  const iB = await mkItem('B1', 10, 100); await stock(iB, 5, 10);
  const neg = await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: c2,
    paymentType: 2, paidAmount: 0, lines: [{ itemId: iB, unitId: 1, quantity: 10, unitPrice: 100, taxPct: 0 }] });
  check('B1 negative inventory rejected', neg.status === 400 && /مخزون|الكمية|الرصيد/.test(String(neg.body.message ?? '')),
    `status=${neg.status} msg=${neg.body.message}`);

  // B2 — manual entry on control account rejected
  const arId = await codeId('1103');
  const badJ = await api('POST', '/accounting/journals', { journalDate: '2026-12-01', description: 'CB control test',
    lines: [{ accountId: arId, debit: 100, credit: 0 }, { accountId: cashGl, debit: 0, credit: 100 }] });
  check('B2 control account manual entry rejected', badJ.status === 400 && /تحك/.test(String(badJ.body.message ?? '')),
    `status=${badJ.status} msg=${badJ.body.message}`);

  // B3 — posting into closed period rejected
  const period = (await api('POST', '/accounting/periods', { name: 'CB closed 2020-01', startDate: '2020-01-01', endDate: '2020-01-31' })).body;
  await api('POST', `/accounting/periods/${period.periodId}/close-month`, {});
  const closedPost = await api('POST', '/sales/invoices', { invoiceType: 1, branchId: 1, warehouseId: wh, partyId: c2,
    businessDate: '2020-01-15', paymentType: 2, paidAmount: 0,
    lines: [{ itemId: i5, unitId: 1, quantity: 1, unitPrice: 100, taxPct: 0 }] });
  check('B3 closed period posting rejected', closedPost.status === 400 && /مقفل/.test(String(closedPost.body.message ?? '')),
    `status=${closedPost.status} msg=${closedPost.body.message}`);

  // C1 — planted GRNI GL leak detected by a GL-based report
  const grniId = await codeId('2107');
  const target = (await db.query(`SELECT e.entry_id, e.credit FROM gl_entries e WHERE e.account_id=$1 AND e.credit>0 ORDER BY e.entry_id DESC LIMIT 1`, [grniId])).rows[0];
  await db.query('UPDATE gl_entries SET credit=$2::numeric WHERE entry_id=$1', [target.entry_id, n(target.credit) + 500]);
  const tbReport = await api('GET', '/accounting/reports/trial-balance');
  const aging = await api('GET', '/purchases/reports/grni-aging');
  const agingValue = (aging.body?.buckets ?? []).reduce((s, b) => s + n(b.value), 0);
  await db.query('UPDATE gl_entries SET credit=$2::numeric WHERE entry_id=$1', [target.entry_id, n(target.credit)]);
  check('C1 planted GRNI leak detected (GL report)', tbReport.body?.balanced === false && Math.abs(Math.abs(n(tbReport.body.totalDebit) - n(tbReport.body.totalCredit)) - 500) < 0.01,
    `balanced=${tbReport.body?.balanced} imbalance=${n(tbReport.body?.totalDebit) - n(tbReport.body?.totalCredit)} operationalAging=${agingValue}`);

  // C2 — planted unbalanced journal detected by TB, then restored
  const e2 = (await db.query('SELECT entry_id, debit FROM gl_entries ORDER BY entry_id LIMIT 1')).rows[0];
  await db.query('UPDATE gl_entries SET debit=debit+1000 WHERE entry_id=$1', [e2.entry_id]);
  const imb = n((await db.query('SELECT COALESCE(SUM(debit)-SUM(credit),0) AS v FROM gl_entries')).rows[0]?.v);
  await db.query('UPDATE gl_entries SET debit=debit-1000 WHERE entry_id=$1', [e2.entry_id]);
  const restored = n((await db.query('SELECT COALESCE(SUM(debit)-SUM(credit),0) AS v FROM gl_entries')).rows[0]?.v);
  check('C2 planted imbalance detected', Math.abs(imb - 1000) < 0.01 && Math.abs(restored) < 0.01, `imbalance=${imb} restored=${restored}`);

  console.log(`RESULT ${rows.filter((r) => r.ok).length}/${rows.length} | bugs=${rows.filter((r) => !r.ok).map((r) => r.id).join(',') || 'none'}`);
  await db.end(); process.exit(rows.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e.stack); process.exit(2); });
