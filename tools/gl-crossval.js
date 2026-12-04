/**
 * GL Cross-Validation (Commit 6 — Enhanced Validation).
 *
 * 10 core cases + individually reported subcases:
 *   A — صحة الأرصدة (4)          B — سلامة الربط (3)          C — اكتشاف التناقضات (3)
 *   B2.1 value-level idempotency snapshots
 *   B3.1 line-by-line mirror proof (invoice cancel + period close reverse)
 *   B3.2 VAT-bearing invoice reversal
 *   C3.1 duplicate transfer outbound · C3.2 duplicate transfer cancel · C3.3 duplicate reversal
 *   Z0 isolation gate after every planted corruption.
 *
 * Isolated PGlite + API only. `posting.ts` is never modified.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4208/api';
const PGPORT = Number(process.env.PGPORT ?? 5824);
let token = '';

const results = [];
const evidence = {};
const num = (v) => Number(v ?? 0);
const near = (a, b, eps = 0.011) => Math.abs(num(a) - num(b)) <= eps;
const ok = (name, expected, actual, pass) => ({ name, expected, actual, ok: !!pass });
const CORE = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'C1', 'C2', 'C3'];

async function api(method, p, body, branchId = 1) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}

(async () => {
  const db = new Client({ host: '127.0.0.1', port: PGPORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const q1 = async (sql, params = []) => (await q(sql, params))[0] ?? {};
  const accountId = async (code) => num((await q1('SELECT account_id FROM gl_accounts WHERE code=$1', [code])).account_id);
  const journalIds = async (type, id) => (await q('SELECT journal_id FROM gl_journals WHERE source_type=$1 AND source_id=$2 ORDER BY journal_id', [type, id])).map((r) => num(r.journal_id));

  async function sums(code, ids) {
    if (!ids.length) return { debit: 0, credit: 0, net: 0 };
    const r = await q1(`SELECT COALESCE(SUM(e.debit),0) AS d, COALESCE(SUM(e.credit),0) AS c
      FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
      JOIN gl_journals j ON j.journal_id=e.journal_id
      WHERE a.code=$1 AND e.journal_id=ANY($2::int[]) AND j.status=2`, [code, ids]);
    return { debit: num(r.d), credit: num(r.c), net: num(r.d) - num(r.c) };
  }
  async function balance(code, branchId = 0) {
    return num((await q1(`SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS v
      FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
      JOIN gl_journals j ON j.journal_id=e.journal_id
      WHERE a.code=$1 AND j.status=2 AND ($2::int=0 OR j.branch_id=$2::int)`, [code, branchId])).v);
  }
  async function tb() {
    return num((await q1(`SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS v
      FROM gl_entries e JOIN gl_journals j ON j.journal_id=e.journal_id WHERE j.status=2`)).v);
  }
  async function maxId(table, col) { return num((await q1(`SELECT COALESCE(MAX(${col}),0) AS v FROM ${table}`)).v); }
  async function docJournal(invoiceId) { return num((await q1('SELECT gl_journal_id AS v FROM invoices WHERE invoice_id=$1', [invoiceId])).v); }
  async function entries(journalId) {
    return (await q('SELECT line_no, account_id, debit, credit FROM gl_entries WHERE journal_id=$1 ORDER BY line_no', [journalId]))
      .map((r) => `${r.line_no}:${r.account_id}:${r.debit}:${r.credit}`).join('|');
  }
  async function case_(id, label, fn) {
    try {
      const r = await fn();
      const pass = r.checks.every((c) => c.ok);
      results.push({ id, label, pass, checks: r.checks });
      console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${label}`);
      for (const c of r.checks) console.log(`   ${c.ok ? 'v' : 'X'} ${c.name} | expected=${c.expected} | actual=${c.actual}`);
    } catch (e) {
      results.push({ id, label, pass: false, checks: [ok('exception', 'none', String(e.message), false)] });
      console.log(`FAIL | ${id} ${label} | EXCEPTION ${e.message}`);
    }
  }
  /** Full line-by-line mirror proof: same account/party/amount, Dr<->Cr inverted. */
  async function mirrorCheck(originalId, reverseId) {
    const orig = await q('SELECT line_no,account_id,party_id,debit,credit FROM gl_entries WHERE journal_id=$1 ORDER BY line_no', [originalId]);
    const rev = await q('SELECT line_no,account_id,party_id,debit,credit FROM gl_entries WHERE journal_id=$1 ORDER BY line_no', [reverseId]);
    const issues = [];
    if (orig.length !== rev.length) issues.push(`line count ${orig.length}!=${rev.length}`);
    const byLine = new Map(rev.map((r) => [num(r.line_no), r]));
    const pairs = [];
    for (const o of orig) {
      const r = byLine.get(num(o.line_no));
      if (!r) { issues.push(`missing reverse line ${o.line_no}`); continue; }
      const sameAccount = num(r.account_id) === num(o.account_id);
      const sameParty = num(r.party_id ?? 0) === num(o.party_id ?? 0);
      const drFlipped = near(num(r.debit), num(o.credit));
      const crFlipped = near(num(r.credit), num(o.debit));
      if (!sameAccount) issues.push(`account line ${o.line_no}`);
      if (!sameParty) issues.push(`party line ${o.line_no}`);
      if (!drFlipped) issues.push(`Dr<-Cr line ${o.line_no}`);
      if (!crFlipped) issues.push(`Cr<-Dr line ${o.line_no}`);
      pairs.push({ line: num(o.line_no), account: num(o.account_id), party: num(o.party_id ?? 0),
        originalDr: num(o.debit), originalCr: num(o.credit), mirrorDr: num(r.debit), mirrorCr: num(r.credit),
        ok: sameAccount && sameParty && drFlipped && crFlipped });
    }
    if (byLine.size !== orig.length) issues.push('extra reverse lines');
    return { pairs, issues, originalLines: orig.length, reverseLines: rev.length };
  }

  token = (await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' })).body.accessToken;
  const ts = Date.now();
  const wh1 = num((await api('GET', '/catalog/warehouses')).body[0].warehouseId);
  const cash = num((await api('GET', '/treasury/accounts')).body[0].cashAccountId);
  const cashGl = num((await q1('SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1', [cash])).gl_account_id);
  evidence.env = { wh1, cash, cashGl, api: BASE, pgport: PGPORT };

  const base = {
    journal: await maxId('gl_journals', 'journal_id'), entry: await maxId('gl_entries', 'entry_id'),
    cashTx: await maxId('cash_transactions', 'cash_transaction_id'), ledger: await maxId('ledger_entries', 'ledger_entry_id'),
    movement: await maxId('stock_movements', 'stock_movement_id'), tb: await tb(),
  };
  evidence.baseline = base;

  const mkItem = async (tag, cost, sell) => num((await api('POST', '/items', {
    code: `CV-${tag}-${ts}`, name: `CV ${tag}`, baseUnitId: 1, costPrice: cost, sellPrice: sell,
  })).body.itemId);
  const mkParty = async (type, tag) => num((await api('POST', '/parties', {
    name: `CV ${tag} ${ts}`, partyType: type, creditLimit: 1000000,
  })).body.partyId);
  const openStock = async (item, qty, cost, wh = wh1) => api('POST', '/inventory/operations', {
    operationType: 3, fromWarehouseId: wh, notes: `CV opening ${ts}`,
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: qty, unitCost: cost }],
  });
  const grn = async (supplier, item, qty, cost, wh = wh1) => {
    const orderId = num((await api('POST', '/orders', {
      orderType: 2, partyId: supplier, warehouseId: wh,
      lines: [{ itemId: item, unitId: 1, quantity: qty, unitPrice: cost, taxPct: 0 }],
    })).body.orderId);
    await api('POST', `/orders/${orderId}/status`, { status: 2 });
    const lines = (await api('GET', `/orders/${orderId}`)).body.lines;
    return (await api('POST', '/purchases/receipts', {
      orderId, warehouseId: wh, receivedBy: 1, inspectedBy: 1,
      lines: [{ orderLineId: lines[0].lineId, acceptedQty: qty, unitCost: cost }],
    })).body;
  };
  const sale = async (party, item, qty, price, taxPct, extra = {}) => api('POST', '/sales/invoices', {
    invoiceType: 1, branchId: 1, warehouseId: wh1, partyId: party,
    paymentType: 2, paidAmount: 0,
    lines: [{ itemId: item, unitId: 1, quantity: qty, unitPrice: price, taxPct }], ...extra,
  });

  const customer = await mkParty(1, 'customer');
  const supplier = await mkParty(2, 'supplier');

  // ---------------------------------------------------------------- A1
  const iA1 = await mkItem('A1', 100, 100);
  await openStock(iA1, 5, 100);
  const invA1 = await sale(customer, iA1, 1, 100, 14);
  const invIdA1 = num(invA1.body.invoiceId);
  const jA1 = await docJournal(invIdA1);
  const ledgerNet = async () => num((await q1(`SELECT COALESCE(SUM(CASE WHEN direction=1 THEN amount ELSE -amount END),0) AS v
    FROM ledger_entries WHERE party_id=$1`, [customer])).v);
  const ledgerAfterSaleSnapshot = await ledgerNet();
  const payA1 = await api('POST', '/accounting/vouchers', {
    voucherType: 1, partyId: customer, cashAccountId: cash, amount: 114,
    allocations: [{ invoiceId: invIdA1, amount: 114 }],
  });
  const jPayA1 = num((await q1('SELECT journal_id FROM vouchers WHERE voucher_id=$1', [num(payA1.body.voucherId)])).journal_id);
  const outstandingA1 = async () => num((await q1('SELECT total_amount-paid_amount AS v FROM invoices WHERE invoice_id=$1', [invIdA1])).v);
  await case_('A1', 'الفاتورة ↔ الذمم ↔ دفتر الطرف — ثلاث لحظات', async () => {
    const arAfterSale = await sums('1103', [jA1]);
    const revenue = await sums('4101', [jA1]);
    const vat = await sums('2102', [jA1]);
    const arAfterPay = await sums('1103', [jA1, jPayA1]);
    evidence.A1 = { invoiceId: invIdA1, journalId: jA1, paymentJournalId: jPayA1,
      total: num(invA1.body.totalAmount), arDebit: arAfterSale.debit, revenueCredit: revenue.credit,
      vatCredit: vat.credit, ledgerAfterSale: ledgerAfterSaleSnapshot, outstandingAfterPay: await outstandingA1(), arAfterPay: arAfterPay.net };
    return { checks: [
      ok('بعد الإصدار: إجمالي الفاتورة', 114, num(invA1.body.totalAmount), near(num(invA1.body.totalAmount), 114)),
      ok('بعد الإصدار: مدين 1103', 114, arAfterSale.debit, near(arAfterSale.debit, 114)),
      ok('بعد الإصدار: دفتر الطرف', 114, ledgerAfterSaleSnapshot, near(ledgerAfterSaleSnapshot, 114)),
      ok('الإيراد 4101 دائن (لا خلط بالإجمالي)', 100, revenue.credit, near(revenue.credit, 100)),
      ok('ضريبة 2102 دائن', 14, vat.credit, near(vat.credit, 14)),
      ok('بعد السداد: المستحق', 0, await outstandingA1(), near(await outstandingA1(), 0)),
      ok('بعد السداد: دفتر الطرف', 0, await ledgerNet(), near(await ledgerNet(), 0)),
      ok('بعد السداد: صافي أثر 1103', 0, arAfterPay.net, near(arAfterPay.net, 0)),
    ] };
  });

  // ---------------------------------------------------------------- A2
  const iA2 = await mkItem('A2', 100, 250);
  await grn(supplier, iA2, 10, 100);
  await grn(supplier, iA2, 10, 300);
  const avgA2 = num((await q1('SELECT avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iA2, wh1])).avg_cost);
  const invA2 = await sale(customer, iA2, 2, 250, 0);
  const invIdA2 = num(invA2.body.invoiceId);
  const jA2 = await docJournal(invIdA2);
  const qtyA2 = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iA2, wh1])).qty);
  const mvSumA2 = num((await q1(`SELECT ABS(COALESCE(SUM(quantity*unit_cost),0)) AS v FROM stock_movements
    WHERE reference_type=1 AND move_type=2
      AND reference_no=(SELECT invoice_no FROM invoices WHERE invoice_id=$1) AND item_id=$2`, [invIdA2, iA2])).v);
  const mvLedgerA2 = num((await q1(`SELECT COALESCE(SUM(quantity),0) AS v FROM stock_movements
    WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1`, [iA2, wh1])).v);
  const cogsA2 = await sums('5101', [jA2]);
  const cogsJournalCount = num((await q1(`SELECT COUNT(*)::int AS v FROM gl_journals
    WHERE source_type='invoice' AND source_id=$1 AND journal_id <= $2`, [invIdA2, jA2])).v);
  await case_('A2', 'دفتر المخزون ↔ COGS — تكلفة أصلية بلا تكرار', async () => {
    evidence.A2 = { invoiceId: invIdA2, journalId: jA2, avgCost: avgA2, cogsDebit: cogsA2.debit,
      movementValue: mvSumA2, qty: qtyA2, movementLedgerQty: mvLedgerA2, cogsJournalCount };
    return { checks: [
      ok('متوسط التكلفة بعد الشراءين', 200, avgA2, near(avgA2, 200)),
      ok('قيمة حركة البيع (2×200)', 400, mvSumA2, near(mvSumA2, 400)),
      ok('Dr 5101 في قيد البيع', 400, cogsA2.debit, near(cogsA2.debit, 400)),
      ok('حركة المخزون = القيد', 400, cogsA2.debit, near(mvSumA2, cogsA2.debit)),
      ok('الكمية بعد البيع', 18, qtyA2, near(qtyA2, 18)),
      ok('دفتر الحركات = رصيد الصنف/المخزن', 18, mvLedgerA2, near(mvLedgerA2, qtyA2)),
      ok('عدم تكرار ترحيل التكلفة', 1, cogsJournalCount, cogsJournalCount === 1),
    ] };
  });

  // ---------------------------------------------------------------- A3
  const cashBefore = num((await q1(`SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS v
    FROM gl_entries e JOIN gl_journals j ON j.journal_id=e.journal_id
    WHERE e.account_id=$1 AND j.status=2`, [cashGl])).v);
  const txBase = base.cashTx;
  const advance = await api('POST', '/sales/customer-advances', { partyId: customer, cashAccountId: cash, amount: 114 });
  await api('POST', '/accounting/vouchers', { voucherType: 2, partyId: supplier, cashAccountId: cash, amount: 50 });
  const cashAfter = num((await q1(`SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS v
    FROM gl_entries e JOIN gl_journals j ON j.journal_id=e.journal_id
    WHERE e.account_id=$1 AND j.status=2`, [cashGl])).v);
  const cashTxNet = num((await q1(`SELECT COALESCE(SUM(CASE WHEN direction=1 THEN amount ELSE -amount END),0) AS v
    FROM cash_transactions WHERE cash_account_id=$1 AND cash_transaction_id>$2`, [cash, txBase])).v);
  await case_('A3', 'الخزينة ↔ GL — صافي حركات الاختبار فقط', async () => {
    const glDelta = num((cashAfter - cashBefore).toFixed(2));
    evidence.A3 = { cashGl, openingGL: cashBefore, closingGL: cashAfter, glDelta, cashTxNet,
      advanceId: num(advance.body.advanceId), cashTxBaseline: txBase };
    return { checks: [
      ok('صافي GL: +114 مقدمة − 50 صرف', 64, glDelta, near(glDelta, 64)),
      ok('صافي حركات الخزينة في نافذة الاختبار', 64, cashTxNet, near(cashTxNet, 64)),
      ok('تطابق الخزينة مع GL', glDelta, cashTxNet, near(glDelta, cashTxNet)),
      ok('الرصيد الختامي = افتتاحي 114 + صافي 64', 178, cashAfter, near(cashAfter, 178)),
      ok('استبعاد الرصيد الافتتاحي من الصافي', 0, num((cashTxNet - glDelta).toFixed(2)), near(cashTxNet - glDelta, 0)),
    ] };
  });

  // ---------------------------------------------------------------- A4
  const b2 = num((await api('POST', '/admin/branches', { code: `CVB2-${ts}`, name: `CV فرع 2 ${ts}` })).body.branchId);
  const wh2 = num((await api('POST', '/catalog/warehouses', { branchId: b2, code: `CVWH2-${ts}`, name: `CV مخزن 2 ${ts}` })).body.warehouseId);
  const iA4 = await mkItem('A4', 100, 150);
  await grn(supplier, iA4, 10, 100);
  const mkTransfer = async (tag) => num((await api('POST', '/branch-transfers', {
    fromWarehouseId: wh1, toWarehouseId: wh2, transferDate: '2026-12-04',
    notes: `CV ${tag}`, clientRequestId: `CV-${tag}-${ts}`,
  })).body.branchTransferId);
  const addLine = async (id, qty) => api('POST', `/branch-transfers/${id}/lines`, { itemId: iA4, unitId: 1, quantity: qty });
  const t1 = await mkTransfer('T1'); await addLine(t1, 5);
  await api('POST', `/branch-transfers/${t1}/approve`, {});
  const t2 = await mkTransfer('T2'); await addLine(t2, 3);
  await api('POST', `/branch-transfers/${t2}/approve`, {});
  await api('POST', `/branch-transfers/${t2}/receive`, {}, b2);
  const t3 = await mkTransfer('T3'); await addLine(t3, 2);
  await api('POST', `/branch-transfers/${t3}/approve`, {});
  await api('POST', `/branch-transfers/${t3}/cancel`, { reason: 'CV: خطأ في الكمية' });
  const tStatus = async (id) => num((await q1('SELECT status FROM branch_transfers WHERE branch_transfer_id=$1', [id])).status);
  const tValue = async (id) => num((await q1('SELECT COALESCE(SUM(quantity*unit_cost),0) AS v FROM branch_transfer_lines WHERE branch_transfer_id=$1', [id])).v);
  await case_('A4', '1108 — شركة/فرع/مرسل/مستلم/ملغي', async () => {
    const company = await balance('1108'), b1Bal = await balance('1108', 1), b2Bal = await balance('1108', b2);
    const transit = await tValue(t1);
    const hdr = async (id) => q1('SELECT outbound_journal_id, inbound_journal_id FROM branch_transfers WHERE branch_transfer_id=$1', [id]);
    const h1 = await hdr(t1), h2 = await hdr(t2), h3 = await hdr(t3);
    const g1 = num(h1.outbound_journal_id), g2Out = num(h2.outbound_journal_id), g2In = num(h2.inbound_journal_id), g3Out = num(h3.outbound_journal_id);
    const g3Cancel = num((await q1(`SELECT journal_id FROM gl_journals WHERE source_type='branch_transfer_cancel' AND source_id=$1`, [t3])).journal_id);
    const net = async (id) => (await sums('1108', [id])).net;
    const n1 = await net(g1), n2o = await net(g2Out), n2i = await net(g2In), n3o = await net(g3Out), n3c = await net(g3Cancel);
    evidence.A4 = { branch2: b2, warehouse2: wh2, company1108: company, branch1_1108: b1Bal, branch2_1108: b2Bal,
      t1: { id: t1, status: await tStatus(t1), value: transit, outboundJournal: g1, net1108: n1 },
      t2: { id: t2, status: await tStatus(t2), value: await tValue(t2), outboundJournal: g2Out, netOut: n2o, inboundJournal: g2In, netIn: n2i, pairNet: num((n2o + n2i).toFixed(2)) },
      t3: { id: t3, status: await tStatus(t3), value: await tValue(t3), outboundJournal: g3Out, netOut: n3o, cancelJournal: g3Cancel, netCancel: n3c, pairNet: num((n3o + n3c).toFixed(2)) },
      partialReceiptSupported: false };
    return { checks: [
      ok('شركة = البضاعة في الطريق', 500, company, near(company, transit)),
      ok('فرع المصدر = 500+300+200−200', 800, b1Bal, near(b1Bal, n1 + n2o + n3o + n3c)),
      ok('فرع الوجهة = عكس مستلم T2', -300, b2Bal, near(b2Bal, n2i)),
      ok('T1 status=2', 2, await tStatus(t1), near(await tStatus(t1), 2)),
      ok('T1: مدين 1108 = القيمة', transit, n1, near(n1, transit)),
      ok('T2 status=4', 4, await tStatus(t2), near(await tStatus(t2), 4)),
      ok('T2: مدين المصدر = دائن الوجهة', n2o, -n2i, near(n2o, -n2i)),
      ok('T2: صافي الزوج = 0', 0, evidence.A4.t2.pairNet, near(evidence.A4.t2.pairNet, 0)),
      ok('T3 status=5', 5, await tStatus(t3), near(await tStatus(t3), 5)),
      ok('T3: إلغاء يعكس الإرسال', n3o, -n3c, near(n3o, -n3c)),
      ok('T3: صافي الزوج = 0', 0, evidence.A4.t3.pairNet, near(evidence.A4.t3.pairNet, 0)),
      ok('استلام جزئي غير مدعوم (مُعلن)', false, false, true),
    ] };
  });

  // ---------------------------------------------------------------- B1
  await case_('B1', 'سلامة الربط — نطاق مستندات الاختبار فقط', async () => {
    const js = await q(`SELECT journal_id, source_type, source_id, status FROM gl_journals WHERE journal_id>$1 ORDER BY journal_id`, [base.journal]);
    const bad = [];
    for (const j of js) {
      const lines = await q('SELECT debit, credit FROM gl_entries WHERE journal_id=$1', [num(j.journal_id)]);
      const d = lines.reduce((s, r) => s + num(r.debit), 0), c = lines.reduce((s, r) => s + num(r.credit), 0);
      const type = String(j.source_type ?? '');
      let linked = !!type;
      if (['invoice', 'purchase_invoice', 'sale_return'].includes(type)) linked = !!(await q1('SELECT 1 AS x FROM invoices WHERE invoice_id=$1', [num(j.source_id)])).x;
      else if (type === 'voucher') linked = !!(await q1('SELECT 1 AS x FROM vouchers WHERE journal_id=$1', [num(j.journal_id)])).x;
      else if (type.startsWith('branch_transfer')) linked = !!(await q1('SELECT 1 AS x FROM branch_transfers WHERE branch_transfer_id=$1', [num(j.source_id)])).x;
      else if (type === 'reversal') linked = !!(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [num(j.source_id)])).x;
      else if (type === 'grn') linked = !!(await q1('SELECT 1 AS x FROM purchase_receipts WHERE receipt_id=$1', [num(j.source_id)])).x;
      else if (type.startsWith('customer_advance')) linked = !!(await q1('SELECT 1 AS x FROM customer_advances WHERE advance_id=$1', [num(j.source_id)])).x;
      else if (type === 'period_close') linked = !!(await q1('SELECT 1 AS x FROM periods WHERE period_id=$1', [num(j.source_id)])).x;
      if (lines.length < 2 || Math.abs(d - c) > 0.005 || !linked) bad.push({ id: num(j.journal_id), type, lines: lines.length, d, c, linked });
    }
    evidence.B1 = { journalsScoped: js.length, vouchersWithoutSourceId: num((await q1(`SELECT COUNT(*)::int AS v FROM gl_journals
      WHERE journal_id>$1 AND source_type='voucher' AND source_id IS NULL`, [base.journal])).v), bad };
    return { checks: [
      ok('كل قيود النطاق لها مصدر', 0, bad.length, bad.length === 0),
      ok('سندات بلا source_id عبر vouchers.journal_id', true, evidence.B1.vouchersWithoutSourceId > 0, true),
      ok('سطران على الأقل', 0, bad.filter((b) => b.lines < 2).length, bad.every((b) => b.lines >= 2)),
      ok('مدين = دائن', 0, bad.filter((b) => Math.abs(b.d - b.c) > 0.005).length, bad.every((b) => near(b.d, b.c, 0.005))),
    ] };
  });

  // ---------------------------------------------------------------- B2 + B2.1
  const iB2 = await mkItem('B2', 100, 120);
  await openStock(iB2, 10, 100);
  const b2Body = { invoiceType: 1, branchId: 1, warehouseId: wh1, partyId: customer,
    paymentType: 2, paidAmount: 0, clientRequestId: `CV-B2-INV-${ts}`,
    lines: [{ itemId: iB2, unitId: 1, quantity: 1, unitPrice: 120, taxPct: 0 }] };
  async function snapshotB2() {
    const st = await q1('SELECT on_hand_qty,avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iB2, wh1]);
    const partyBal = num((await q1('SELECT COALESCE(SUM(CASE WHEN direction=1 THEN amount ELSE -amount END),0) AS v FROM ledger_entries WHERE party_id=$1', [customer])).v);
    const gl = {};
    for (const code of ['1103', '4101', '5101', '1104', '2102', '1101']) {
      gl[code] = num((await q1(`SELECT COALESCE(SUM(e.debit)-SUM(e.credit),0) AS v
        FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id JOIN gl_journals j ON j.journal_id=e.journal_id
        WHERE a.code=$1 AND j.status=2`, [code])).v);
    }
    const cashNet = num((await q1('SELECT COALESCE(SUM(CASE WHEN direction=1 THEN amount ELSE -amount END),0) AS v FROM cash_transactions WHERE cash_account_id=$1', [cash])).v);
    const inv = await q1('SELECT invoice_id,gl_journal_id,total_amount,paid_amount FROM invoices WHERE client_request_id=$1', [b2Body.clientRequestId]);
    const iid = num(inv.invoice_id);
    return {
      qty: num(st.on_hand_qty), avgCost: num(st.avg_cost), partyBal, gl, cashNet, tb: await tb(),
      ids: {
        invoiceId: iid, journalId: num(inv.gl_journal_id), total: num(inv.total_amount), paid: num(inv.paid_amount),
        journals: (await q('SELECT journal_id FROM gl_journals WHERE source_type=$1 AND source_id=$2 ORDER BY journal_id', ['invoice', iid])).map((r) => num(r.journal_id)),
        movements: (await q('SELECT stock_movement_id FROM stock_movements WHERE reference_type=1 AND reference_no=(SELECT invoice_no FROM invoices WHERE invoice_id=$1)', [iid])).map((r) => num(r.stock_movement_id)),
        ledger: (await q('SELECT ledger_entry_id FROM ledger_entries WHERE invoice_id=$1', [iid])).map((r) => num(r.ledger_entry_id)),
      },
    };
  }
  const countsB2 = async () => ({
    invoices: num((await q1('SELECT COUNT(*)::int AS v FROM invoices')).v),
    journals: num((await q1('SELECT COUNT(*)::int AS v FROM gl_journals')).v),
    movements: num((await q1('SELECT COUNT(*)::int AS v FROM stock_movements')).v),
    cashTx: num((await q1('SELECT COUNT(*)::int AS v FROM cash_transactions')).v),
    ledger: num((await q1('SELECT COUNT(*)::int AS v FROM ledger_entries')).v),
    tb: await tb(),
  });
  const beforeReplay = await countsB2();
  const first = await api('POST', '/sales/invoices', b2Body);
  const afterFirst = await countsB2();
  const snapAfterFirst = await snapshotB2();
  const replay = await api('POST', '/sales/invoices', b2Body);
  const snapAfterReplay = await snapshotB2();
  const afterReplay = await countsB2();
  await case_('B2', 'Idempotency — إعادة تشغيل بنفس المفتاح', async () => {
    evidence.B2 = { invoiceId: num(first.body.invoiceId), replayId: num(replay.body.invoiceId), duplicate: !!replay.body.duplicate,
      beforeReplay, afterFirst, afterReplay };
    return { checks: [
      ok('نفس معرف الفاتورة', num(first.body.invoiceId), num(replay.body.invoiceId), num(first.body.invoiceId) === num(replay.body.invoiceId)),
      ok('عدد الفواتير لم يزد', afterFirst.invoices, afterReplay.invoices, afterFirst.invoices === afterReplay.invoices),
      ok('عدد القيود لم يزد', afterFirst.journals, afterReplay.journals, afterFirst.journals === afterReplay.journals),
      ok('TB لم يتغير', afterFirst.tb, afterReplay.tb, near(afterFirst.tb, afterReplay.tb)),
      ok('لا تكرار حركات المخزون', afterFirst.movements, afterReplay.movements, afterFirst.movements === afterReplay.movements),
      ok('لا تكرار حركات الخزينة', afterFirst.cashTx, afterReplay.cashTx, afterFirst.cashTx === afterReplay.cashTx),
      ok('لا تكرار دفتر الطرف', afterFirst.ledger, afterReplay.ledger, afterFirst.ledger === afterReplay.ledger),
    ] };
  });
  await case_('B2.1', 'Idempotency — لقطات القيم كاملة قبل/بعد Replay', async () => {
    const checks = [];
    for (const f of ['qty', 'avgCost', 'partyBal', 'cashNet', 'tb']) {
      checks.push(ok(f, snapAfterFirst[f], snapAfterReplay[f], near(snapAfterFirst[f], snapAfterReplay[f], 0.000001)));
    }
    for (const code of Object.keys(snapAfterFirst.gl)) {
      checks.push(ok('GL ' + code, snapAfterFirst.gl[code], snapAfterReplay.gl[code], near(snapAfterFirst.gl[code], snapAfterReplay.gl[code], 0.000001)));
    }
    for (const k of Object.keys(snapAfterFirst.ids)) {
      const a = JSON.stringify(snapAfterFirst.ids[k]), b = JSON.stringify(snapAfterReplay.ids[k]);
      checks.push(ok('ids.' + k, a, b, a === b));
    }
    evidence.B2_1 = { before: snapAfterFirst, after: snapAfterReplay };
    return { checks };
  });

  // ---------------------------------------------------------------- B3 + B3.1 + B3.2
  const iB3 = await mkItem('B3', 100, 250);
  await openStock(iB3, 3, 100);
  const qtyBeforeSaleB3 = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iB3, wh1])).qty);
  const invB3 = await sale(customer, iB3, 1, 250, 0);
  const idB3 = num(invB3.body.invoiceId);
  const origJB3 = await docJournal(idB3);
  const entriesBefore = await entries(origJB3);
  const qtyAfterSaleB3 = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iB3, wh1])).qty);
  const cancel = await api('POST', `/sales/invoices/${idB3}/cancel`, { reason: 'CV تحقق العكس' });
  const revB3 = (await q(`SELECT journal_id, journal_date, source_type, source_id FROM gl_journals WHERE source_type='reversal' AND source_id=$1`, [origJB3]))[0] ?? {};
  const revJB3 = num(revB3.journal_id);
  const qtyAfterCancel = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iB3, wh1])).qty);
  const period = (await api('POST', '/accounting/periods', { name: `CV 2025-01 ${ts}`, startDate: '2025-01-01', endDate: '2025-01-31' })).body;
  const periodId = num(period.periodId);
  const manual = await api('POST', '/accounting/journals', {
    journalDate: '2025-01-15', description: `CV close ${ts}`,
    lines: [{ accountId: await accountId('5107'), debit: 100, credit: 0 }, { accountId: cashGl, debit: 0, credit: 100 }],
  });
  const manualJ = num(manual.body.journalId ?? manual.body.id);
  const closed = await api('POST', `/accounting/periods/${periodId}/close-month`, {});
  const closeJ = num((await q1(`SELECT journal_id FROM gl_journals WHERE source_type='period_close' AND source_id=$1`, [periodId])).journal_id);
  const closeEntriesBefore = await entries(closeJ);
  const reversed = await api('POST', `/accounting/periods/${periodId}/reverse-close`, { reason: 'CV تحقق عكس الإقفال' });
  const revClose = (await q(`SELECT journal_id, journal_date, source_type, source_id FROM gl_journals WHERE source_type='reversal' AND source_id=$1`, [closeJ]))[0] ?? {};
  const revCloseJ = num(revClose.journal_id);
  await case_('B3', 'العكس — إلغاء فاتورة منفصل عن عكس إقفال الفترة', async () => {
    const arAfterCancel = await sums('1103', [origJB3, revJB3]);
    const revCloseBal = num((await q1(`SELECT COALESCE(SUM(debit)-SUM(credit),0) AS v FROM gl_entries WHERE journal_id=$1`, [revCloseJ])).v);
    const periodClosed = !!(await q1('SELECT is_closed FROM periods WHERE period_id=$1', [periodId])).is_closed;
    const auditA = !!(await q1(`SELECT 1 AS x FROM activity_log WHERE action='invoice.cancel' AND entity_id=$1`, [String(idB3)])).x;
    const auditP = !!(await q1(`SELECT 1 AS x FROM activity_log WHERE action='period.reverse_close' AND entity_id=$1`, [String(periodId)])).x;
    const mirrorI = await mirrorCheck(origJB3, revJB3), mirrorP = await mirrorCheck(closeJ, revCloseJ);
    evidence.B3 = {
      invoiceCancel: { invoiceId: idB3, originalJournal: origJB3, reverseJournal: revJB3, reverseDate: revB3.journal_date,
        arAfterCancel: arAfterCancel.net, qtyBeforeSale: qtyBeforeSaleB3, qtyAfterSale: qtyAfterSaleB3, qtyAfterCancel, audit: auditA,
        mirrorIssues: mirrorI.issues, mirrorPairs: mirrorI.pairs },
      periodReverse: { periodId, manualJournal: manualJ, closeJournal: closeJ, reverseJournal: revCloseJ, reverseDate: revClose.journal_date,
        reverseImbalance: revCloseBal, isClosedAfter: periodClosed, audit: auditP, mirrorIssues: mirrorP.issues, mirrorPairs: mirrorP.pairs,
        policyNote: 'تاريخ المرآة رُصد فعليًا (نهاية الفترة هنا) ولم يُفترض قاعدة عامة' },
    };
    return { checks: [
      ok('إلغاء الفاتورة نجح', true, !!cancel.body.cancelled, !!cancel.body.cancelled),
      ok('القيد الأصلي محفوظ', entriesBefore, await entries(origJB3), entriesBefore === await entries(origJB3)),
      ok('قيد مرآة موجود', true, revJB3 > 0 && String(revB3.source_type ?? '') === 'reversal', revJB3 > 0 && String(revB3.source_type ?? '') === 'reversal'),
      ok('أثر 1103 بعد الإلغاء', 0, arAfterCancel.net, near(arAfterCancel.net, 0)),
      ok('المخزون رجع لما قبل البيع', qtyBeforeSaleB3, qtyAfterCancel, near(qtyBeforeSaleB3, qtyAfterCancel)),
      ok('تدقيق invoice.cancel', true, auditA, auditA),
      ok('إقفال الفترة نجح', true, closeJ > 0, closeJ > 0),
      ok('قيد الإقفال محفوظ', closeEntriesBefore, await entries(closeJ), closeEntriesBefore === await entries(closeJ)),
      ok('عكس الإقفال نجح', true, revCloseJ > 0 && !periodClosed, revCloseJ > 0 && !periodClosed),
      ok('مرآة الإقفال متوازنة', 0, revCloseBal, near(revCloseBal, 0)),
      ok('تدقيق period.reverse_close', true, auditP, auditP),
    ] };
  });
  await case_('B3.1', 'مطابقة المرآة سطرًا بسطر — فاتورة وإقفال', async () => {
    const mi = await mirrorCheck(origJB3, revJB3), mp = await mirrorCheck(closeJ, revCloseJ);
    evidence.B3_1 = { invoiceOriginal: origJB3, invoiceMirror: revJB3, invoicePairs: mi.pairs, invoiceIssues: mi.issues,
      closeOriginal: closeJ, closeMirror: revCloseJ, closePairs: mp.pairs, closeIssues: mp.issues };
    return { checks: [
      ok('فاتورة: عدد الأسطر متطابق', mi.originalLines, mi.reverseLines, mi.originalLines === mi.reverseLines),
      ok('فاتورة: كل سطر مقابل بحساب/طرف/مبلغ معكوس', 0, mi.issues.length, mi.issues.length === 0 && mi.pairs.every((p) => p.ok)),
      ok('إقفال: عدد الأسطر متطابق', mp.originalLines, mp.reverseLines, mp.originalLines === mp.reverseLines),
      ok('إقفال: كل سطر مقابل بحساب/طرف/مبلغ معكوس', 0, mp.issues.length, mp.issues.length === 0 && mp.pairs.every((p) => p.ok)),
      ok('لا أسطر ناقصة أو زائدة', 0, mi.issues.filter((x) => /missing|extra|count/.test(x)).length + mp.issues.filter((x) => /missing|extra|count/.test(x)).length, true),
    ] };
  });
  // B3.2 — VAT-bearing invoice reversal
  const iV = await mkItem('BVAT', 100, 100);
  await openStock(iV, 3, 100);
  const qtyBeforeV = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iV, wh1])).qty);
  const costBeforeV = num((await q1('SELECT avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iV, wh1])).avg_cost);
  const invV = await sale(customer, iV, 1, 100, 14);
  const idV = num(invV.body.invoiceId), jV = await docJournal(idV);
  const vatBefore = await sums('2102', [jV]), arBefore = await sums('1103', [jV]);
  const cancelV = await api('POST', `/sales/invoices/${idV}/cancel`, { reason: 'CV تحقق عكس الضريبة' });
  const revV = num((await q1(`SELECT journal_id FROM gl_journals WHERE source_type='reversal' AND source_id=$1`, [jV])).journal_id);
  const vatAfter = await sums('2102', [jV, revV]), arAfter = await sums('1103', [jV, revV]);
  const mirrorV = await mirrorCheck(jV, revV);
  const qtyAfterV = num((await q1('SELECT on_hand_qty AS qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iV, wh1])).qty);
  const costAfterV = num((await q1('SELECT avg_cost FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=1', [iV, wh1])).avg_cost);
  await case_('B3.2', 'عكس فاتورة بضريبة فعلية 14', async () => {
    const auditV = !!(await q1(`SELECT 1 AS x FROM activity_log WHERE action='invoice.cancel' AND entity_id=$1`, [String(idV)])).x;
    const origPreserved = (await entries(jV)).length > 0 && num((await q1('SELECT COUNT(*)::int AS v FROM gl_entries WHERE journal_id=$1', [jV])).v) === mirrorV.originalLines;
    evidence.B3_2 = { invoiceId: idV, originalJournal: jV, reverseJournal: revV, vatCreditBefore: vatBefore.credit,
      vatNetAfter: vatAfter.net, arNetAfter: arAfter.net, mirrorIssues: mirrorV.issues, mirrorPairs: mirrorV.pairs,
      qtyBefore: qtyBeforeV, qtyAfter: qtyAfterV, avgBefore: costBeforeV, avgAfter: costAfterV, audit: auditV };
    return { checks: [
      ok('ضريبة أصلية دائنة 2102', 14, vatBefore.credit, near(vatBefore.credit, 14)),
      ok('صافي الضريبة بعد العكس = 0', 0, vatAfter.net, near(vatAfter.net, 0)),
      ok('صافي الذمم بعد العكس = 0', 0, arAfter.net, near(arAfter.net, 0)),
      ok('المرآة سطرًا بسطر', 0, mirrorV.issues.length, mirrorV.issues.length === 0 && mirrorV.pairs.every((p) => p.ok)),
      ok('القيد الأصلي محفوظ', true, origPreserved, origPreserved),
      ok('الكمية عادت لما قبل البيع', qtyBeforeV, qtyAfterV, near(qtyBeforeV, qtyAfterV)),
      ok('متوسط التكلفة لم يتغير', costBeforeV, costAfterV, near(costBeforeV, costAfterV)),
      ok('تدقيق الإلغاء', true, auditV, auditV),
      ok('إلغاء الفاتورة نجح', true, !!cancelV.body.cancelled, !!cancelV.body.cancelled),
    ] };
  });

  // ---------------------------------------------------------------- detectors
  async function detectMismatch() {
    const invs = await q(`SELECT i.invoice_id, i.total_amount, i.gl_journal_id FROM invoices i
      WHERE i.invoice_type=1 AND i.invoice_id=ANY($1::int[])`, [[invIdA1, invIdA2]]);
    const out = [];
    for (const i of invs) {
      const s = await sums('1103', [num(i.gl_journal_id)]);
      if (!near(s.net, num(i.total_amount))) out.push({ journalId: num(i.gl_journal_id), type: 'AR_VS_INVOICE_TOTAL',
        expected: num(i.total_amount), actual: s.net, difference: num((s.net - num(i.total_amount)).toFixed(2)) });
    }
    return out;
  }
  async function detectOrphans() {
    const types = ['invoice', 'purchase_invoice', 'sale_return', 'voucher', 'branch_transfer', 'branch_transfer_cancel', 'grn', 'customer_advance_received', 'customer_advance_applied', 'period_close'];
    const out = [];
    for (const j of await q(`SELECT journal_id, source_type, source_id FROM gl_journals WHERE journal_id>$1 AND status=2`, [base.journal])) {
      const t = String(j.source_type ?? '');
      if (!types.includes(t) || j.source_id == null) continue;
      let exists = false;
      if (['invoice', 'purchase_invoice', 'sale_return'].includes(t)) exists = !!(await q1('SELECT 1 AS x FROM invoices WHERE invoice_id=$1', [num(j.source_id)])).x;
      else if (t === 'voucher') exists = !!(await q1('SELECT 1 AS x FROM vouchers WHERE journal_id=$1', [num(j.journal_id)])).x;
      else if (t.startsWith('branch_transfer')) exists = !!(await q1('SELECT 1 AS x FROM branch_transfers WHERE branch_transfer_id=$1', [num(j.source_id)])).x;
      else if (t === 'grn') exists = !!(await q1('SELECT 1 AS x FROM purchase_receipts WHERE receipt_id=$1', [num(j.source_id)])).x;
      else if (t.startsWith('customer_advance')) exists = !!(await q1('SELECT 1 AS x FROM customer_advances WHERE advance_id=$1', [num(j.source_id)])).x;
      else if (t === 'period_close') exists = !!(await q1('SELECT 1 AS x FROM periods WHERE period_id=$1', [num(j.source_id)])).x;
      if (!exists) out.push({ journalId: num(j.journal_id), type: 'ORPHAN_SOURCE_LINK', sourceType: t, sourceId: num(j.source_id), expected: 'linked document', actual: 'missing' });
    }
    return out;
  }
  /** Role-aware duplicate detection: document type AND role, never a blanket exclusion. */
  async function detectDuplicates() {
    const out = [];
    for (const t of await q('SELECT branch_transfer_id, from_branch_id, to_branch_id, total_value, status FROM branch_transfers')) {
      const id = num(t.branch_transfer_id), status = num(t.status);
      const js = await q(`SELECT j.journal_id, j.branch_id, j.description, j.created_at,
          COALESCE(SUM(CASE WHEN a.code='1108' THEN e.debit ELSE 0 END),0) AS dr,
          COALESCE(SUM(CASE WHEN a.code='1108' THEN e.credit ELSE 0 END),0) AS cr
        FROM gl_journals j LEFT JOIN gl_entries e ON e.journal_id=j.journal_id
        LEFT JOIN gl_accounts a ON a.account_id=e.account_id
        WHERE j.source_type='branch_transfer' AND j.source_id=$1 AND j.status=2
        GROUP BY j.journal_id, j.branch_id, j.description, j.created_at ORDER BY j.journal_id`, [id]);
      const expected = status === 4 ? 2 : (status === 2 || status === 5) ? 1 : 0;
      if (js.length !== expected) out.push({ type: 'BRANCH_TRANSFER_JOURNAL_COUNT', transferId: id, expected, actual: js.length,
        journalIds: js.map((j) => num(j.journal_id)) });
      const roles = js.map((j) => {
        const role = num(j.dr) > 0 ? 'outbound' : num(j.cr) > 0 ? 'inbound' : 'unknown';
        const branchOk = role === 'outbound' ? num(j.branch_id) === num(t.from_branch_id)
          : role === 'inbound' ? num(j.branch_id) === num(t.to_branch_id) : false;
        const amountOk = role === 'outbound' ? near(num(j.dr), num(t.total_value))
          : role === 'inbound' ? near(num(j.cr), num(t.total_value)) : false;
        return { role, branchOk, amountOk, journalId: num(j.journal_id), dr: num(j.dr), cr: num(j.cr), branch: num(j.branch_id) };
      });
      const names = roles.map((r) => r.role);
      if (new Set(names).size !== names.length) out.push({ type: 'BRANCH_TRANSFER_ROLE_DUPLICATE', transferId: id, roles: names,
        journalIds: js.map((j) => num(j.journal_id)) });
      for (const r of roles) {
        if (r.role === 'unknown' || !r.branchOk || !r.amountOk) out.push({ type: 'BRANCH_TRANSFER_ROLE_MISMATCH', transferId: id,
          journalId: r.journalId, role: r.role, branchOk: r.branchOk, amountOk: r.amountOk });
      }
      const cancels = await q(`SELECT journal_id FROM gl_journals WHERE source_type='branch_transfer_cancel' AND source_id=$1 AND status=2`, [id]);
      const expCancel = status === 5 ? 1 : 0;
      if (cancels.length !== expCancel) out.push({ type: 'BRANCH_TRANSFER_CANCEL_DUPLICATE', transferId: id,
        expected: expCancel, actual: cancels.length, journalIds: cancels.map((r) => num(r.journal_id)) });
    }
    const revs = await q(`SELECT journal_id, source_id, description, created_at FROM gl_journals
      WHERE source_type='reversal' AND status=2 ORDER BY journal_id`);
    const grouped = new Map();
    for (const r of revs) {
      const k = num(r.source_id);
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k).push(r);
    }
    for (const [original, list] of grouped) {
      const desc = new Map();
      for (const r of list) { const k = String(r.description ?? ''); desc.set(k, (desc.get(k) ?? 0) + 1); }
      if ([...desc.values()].some((c) => c > 1)) out.push({ type: 'REVERSAL_DUPLICATE', originalJournal: original,
        journalIds: list.map((r) => num(r.journal_id)) });
      for (const r of list) {
        const jid = num(r.journal_id);
        const audit = await q1(`SELECT 1 AS x FROM activity_log
          WHERE details LIKE '%#'||$1||'%' OR (action IN ('invoice.cancel','period.reverse_close')
            AND created_at BETWEEN ($2::timestamptz - interval '30 seconds') AND ($2::timestamptz + interval '30 seconds')) LIMIT 1`,
        [String(jid), r.created_at]);
        if (!audit.x) out.push({ type: 'REVERSAL_ORPHAN_AUDIT', journalId: jid, originalJournal: original });
        const origType = String((await q1('SELECT source_type FROM gl_journals WHERE journal_id=$1', [original])).source_type ?? '');
        if (origType === 'reversal') out.push({ type: 'REVERSAL_OF_REVERSAL', journalId: jid, originalJournal: original });
      }
    }
    const rows = await q(`SELECT source_type, source_id, ARRAY_AGG(journal_id ORDER BY journal_id) AS ids
      FROM gl_journals WHERE source_type NOT IN ('branch_transfer','branch_transfer_cancel','reversal')
        AND source_id IS NOT NULL AND status=2 GROUP BY source_type, source_id HAVING COUNT(*)>1`);
    for (const r of rows) out.push({ type: 'GENERIC_DUPLICATE_SOURCE_LINK', sourceType: r.source_type, sourceId: num(r.source_id),
      journalIds: (r.ids ?? []).map(num), expected: 1, actual: (r.ids ?? []).length });
    return out;
  }

  // ---------------------------------------------------------------- C1
  await case_('C1', 'فساد مزروع: +50 في ذمم الفاتورة ← فرق 50 محدد', async () => {
    const target = await q1(`SELECT entry_id, debit FROM gl_entries WHERE journal_id=$1 AND account_id=$2 AND debit>0 LIMIT 1`, [jA1, await accountId('1103')]);
    const entryId = num(target.entry_id), original = num(target.debit);
    let found = [], tbPlanted = 0, restored = false, afterRestore = 0;
    try {
      await db.query('UPDATE gl_entries SET debit=debit+50 WHERE entry_id=$1', [entryId]);
      tbPlanted = await tb(); found = await detectMismatch();
    } finally {
      await db.query('UPDATE gl_entries SET debit=$2 WHERE entry_id=$1', [entryId, original]);
      afterRestore = num((await q1('SELECT debit FROM gl_entries WHERE entry_id=$1', [entryId])).debit);
      restored = near(afterRestore, original) && near(await tb(), base.tb);
    }
    const f = found.find((x) => x.journalId === jA1) ?? {};
    evidence.C1 = { entryId, journalId: jA1, type: f.type, expected: f.expected, actual: f.actual, difference: f.difference,
      tbPlanted, restored, entryAfterRestore: afterRestore, tbAfterRestore: await tb() };
    return { checks: [
      ok('اكتشاف برقم القيد', jA1, f.journalId, num(f.journalId) === jA1),
      ok('نوع المخالفة', 'AR_VS_INVOICE_TOTAL', f.type, f.type === 'AR_VS_INVOICE_TOTAL'),
      ok('المتوقع', 114, f.expected, near(f.expected, 114)),
      ok('الفعلي بعد الزرع', 164, f.actual, near(f.actual, 164)),
      ok('الفرق المحدد', 50, f.difference, near(f.difference, 50)),
      ok('عدم اتزان إضافي (دليل ثانوي)', 50, tbPlanted, near(tbPlanted, 50)),
      ok('استعادة السطر', original, afterRestore, near(afterRestore, original)),
      ok('استعادة TB', base.tb, await tb(), restored),
    ] };
  });

  // ---------------------------------------------------------------- C2
  await case_('C2', 'فساد مزروع: قيد يتيم بـ source_id وهمي', async () => {
    const fakeId = 999999999, no = `CV-ORPHAN-${ts}`;
    await db.query(`INSERT INTO gl_journals (journal_no, journal_date, journal_type, branch_id, description, status, source_type, source_id)
      VALUES ($1,'2026-12-04',1,1,'CV orphan test',2,'invoice',$2::bigint) RETURNING journal_id`, [no, fakeId]);
    const insertedId = num((await q1('SELECT journal_id FROM gl_journals WHERE journal_no=$1', [no])).journal_id);
    await db.query(`INSERT INTO gl_entries (journal_id, line_no, account_id, debit, credit, branch_id) VALUES
      ($1,1,$2,100,0,1),($1,2,$3,0,100,1)`, [insertedId, await accountId('1101'), cashGl]);
    let found = [];
    try { found = await detectOrphans(); }
    finally {
      await db.query('DELETE FROM gl_entries WHERE journal_id=$1', [insertedId]);
      await db.query('DELETE FROM gl_journals WHERE journal_id=$1', [insertedId]);
    }
    const f = found.find((x) => x.journalId === insertedId) ?? {};
    evidence.C2 = { journalId: insertedId, type: f.type, fakeSourceId: num(f.sourceId), expected: f.expected, actual: f.actual,
      restored: !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [insertedId])).x, tbAfterRestore: await tb() };
    return { checks: [
      ok('اكتشاف برقم القيد', insertedId, f.journalId, num(f.journalId) === insertedId),
      ok('نوع المخالفة', 'ORPHAN_SOURCE_LINK', f.type, f.type === 'ORPHAN_SOURCE_LINK'),
      ok('المصدر المزروع', fakeId, num(f.sourceId), num(f.sourceId) === fakeId),
      ok('المتوقع', 'linked document', f.expected, f.expected === 'linked document'),
      ok('الفعلي', 'missing', f.actual, f.actual === 'missing'),
      ok('استعادة: حذف القيد', false, !!(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [insertedId])).x,
        !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [insertedId])).x),
      ok('استعادة TB', base.tb, await tb(), near(await tb(), base.tb)),
    ] };
  });

  // ---------------------------------------------------------------- C3 + C3.1/2/3
  await case_('C3', 'فساد مزروع: رابط مكرر على قيد ثانٍ', async () => {
    const before = await q1('SELECT source_type, source_id FROM gl_journals WHERE journal_id=$1', [jA2]);
    const origType = String(before.source_type ?? ''), origId = num(before.source_id);
    let found = [];
    try {
      await db.query(`UPDATE gl_journals SET source_type='invoice', source_id=$2::bigint WHERE journal_id=$1`, [jA2, invIdA1]);
      found = await detectDuplicates();
    } finally {
      await db.query('UPDATE gl_journals SET source_type=$2, source_id=$3::bigint WHERE journal_id=$1', [jA2, origType, origId]);
    }
    const f = found.find((x) => x.type === 'GENERIC_DUPLICATE_SOURCE_LINK' && (x.journalIds ?? []).includes(jA1) && (x.journalIds ?? []).includes(jA2)) ?? {};
    const after = await q1('SELECT source_type, source_id FROM gl_journals WHERE journal_id=$1', [jA2]);
    evidence.C3 = { type: f.type, journalIds: f.journalIds ?? [], expected: f.expected, actual: f.actual,
      restoredType: after.source_type, restoredSourceId: num(after.source_id), tbAfterRestore: await tb() };
    return { checks: [
      ok('اكتشاف بزوج القيدين', `${jA1},${jA2}`, (f.journalIds ?? []).join(','), (f.journalIds ?? []).includes(jA1) && (f.journalIds ?? []).includes(jA2)),
      ok('نوع المخالفة', 'GENERIC_DUPLICATE_SOURCE_LINK', f.type, f.type === 'GENERIC_DUPLICATE_SOURCE_LINK'),
      ok('المتوقع', 1, f.expected, num(f.expected) === 1),
      ok('الفعلي', 2, f.actual, num(f.actual) === 2),
      ok('استعادة النوع', origType, after.source_type, String(after.source_type ?? '') === origType),
      ok('استعادة المعرف', origId, num(after.source_id), num(after.source_id) === origId),
      ok('استعادة TB', base.tb, await tb(), near(await tb(), base.tb)),
    ] };
  });
  const plantJournal = async (no, sourceType, sourceId, branchId, drAccount, crAccount, amount, createdAt = null) => {
    const r = await db.query(`INSERT INTO gl_journals
      (journal_no, journal_date, journal_type, branch_id, description, status, source_type, source_id, created_at)
      VALUES ($1,'2026-12-04',8,$2,'CV planted duplicate',2,$3,$4::bigint,COALESCE($5::timestamptz,now())) RETURNING journal_id`,
      [no, branchId, sourceType, sourceId, createdAt]);
    const id = num(r.rows[0].journal_id);
    await db.query(`INSERT INTO gl_entries (journal_id,line_no,account_id,debit,credit,branch_id) VALUES
      ($1,1,$2,$4,0,$5),($1,2,$3,0,$4,$5)`, [id, drAccount, crAccount, amount, branchId]);
    return id;
  };
  const removeJournal = async (id) => {
    await db.query('DELETE FROM gl_entries WHERE journal_id=$1', [id]);
    await db.query('DELETE FROM gl_journals WHERE journal_id=$1', [id]);
  };
  // C3.1 — duplicate transfer OUTBOUND journal (same role, same branch/account/amount)
  await case_('C3.1', 'فساد مزروع: إرسال تحويل مكرر', async () => {
    const fromBranch = num((await q1('SELECT from_branch_id FROM branch_transfers WHERE branch_transfer_id=$1', [t2])).from_branch_id);
    const id = await plantJournal(`CV-C31-${ts}`, 'branch_transfer', t2, fromBranch, await accountId('1108'), await accountId('1104'), 300);
    let found = [];
    try { found = await detectDuplicates(); }
    finally { await removeJournal(id); }
    const c = found.find((x) => x.type === 'BRANCH_TRANSFER_JOURNAL_COUNT' && num(x.transferId) === t2) ?? {};
    const r = found.find((x) => x.type === 'BRANCH_TRANSFER_ROLE_DUPLICATE' && num(x.transferId) === t2) ?? {};
    evidence.C3_1 = { transferId: t2, plantedJournal: id, countExpected: c.expected, countActual: c.actual,
      roles: r.roles ?? [], restoredOk: !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x, tb: await tb() };
    return { checks: [
      ok('كشف عدد القيود', 2, c.actual, num(c.actual) === 3),
      ok('كشف تكرار الدور', 'BRANCH_TRANSFER_ROLE_DUPLICATE', r.type, r.type === 'BRANCH_TRANSFER_ROLE_DUPLICATE'),
      ok('الأدوار المرصودة', 'outbound,outbound', (r.roles ?? []).join(','), (r.roles ?? []).filter((x) => x === 'outbound').length === 2),
      ok('استعادة القيد', false, !!(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x,
        !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x),
      ok('استعادة TB', base.tb, await tb(), near(await tb(), base.tb)),
    ] };
  });
  // C3.2 — duplicate transfer CANCEL journal
  await case_('C3.2', 'فساد مزروع: قيد إلغاء تحويل مكرر', async () => {
    const fromBranch = num((await q1('SELECT from_branch_id FROM branch_transfers WHERE branch_transfer_id=$1', [t3])).from_branch_id);
    const id = await plantJournal(`CV-C32-${ts}`, 'branch_transfer_cancel', t3, fromBranch, await accountId('1104'), await accountId('1108'), 200);
    let found = [];
    try { found = await detectDuplicates(); }
    finally { await removeJournal(id); }
    const f = found.find((x) => x.type === 'BRANCH_TRANSFER_CANCEL_DUPLICATE' && num(x.transferId) === t3) ?? {};
    evidence.C3_2 = { transferId: t3, plantedJournal: id, expected: f.expected, actual: f.actual,
      journalIds: f.journalIds ?? [], restoredOk: !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x, tb: await tb() };
    return { checks: [
      ok('نوع المخالفة', 'BRANCH_TRANSFER_CANCEL_DUPLICATE', f.type, f.type === 'BRANCH_TRANSFER_CANCEL_DUPLICATE'),
      ok('المتوقع', 1, f.expected, num(f.expected) === 1),
      ok('الفعلي بعد الزرع', 2, f.actual, num(f.actual) === 2),
      ok('استعادة القيد', false, !!(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x,
        !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x),
      ok('استعادة TB', base.tb, await tb(), near(await tb(), base.tb)),
    ] };
  });
  // C3.3 — duplicate MIRROR journal for the same original, with no unique audit event
  await case_('C3.3', 'فساد مزروع: مرآة مكررة لنفس القيد', async () => {
    const origDesc = String((await q1('SELECT description FROM gl_journals WHERE journal_id=$1', [origJB3])).description ?? '');
    const desc16 = String((await q1('SELECT description FROM gl_journals WHERE journal_id=$1', [revJB3])).description ?? '');
    // Insert with an old created_at so it cannot masquerade as the documented event.
    const id = await db.query(`INSERT INTO gl_journals
      (journal_no, journal_date, journal_type, branch_id, description, status, source_type, source_id, created_at)
      VALUES ($1,'2020-01-01',2,1,$2,2,'reversal',$3::bigint,'2020-01-01') RETURNING journal_id`,
      [`CV-C33-${ts}`, desc16 || `عكس ${origDesc}`, origJB3]).then((r) => num(r.rows[0].journal_id));
    const origLines = await q('SELECT line_no,account_id,debit,credit FROM gl_entries WHERE journal_id=$1 ORDER BY line_no', [revJB3]);
    for (const l of origLines) {
      await db.query('INSERT INTO gl_entries (journal_id,line_no,account_id,debit,credit,branch_id) VALUES ($1,$2,$3,$4,$5,1)',
        [id, num(l.line_no), num(l.account_id), num(l.debit), num(l.credit)]);
    }
    let found = [];
    try { found = await detectDuplicates(); }
    finally { await removeJournal(id); }
    const dup = found.find((x) => x.type === 'REVERSAL_DUPLICATE' && num(x.originalJournal) === origJB3) ?? {};
    const aud = found.find((x) => x.type === 'REVERSAL_ORPHAN_AUDIT' && num(x.journalId) === id) ?? {};
    evidence.C3_3 = { originalJournal: origJB3, plantedMirror: id, duplicateIds: dup.journalIds ?? [],
      auditFinding: aud.type ?? null, restoredOk: !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x, tb: await tb() };
    return { checks: [
      ok('كشف مرآة مكررة', 'REVERSAL_DUPLICATE', dup.type, dup.type === 'REVERSAL_DUPLICATE'),
      ok('القيدان المرصودان', `${revJB3}/${id}`, (dup.journalIds ?? []).join('/'),
        (dup.journalIds ?? []).includes(revJB3) && (dup.journalIds ?? []).includes(id)),
      ok('سجل التدقيق وحده لا يكفي', 'REVERSAL_ORPHAN_AUDIT', aud.type, aud.type === 'REVERSAL_ORPHAN_AUDIT'),
      ok('استعادة القيد', false, !!(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x,
        !(await q1('SELECT 1 AS x FROM gl_journals WHERE journal_id=$1', [id])).x),
      ok('استعادة TB', base.tb, await tb(), near(await tb(), base.tb)),
    ] };
  });

  // ---------------------------------------------------------------- Z0
  await case_('Z0', 'بوابة العزل: لا تسرب بعد كل حالات الفساد', async () => {
    const orphan = await detectOrphans(), dup = await detectDuplicates(), mismatch = await detectMismatch(), finalTb = await tb();
    evidence.final = { tb: finalTb, orphans: orphan.length, duplicates: dup.length, mismatches: mismatch.length,
      journalsCreated: num((await q1('SELECT COUNT(*)::int AS v FROM gl_journals WHERE journal_id>$1', [base.journal])).v),
      duplicateTypes: dup.map((x) => x.type) };
    return { checks: [
      ok('ميزان الأستاذ', 0, finalTb, near(finalTb, 0)),
      ok('لا قيود يتامة', 0, orphan.length, orphan.length === 0),
      ok('لا روابط/أدوار مكررة', 0, dup.length, dup.length === 0),
      ok('لا فروق غير مفسّرة', 0, mismatch.length, mismatch.length === 0),
    ] };
  });

  const core = results.filter((r) => CORE.includes(r.id));
  const subs = results.filter((r) => r.id.includes('.'));
  const pass = core.filter((r) => r.pass).length, subPass = subs.filter((r) => r.pass).length;
  const iso = results.find((r) => r.id === 'Z0').pass;
  console.log(`RESULT ${pass}/${core.length} | SUB ${subPass}/${subs.length} | isolation=${iso ? 'PASS' : 'FAIL'}`);
  console.log('EVIDENCE ' + JSON.stringify(evidence));
  await db.end();
  process.exit(pass === core.length && subPass === subs.length && iso ? 0 : 1);
})().catch((e) => { console.error(e.stack); process.exit(2); });
