/*
 * Phase 1 (Accounting Integrity) — regression tests for the Deep Accounting
 * Audit gaps, one section per DAA id. Run everything, or one section:
 *
 *   API_BASE=… node tools/daa-phase1-test.js            # all implemented sections
 *   API_BASE=… node tools/daa-phase1-test.js DAA-35     # one section
 *
 * Every section asserts BOTH the negative (the damage is blocked) and the
 * positive (the legitimate path still works), plus GL/sub-ledger consistency
 * where applicable.
 */
const path = require('path');
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const only = process.argv.slice(2).filter((a) => a.startsWith('DAA-'));
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'admin123';
const CODE = process.env.COMPANY_CODE ?? '';

let passed = 0; let failed = 0;
function check(name, ok, extra = '') {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

async function call(method, path, body, token, branchId) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, data };
}

const sections = {
  // ------------------------------------------------------------------ //
  // DAA-01 — cancelling a voucher that applied a settlement discount.
  // The discount journal must be reversed and the invoice must not stay
  // overpaid by the discount amount.
  // ------------------------------------------------------------------ //
  'DAA-01': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-01: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);

    const partyRes = await call('POST', '/parties', {
      name: `عميل خصم السداد ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    // POST /parties does not store settlementDiscountTerms (only PUT does).
    const termsRes = partyRes.ok
      ? await call('PUT', `/parties/${partyRes.data.partyId}`, {
        name: `عميل خصم السداد ${stamp}`, partyType: 1, creditLimit: 100000,
        settlementDiscountTerms: { basis: 'invoice_total', percent: 10, days: 30 },
      }, token, branchId)
      : { ok: false };
    const party = partyRes.data;
    check('DAA-01: عميل بشروط خصم سداد', partyRes.ok && termsRes.ok && !!party?.partyId,
      `${party?.partyId} / terms ${termsRes.status}`);

    const itemRes = await call('POST', '/items', {
      code: `DAA01-${stamp}`, name: `صنف خصم السداد ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    check('DAA-01: صنف الفاتورة', itemRes.ok && !!itemId, String(itemId));

    // Stock the item through a PO → GRN (the path that actually adds stock).
    const supplier = await call('POST', '/parties', {
      name: `مورد DAA-01 ${stamp}`, partyType: 2,
    }, token, branchId);
    const order = await call('POST', '/orders', {
      orderType: 2, partyId: supplier.data.partyId, warehouseId: 1,
      expectedDate: new Date().toISOString().slice(0, 10),
      lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
    }, token, branchId);
    await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
    const orderDetail = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
    const grn = await call('POST', '/purchases/receipts', {
      orderId: order.data.orderId, warehouseId: 1,
      receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
      receiptDate: new Date().toISOString().slice(0, 10),
      lines: (orderDetail.data.lines ?? []).map((l) => ({
        orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5,
      })),
      clientRequestId: `daa01-grn-${stamp}`,
    }, token, branchId);
    check('DAA-01: توريد الصنف', grn.ok, String(grn.status));

    const invoice = await call('POST', '/sales/invoices', {
      invoiceType: 1, branchId, warehouseId: 1, partyId: party.partyId,
      paymentType: 2, paidAmount: 0,
      invoiceDate: new Date().toISOString().slice(0, 10),
      lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-01: فاتورة آجلة', invoice.ok,
      `${invoice.status} — ${String(invoice.data?.message ?? '')}`);
    if (!invoice.ok) return;
    const before = await call('GET', `/sales/invoices/${invoice.data.invoiceId}`, null, token, branchId);
    const total = Number(before.data?.header?.totalAmount ?? 0);
    check('DAA-01: إجمالي الفاتورة 1140', Math.abs(total - 1140) < 0.01, String(total));

    const voucher = await call('POST', '/accounting/vouchers', {
      voucherType: 1, partyId: party.partyId, cashAccountId: 1,
      amount: total, paymentMethod: 1,
      voucherDate: new Date().toISOString().slice(0, 10),
      allocations: [{ invoiceId: invoice.data.invoiceId, amount: total }],
      clientRequestId: `daa01-${stamp}`,
    }, token, branchId);
    check('DAA-01: سند قبض بخصم سداد', voucher.ok, String(voucher.status));

    const applied = await call('GET', `/sales/invoices/${invoice.data.invoiceId}`, null, token, branchId);
    const paidAfterVoucher = Number(applied.data?.header?.paidAmount ?? 0);
    const discount = Math.round(total * 0.10 * 100) / 100;
    check('DAA-01: [العيب] الفاتورة مسددة زيادة بمقدار الخصم',
      Math.abs(paidAfterVoucher - (total + discount)) < 0.01,
      `paid=${paidAfterVoucher} متوقع بلا عيب=${total}`);

    const journals = await call('GET', '/accounting/journals?limit=300', null, token, branchId);
    const discountJournal = (journals.data ?? []).find(
      (j) => j.sourceType === 'settlement_discount'
        && Number(j.sourceId) === Number(invoice.data.invoiceId) && Number(j.status) === 2,
    );
    check('DAA-01: [العيب] قيد الخصم مرحّل بلا مقابل', !!discountJournal,
      String(discountJournal?.journalId));

    const cancelled = await call('POST', `/accounting/vouchers/${voucher.data.voucherId}/cancel`, {}, token, branchId);
    check('DAA-01: إلغاء السند', cancelled.ok, String(cancelled.status));

    const after = await call('GET', `/sales/invoices/${invoice.data.invoiceId}`, null, token, branchId);
    const paidAfterCancel = Number(after.data?.header?.paidAmount ?? 0);
    check('DAA-01: الفاتورة تعود غير مدفوعة بعد الإلغاء',
      Math.abs(paidAfterCancel) < 0.01, `paid=${paidAfterCancel}`);
    const afterJournals = await call('GET', '/accounting/journals?limit=300', null, token, branchId);
    // A reversed journal keeps status=2 by design (audit history); what
    // matters is that every posted discount journal HAS a mirror reversal.
    const orphan = (afterJournals.data ?? []).find(
      (j) => j.sourceType === 'settlement_discount'
        && Number(j.sourceId) === Number(invoice.data.invoiceId) && Number(j.status) === 2
        && !(afterJournals.data ?? []).some(
          (r) => r.sourceType === 'reversal' && Number(r.sourceId) === Number(j.journalId),
        ),
    );
    check('DAA-01: لا قيد خصم يتيم بعد الإلغاء', !orphan, String(orphan?.journalId));
    const mirror = (afterJournals.data ?? []).find(
      (j) => j.sourceType === 'reversal' && Number(j.sourceId) === Number(discountJournal?.journalId),
    );
    check('DAA-01: قيد الخصم له عكس مسجّل', !!mirror, String(mirror?.journalId));

    // Duplicate cancel must be refused without a second reversal.
    const repeat = await call('POST', `/accounting/vouchers/${voucher.data.voucherId}/cancel`, {}, token, branchId);
    check('DAA-01: إلغاء السند للمرة الثانية مرفوض', repeat.status === 400, String(repeat.status));
    const repeatJournals = await call('GET', '/accounting/journals?limit=300', null, token, branchId);
    const mirrors = (repeatJournals.data ?? []).filter(
      (r) => r.sourceType === 'reversal' && Number(r.sourceId) === Number(discountJournal?.journalId),
    );
    check('DAA-01: لا عكس مكرر للخصم', mirrors.length === 1, `${mirrors.length} عكس`);

    // Final GL ↔ sub-ledger reconciliation for this customer.
    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    try {
      const ledger = await client.query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 1 THEN amount ELSE -amount END), 0)::numeric AS balance
           FROM ledger_entries WHERE party_id = $1::int`, [party.partyId],
      );
      const gl = await client.query(
        `SELECT COALESCE(SUM(e.debit - e.credit), 0)::numeric AS balance
           FROM gl_entries e
           JOIN gl_accounts a ON a.account_id = e.account_id
           JOIN gl_journals j ON j.journal_id = e.journal_id AND j.status = 2
          WHERE a.code = '1103' AND e.party_id = $1::int`, [party.partyId],
      );
      const cash = await client.query(
        `SELECT count(*)::int AS n FROM cash_transactions
          WHERE cash_account_id = 1 AND description LIKE '%عكس سند%'`, [],
      );
      check('DAA-01: دفتر العميل = GL AR بعد الإلغاء',
        Number(ledger.rows[0].balance) === Number(gl.rows[0].balance),
        `ledger=${ledger.rows[0].balance} gl=${gl.rows[0].balance}`);
      check('DAA-01: حركة صندوق عكسية واحدة', cash.rows[0].n >= 1, `${cash.rows[0].n}`);
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-02 — customer advances must reach the sub-ledger AND the drawer.
  // Today receive()/apply() only post GL: the customer statement,
  // v_customer_exposure and the cash drawer never see the money.
  // ------------------------------------------------------------------ //
  'DAA-02': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-02: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);

    const partyRes = await call('POST', '/parties', {
      name: `عميل دفعة مقدمة ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    const partyId = partyRes.data?.partyId;
    check('DAA-02: عميل الفحص', partyRes.ok && !!partyId, String(partyId));

    const itemRes = await call('POST', '/items', {
      code: `DAA02-${stamp}`, name: `صنف دفعة مقدمة ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    check('DAA-02: صنف الفحص', itemRes.ok && !!itemId, String(itemId));

    const supplier = await call('POST', '/parties', {
      name: `مورد DAA-02 ${stamp}`, partyType: 2,
    }, token, branchId);
    const order = await call('POST', '/orders', {
      orderType: 2, partyId: supplier.data.partyId, warehouseId: 1,
      expectedDate: new Date().toISOString().slice(0, 10),
      lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
    }, token, branchId);
    await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
    const orderDetail = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
    const grn = await call('POST', '/purchases/receipts', {
      orderId: order.data.orderId, warehouseId: 1,
      receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
      receiptDate: new Date().toISOString().slice(0, 10),
      lines: (orderDetail.data.lines ?? []).map((l) => ({
        orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5,
      })),
      clientRequestId: `daa02-grn-${stamp}`,
    }, token, branchId);
    check('DAA-02: توريد الصنف', grn.ok, String(grn.status));

    const invoice = await call('POST', '/sales/invoices', {
      invoiceType: 1, branchId, warehouseId: 1, partyId,
      paymentType: 2, paidAmount: 0,
      invoiceDate: new Date().toISOString().slice(0, 10),
      lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-02: فاتورة آجلة 1140', invoice.ok,
      `${invoice.status} — ${String(invoice.data?.message ?? '')}`);
    if (!invoice.ok) return;
    const invoiceId = invoice.data.invoiceId;

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    const q = (sql, params = []) => client.query(sql, params);
    try {
      const exposure = async () => (await q(
        'SELECT ledger_balance::numeric AS b FROM v_customer_exposure WHERE party_id=$1::int', [partyId],
      )).rows[0]?.b;
      const beforeExp = Number(await exposure());
      check('DAA-02: ذمم العميل قبل الدفعة = 1140', Math.abs(beforeExp - 1140) < 0.01, String(beforeExp));

      const receiveKey = `daa02-adv-${stamp}`;
      const recv = await call('POST', '/sales/customer-advances', {
        partyId, cashAccountId: 1, amount: 570,
        advanceDate: new Date().toISOString().slice(0, 10),
        notes: 'دفعة مقدمة DAA-02', clientRequestId: receiveKey,
      }, token, branchId);
      check('DAA-02: استلام دفعة مقدمة', recv.ok,
        `${recv.status} — ${String(recv.data?.message ?? '')}`);
      if (!recv.ok) return;
      const advanceId = recv.data.advanceId;
      const advanceNo = recv.data.advanceNo;

      // THE BUG: no ledger row and no cash row after receipt.
      const ledgerAfterRecv = await q(
        `SELECT direction, entry_type, amount, reference_no, notes
           FROM ledger_entries WHERE party_id=$1::int AND reference_no=$2::text`, [partyId, advanceNo],
      );
      const cashAfterRecv = await q(
        `SELECT direction, amount, cash_account_id FROM cash_transactions
          WHERE party_id=$1::int AND description LIKE $2::text`, [partyId, `%${advanceNo}%`],
      );
      check('DAA-02: [العيب] الدفعة تظهر في كشف العميل', ledgerAfterRecv.rows.length === 1,
        `صفوف=${ledgerAfterRecv.rows.length}`);
      check('DAA-02: [العيب] الدفعة تظهر في حركة الصندوق', cashAfterRecv.rows.length === 1,
        `صفوف=${cashAfterRecv.rows.length}`);
      if (ledgerAfterRecv.rows.length) {
        const l = ledgerAfterRecv.rows[0];
        check('DAA-02: [العيب] قيد العميل دائن بالمبلغ الإجمالي',
          Number(l.direction) === 2 && Math.abs(Number(l.amount) - 570) < 0.01,
          `dir=${l.direction} amount=${l.amount}`);
      }
      if (cashAfterRecv.rows.length) {
        const c = cashAfterRecv.rows[0];
        check('DAA-02: [العيب] حركة الصندوق واردة 570',
          Number(c.direction) === 1 && Math.abs(Number(c.amount) - 570) < 0.01,
          `dir=${c.direction} amount=${c.amount}`);
      }
      const afterRecvExp = Number(await exposure());
      check('DAA-02: [العيب] انخفض تعرّض العميل بمقدار الدفعة',
        Math.abs(afterRecvExp - (beforeExp - 570)) < 0.01,
        `before=${beforeExp} after=${afterRecvExp}`);
      const cashGl = await q(
        `SELECT e.debit::numeric AS debit FROM gl_entries e
          WHERE e.journal_id=$1::bigint AND e.account_id=(SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=1)`,
        [recv.data.journalId],
      );
      check('DAA-02: حركة الصندوق = مدين النقدية في القيد',
        Number(cashGl.rows[0]?.debit ?? 0) === Number(cashAfterRecv.rows[0]?.amount ?? -1),
        `gl=${cashGl.rows[0]?.debit} cash=${cashAfterRecv.rows[0]?.amount}`);

      // Apply half. The sub-ledger must NOT be credited twice.
      const applied = await call('POST', `/sales/customer-advances/${advanceId}/apply`, {
        invoiceId, amount: 285, clientRequestId: `daa02-apply-${stamp}`,
      }, token, branchId);
      check('DAA-02: تخصيص جزئي 285 على الفاتورة', applied.ok,
        `${applied.status} — ${String(applied.data?.message ?? '')}`);
      if (applied.ok) {
        const inv = await call('GET', `/sales/invoices/${invoiceId}`, null, token, branchId);
        check('DAA-02: الفاتورة تُسدَّد بمقدار التخصيص',
          Math.abs(Number(inv.data?.header?.paidAmount ?? 0) - 285) < 0.01,
          String(inv.data?.header?.paidAmount));
        const ledgerAfterApply = await q(
          'SELECT count(*)::int AS n FROM ledger_entries WHERE party_id=$1::int AND reference_no=$2::text',
          [partyId, advanceNo],
        );
        check('DAA-02: لا خصم مكرر في دفتر العميل بعد التخصيص',
          Number(ledgerAfterApply.rows[0].n) === 1, `${ledgerAfterApply.rows[0].n}`);
        const annotated = await q(
          `SELECT notes FROM ledger_entries
            WHERE party_id=$1::int AND reference_no=$2::text AND direction=2 AND entry_type=2`,
          [partyId, advanceNo],
        );
        check('DAA-02: كشف العميل يُظهر الفاتورة المستهلكة للدفعة',
          String(annotated.rows[0]?.notes ?? '').includes('285') && annotated.rows.length === 1,
          String(annotated.rows[0]?.notes));
        const afterApplyExp = Number(await exposure());
        check('DAA-02: التعرّض لا ينخفض مرتين',
          Math.abs(afterApplyExp - 570) < 0.01, String(afterApplyExp));
        const glAr = await q(
          `SELECT COALESCE(SUM(e.debit - e.credit), 0)::numeric AS b
             FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='1103' AND e.party_id=$1::int`, [partyId],
        );
        check('DAA-02: GL AR = 1140 - 285 = 855',
          Math.abs(Number(glAr.rows[0].b) - 855) < 0.01, String(glAr.rows[0].b));
      }

      // Duplicate receipt key must not produce a second ledger/cash row.
      const dup = await call('POST', '/sales/customer-advances', {
        partyId, cashAccountId: 1, amount: 570,
        advanceDate: new Date().toISOString().slice(0, 10),
        notes: 'دفعة مقدمة DAA-02', clientRequestId: receiveKey,
      }, token, branchId);
      check('DAA-02: استلام مكرر بنفس المفتاح → duplicate', dup.data?.duplicate === true,
        String(dup.data?.duplicate));
      const dupCounts = await q(
        `SELECT (SELECT count(*)::int FROM customer_advances WHERE client_request_id=$1::text) AS advances,
                (SELECT count(*)::int FROM cash_transactions WHERE party_id=$2::int AND description LIKE '%دفعة مقدمة%') AS cash`,
        [receiveKey, partyId],
      );
      check('DAA-02: لا دفعة ولا حركة صندوق مكررة',
        Number(dupCounts.rows[0].advances) === 1 && Number(dupCounts.rows[0].cash) === 1,
        JSON.stringify(dupCounts.rows[0]));

      // Concurrency: two partial applications larger than the remaining balance.
      const [c1, c2] = await Promise.all([200, 200].map((amount, i) =>
        call('POST', `/sales/customer-advances/${advanceId}/apply`, {
          invoiceId, amount, clientRequestId: `daa02-race-${stamp}-${i}`,
        }, token, branchId)));
      const okCount = [c1, c2].filter((r) => r.ok).length;
      const badCount = [c1, c2].filter((r) => r.status === 400).length;
      check('DAA-02: سباق التخصيص — نجاح واحد ورفض واحد',
        okCount === 1 && badCount === 1, `ok=${okCount} 400=${badCount}`);
      const state = await q(
        'SELECT applied_amount::numeric AS a, status FROM customer_advances WHERE advance_id=$1::bigint',
        [advanceId],
      );
      check('DAA-02: المطبَّق = 285 + نجاح واحد فقط (485)',
        Math.abs(Number(state.rows[0].a) - 485) < 0.01, String(state.rows[0].a));
      const finalExp = Number(await exposure());
      check('DAA-02: التعرّض بعد السباق ما زال 570', Math.abs(finalExp - 570) < 0.01, String(finalExp));
      const recon = await q(
        `SELECT i.total_amount::numeric AS total, i.paid_amount::numeric AS paid,
                a.remaining_amount::numeric AS remaining
           FROM invoices i, customer_advances a
          WHERE i.invoice_id=$1::bigint AND a.advance_id=$2::bigint`, [invoiceId, advanceId],
      );
      const expectedExposure = Number(recon.rows[0].total) - Number(recon.rows[0].paid)
        - Number(recon.rows[0].remaining);
      check('DAA-02: دفتر العميل = فواتير مفتوحة − دفعات غير مستخدمة',
        Math.abs(finalExp - expectedExposure) < 0.01,
        `${finalExp} vs ${expectedExposure}`);

      // Every journal touched by this scenario must stay balanced.
      const unbalanced = await q(
        `SELECT j.journal_id FROM gl_journals j
          WHERE j.source_type IN ('customer_advance_received','customer_advance_applied')
            AND j.status=2 AND ABS(
              (SELECT COALESCE(SUM(debit),0) FROM gl_entries WHERE journal_id=j.journal_id) -
              (SELECT COALESCE(SUM(credit),0) FROM gl_entries WHERE journal_id=j.journal_id)) > 0.005`,
      );
      check('DAA-02: كل قيود الدفعات متوازنة', Number(unbalanced.rowCount ?? unbalanced.rows.length) === 0,
        `${unbalanced.rows.length} قيد غير متوازن`);
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-03 — a coupon is a VAT-exclusive price reduction: output VAT must
  // be recalculated on the net after the coupon, and the invoice total
  // must fall by the VAT saving as well (otherwise AR ≠ VAT-inclusive price).
  // ------------------------------------------------------------------ //
  'DAA-03': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-03: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);
    const date = new Date().toISOString().slice(0, 10);

    const partyRes = await call('POST', '/parties', {
      name: `عميل كوبون ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    const partyId = partyRes.data?.partyId;
    check('DAA-03: عميل الفحص', partyRes.ok && !!partyId, String(partyId));

    const coupon = await call('POST', '/pricing/coupons', {
      code: `DAA03${stamp}`, name: `كوبون DAA-03 ${stamp}`,
      discountType: 1, discountValue: 10, minInvoiceAmount: 0, isActive: true,
    }, token, branchId);
    check('DAA-03: كوبون 10%', coupon.ok, String(coupon.status));
    if (!coupon.ok) return;

    async function stockedItem(label, price, vat) {
      const created = await call('POST', '/items', {
        code: `D03-${label}-${stamp}`, name: `صنف ${label} ${stamp}`,
        baseUnitId: 1, costPrice: price * 0.6, sellPrice: price, vatPct: vat,
      }, token, branchId);
      const itemId = created.data?.itemId;
      const supplier = await call('POST', '/parties', {
        name: `مورد DAA-03 ${label} ${stamp}`, partyType: 2,
      }, token, branchId);
      const order = await call('POST', '/orders', {
        orderType: 2, partyId: supplier.data.partyId, warehouseId: 1, expectedDate: date,
        lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: price * 0.6, taxPct: vat }],
      }, token, branchId);
      await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
      const detail = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
      const grn = await call('POST', '/purchases/receipts', {
        orderId: order.data.orderId, warehouseId: 1,
        receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
        receiptDate: date,
        lines: (detail.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5 })),
        clientRequestId: `daa03-grn-${label}-${stamp}`,
      }, token, branchId);
      check(`DAA-03: توريد الصنف ${label}`, grn.ok, String(grn.status));
      return itemId;
    }
    const itemId = await stockedItem('ضريبة', 1000, 14);
    const zeroItem = await stockedItem('بلاضريبة', 500, 0);

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    try {
      const vatOf = async (journalId) => Number((await client.query(
        `SELECT COALESCE(SUM(e.credit),0)::numeric AS vat
           FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
          WHERE e.journal_id=$1::bigint AND a.code='2102'`, [journalId],
      )).rows[0]?.vat ?? 0);

      // A) single 14% line: net 1000, coupon 100, VAT 126, total 1026.
      const invKey = `daa03-inv-${stamp}`;
      const inv = await call('POST', '/sales/invoices', {
        invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
        paidAmount: 0, couponCode: coupon.data.code, invoiceDate: date,
        lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
        clientRequestId: invKey,
      }, token, branchId);
      check('DAA-03: إنشاء فاتورة بالكوبون', inv.ok,
        `${inv.status} — ${String(inv.data?.message ?? '')}`);
      if (inv.ok) {
        const detail = await call('GET', `/sales/invoices/${inv.data.invoiceId}`, null, token, branchId);
        const h = detail.data.header ?? {};
        const journalId = Number(h.glJournalId ?? 0);
        check('DAA-03: الفاتورة مرحّلة', journalId > 0, String(journalId));
        check('DAA-03: [العيب] ضريبة المخارج = 14% من 900 = 126',
          Math.abs(Number(h.taxAmount) - 126) < 0.01, String(h.taxAmount));
        check('DAA-03: [العيب] الإجمالي = 1000 + 126 - 100 = 1026',
          Math.abs(Number(h.totalAmount) - 1026) < 0.01, String(h.totalAmount));
        check('DAA-03: [العيب] قيد VAT_OUTPUT = 126',
          Math.abs(await vatOf(journalId) - 126) < 0.01, String(await vatOf(journalId)));
        const bal = await client.query(
          `SELECT (SELECT COALESCE(SUM(debit),0) FROM gl_entries WHERE journal_id=$1::bigint) AS d,
                  (SELECT COALESCE(SUM(credit),0) FROM gl_entries WHERE journal_id=$1::bigint) AS c`,
          [journalId],
        );
        check('DAA-03: القيد متوازن',
          journalId > 0 && Math.abs(Number(bal.rows[0].d) - Number(bal.rows[0].c)) < 0.005,
          `${bal.rows[0].d} / ${bal.rows[0].c}`);
        const arGl = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='1103' AND e.party_id=$1::int`, [partyId],
        );
        check('DAA-03: GL AR = إجمالي الفاتورة 1026',
          Math.abs(Number(arGl.rows[0].b) - 1026) < 0.01, String(arGl.rows[0].b));

        // Duplicate request must not create a second invoice or consume the coupon twice.
        const dup = await call('POST', '/sales/invoices', {
          invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
          paidAmount: 0, couponCode: coupon.data.code, invoiceDate: date,
          lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
          clientRequestId: invKey,
        }, token, branchId);
        check('DAA-03: تكرار الفاتورة يرجع duplicate', dup.data?.duplicate === true,
          String(dup.data?.duplicate));
        const usage = await client.query(
          'SELECT used_count::int AS n FROM coupons WHERE code=$1::text', [coupon.data.code],
        );
        check('DAA-03: الكوبون محسوب مرة واحدة', Number(usage.rows[0]?.n) === 1,
          String(usage.rows[0]?.n));
      }

      // B) mixed rates — only the taxed line contributes to the VAT saving.
      const mixed = await call('POST', '/sales/invoices', {
        invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
        paidAmount: 0, couponCode: coupon.data.code, invoiceDate: date,
        lines: [
          { itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 },
          { itemId: zeroItem, unitId: 1, quantity: 1, unitPrice: 500, discountPct: 0, taxPct: 0 },
        ],
      }, token, branchId);
      check('DAA-03: فاتورة بمعدلات ضريبة مختلطة', mixed.ok,
        `${mixed.status} — ${String(mixed.data?.message ?? '')}`);
      if (mixed.ok) {
        const md = await call('GET', `/sales/invoices/${mixed.data.invoiceId}`, null, token, branchId);
        const mh = md.data.header ?? {};
        check('DAA-03: ضريبة مختلطة = 126 (المعفى لا يولّد ضريبة)',
          Math.abs(Number(mh.taxAmount) - 126) < 0.01, String(mh.taxAmount));
        check('DAA-03: إجمالي مختلط = 1500 + 126 - 150 = 1476',
          Math.abs(Number(mh.totalAmount) - 1476) < 0.01, String(mh.totalAmount));
      }
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-04 — an invoice already settled by a voucher must not be cancelled:
  // the voucher would keep its allocation to a dead invoice and leave an
  // orphan credit in the customer ledger.
  // ------------------------------------------------------------------ //
  'DAA-04': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-04: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);
    const date = new Date().toISOString().slice(0, 10);

    const partyRes = await call('POST', '/parties', {
      name: `عميل إلغاء محسوم ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    const partyId = partyRes.data?.partyId;
    check('DAA-04: عميل الفحص', partyRes.ok && !!partyId, String(partyId));
    const itemRes = await call('POST', '/items', {
      code: `D04-${stamp}`, name: `صنف إلغاء محسوم ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    const supplier = await call('POST', '/parties', {
      name: `مورد DAA-04 ${stamp}`, partyType: 2,
    }, token, branchId);
    const order = await call('POST', '/orders', {
      orderType: 2, partyId: supplier.data.partyId, warehouseId: 1, expectedDate: date,
      lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
    }, token, branchId);
    await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
    const od = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
    const grn = await call('POST', '/purchases/receipts', {
      orderId: order.data.orderId, warehouseId: 1,
      receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
      receiptDate: date,
      lines: (od.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5 })),
      clientRequestId: `daa04-grn-${stamp}`,
    }, token, branchId);
    check('DAA-04: توريد الصنف', grn.ok, String(grn.status));

    const invoice = await call('POST', '/sales/invoices', {
      invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
      paidAmount: 0, invoiceDate: date,
      lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-04: فاتورة آجلة 1140', invoice.ok, String(invoice.status));
    if (!invoice.ok) return;
    const invoiceId = invoice.data.invoiceId;

    const voucher = await call('POST', '/accounting/vouchers', {
      voucherType: 1, partyId, cashAccountId: 1, amount: 1140, paymentMethod: 1,
      voucherDate: date,
      allocations: [{ invoiceId, amount: 1140 }],
      clientRequestId: `daa04-voucher-${stamp}`,
    }, token, branchId);
    check('DAA-04: سند قبض يسوّي الفاتورة كليًا', voucher.ok,
      `${voucher.status} — ${String(voucher.data?.message ?? '')}`);
    if (!voucher.ok) return;
    const settled = await call('GET', `/sales/invoices/${invoiceId}`, null, token, branchId);
    check('DAA-04: الفاتورة مسددة بالكامل',
      Math.abs(Number(settled.data?.header?.paidAmount ?? 0) - 1140) < 0.01,
      String(settled.data?.header?.paidAmount));

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    try {
      // THE BUG: cancellation goes through despite the live allocation.
      const refused = await call('POST', `/sales/invoices/${invoiceId}/cancel`,
        { reason: `DAA-04 ${stamp}` }, token, branchId);
      check('DAA-04: [العيب] إلغاء فاتورة مسوّاة مرفوض', refused.status === 400,
        `${refused.status} — ${String(refused.data?.message ?? '')}`);
      check('DAA-04: [العيب] رسالة عربية واضحة',
        String(refused.data?.message ?? '').includes('سند')
          && String(refused.data?.message ?? '').includes('ألغ'),
        String(refused.data?.message ?? ''));
      const afterRefuse = await client.query(
        'SELECT status::int AS s, paid_amount::numeric AS p, gl_journal_id::bigint AS j FROM invoices WHERE invoice_id=$1::bigint',
        [invoiceId],
      );
      check('DAA-04: الفاتورة بقيت سارية بعد الرفض',
        Number(afterRefuse.rows[0].s) === 2 && Math.abs(Number(afterRefuse.rows[0].p) - 1140) < 0.01,
        `status=${afterRefuse.rows[0].s} paid=${afterRefuse.rows[0].p}`);
      const orphan = await client.query(
        'SELECT count(*)::int AS n FROM invoice_allocations WHERE invoice_id=$1::bigint', [invoiceId],
      );
      check('DAA-04: الرابط ما زال قائمًا بلا فاتورة ميتة', Number(orphan.rows[0].n) === 1,
        String(orphan.rows[0].n));

      // Concurrent cancels must all be refused without side effects.
      const [r1, r2] = await Promise.all([1, 2].map(() =>
        call('POST', `/sales/invoices/${invoiceId}/cancel`, { reason: 'DAA-04 race' }, token, branchId)));
      check('DAA-04: سباق الإلغاء — كلاهما مرفوض',
        [r1, r2].every((r) => r.status === 400), `${r1.status}/${r2.status}`);

      // Positive path: cancel the voucher first, then the invoice is cancellable.
      const cancelledVoucher = await call('POST', `/accounting/vouchers/${voucher.data.voucherId}/cancel`,
        {}, token, branchId);
      check('DAA-04: إلغاء السند يحرر الفاتورة', cancelledVoucher.ok, String(cancelledVoucher.status));
      const freed = await client.query(
        `SELECT (SELECT count(*)::int FROM invoice_allocations WHERE invoice_id=$1::bigint) AS links,
                (SELECT paid_amount::numeric FROM invoices WHERE invoice_id=$1::bigint) AS paid`,
        [invoiceId],
      );
      check('DAA-04: لا روابط بعد إلغاء السند والفاتورة غير مدفوعة',
        Number(freed.rows[0].links) === 0 && Math.abs(Number(freed.rows[0].paid)) < 0.01,
        JSON.stringify(freed.rows[0]));
      const cancelledInvoice = await call('POST', `/sales/invoices/${invoiceId}/cancel`,
        { reason: `DAA-04 positive ${stamp}` }, token, branchId);
      check('DAA-04: إلغاء الفاتورة بعد تحريرها', cancelledInvoice.ok,
        `${cancelledInvoice.status} — ${String(cancelledInvoice.data?.message ?? '')}`);
      const finalState = await client.query(
        'SELECT status::int AS s, gl_journal_id::bigint AS j FROM invoices WHERE invoice_id=$1::bigint',
        [invoiceId],
      );
      check('DAA-04: الفاتورة ملغاة ولها قيد عكسي',
        Number(finalState.rows[0].s) === 3 && Number(finalState.rows[0].j) > 0,
        JSON.stringify(finalState.rows[0]));

      // Partial allocation must block cancellation too.
      const second = await call('POST', '/sales/invoices', {
        invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
        paidAmount: 0, invoiceDate: date,
        lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
      }, token, branchId);
      if (second.ok) {
        const partVoucher = await call('POST', '/accounting/vouchers', {
          voucherType: 1, partyId, cashAccountId: 1, amount: 500, paymentMethod: 1,
          voucherDate: date, allocations: [{ invoiceId: second.data.invoiceId, amount: 500 }],
          clientRequestId: `daa04-partial-${stamp}`,
        }, token, branchId);
        check('DAA-04: سند تسوية جزئية', partVoucher.ok, String(partVoucher.status));
        const partialCancel = await call('POST', `/sales/invoices/${second.data.invoiceId}/cancel`,
          { reason: 'DAA-04 partial' }, token, branchId);
        check('DAA-04: تسوية جزئية تمنع الإلغاء أيضًا', partialCancel.status === 400,
          String(partialCancel.status));
        await call('POST', `/accounting/vouchers/${partVoucher.data.voucherId}/cancel`, {}, token, branchId);
      }

      const tb = await client.query(
        `SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM gl_entries
          WHERE journal_id IN (SELECT journal_id FROM gl_journals WHERE status=2)`,
      );
      check('DAA-04: ميزان الأستاذ متوازن', Math.abs(Number(tb.rows[0].d) - Number(tb.rows[0].c)) < 0.01,
        `${tb.rows[0].d} / ${tb.rows[0].c}`);
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-05 — an installment plan is a SCHEDULE over a receivable, not a
  // new debt. The old code debited the party ledger at plan creation with
  // no GL entry, doubling the customer balance, and installment payments
  // never moved invoices.paid_amount.
  // ------------------------------------------------------------------ //
  'DAA-05': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-05: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);
    const date = new Date().toISOString().slice(0, 10);

    const partyRes = await call('POST', '/parties', {
      name: `عميل تقسيط ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    const partyId = partyRes.data?.partyId;
    check('DAA-05: عميل الفحص', partyRes.ok && !!partyId, String(partyId));
    const other = await call('POST', '/parties', {
      name: `عميل آخر تقسيط ${stamp}`, partyType: 1, creditLimit: 100000,
    }, token, branchId);
    const itemRes = await call('POST', '/items', {
      code: `D05-${stamp}`, name: `صنف تقسيط ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    const supplier = await call('POST', '/parties', {
      name: `مورد DAA-05 ${stamp}`, partyType: 2,
    }, token, branchId);
    const order = await call('POST', '/orders', {
      orderType: 2, partyId: supplier.data.partyId, warehouseId: 1, expectedDate: date,
      lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
    }, token, branchId);
    await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
    const od = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
    const grn = await call('POST', '/purchases/receipts', {
      orderId: order.data.orderId, warehouseId: 1,
      receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
      receiptDate: date,
      lines: (od.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5 })),
      clientRequestId: `daa05-grn-${stamp}`,
    }, token, branchId);
    check('DAA-05: توريد الصنف', grn.ok, String(grn.status));
    const invoice = await call('POST', '/sales/invoices', {
      invoiceType: 1, branchId, warehouseId: 1, partyId, paymentType: 2,
      paidAmount: 0, invoiceDate: date,
      lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-05: فاتورة آجلة 1140', invoice.ok, String(invoice.status));
    if (!invoice.ok) return;
    const invoiceId = invoice.data.invoiceId;

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    try {
      const balances = async () => {
        const l = await client.query(
          `SELECT COALESCE(SUM(CASE WHEN direction=1 THEN amount ELSE -amount END),0)::numeric AS b
             FROM ledger_entries WHERE party_id=$1::int`, [partyId],
        );
        const g = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='1103' AND e.party_id=$1::int`, [partyId],
        );
        return { ledger: Number(l.rows[0].b), gl: Number(g.rows[0].b) };
      };
      const before = await balances();
      check('DAA-05: الأساس دفتر = GL = 1140',
        Math.abs(before.ledger - 1140) < 0.01 && Math.abs(before.gl - 1140) < 0.01,
        JSON.stringify(before));

      const plan = await call('POST', '/installments/plans', {
        partyId, invoiceId, title: `خطة DAA-05 ${stamp}`, totalAmount: 1140,
        downPayment: 0, installmentCount: 3, startDate: date,
      }, token, branchId);
      check('DAA-05: إنشاء خطة على فاتورة مرحّلة', plan.ok,
        `${plan.status} — ${String(plan.data?.message ?? '')}`);
      if (plan.ok) {
        const afterPlan = await balances();
        check('DAA-05: [العيب] الخطة لا تُدين العميل مرتين',
          Math.abs(afterPlan.ledger - before.ledger) < 0.01,
          `ledger ${before.ledger} → ${afterPlan.ledger}`);
        check('DAA-05: GL لم يتغير بإنشاء الخطة',
          Math.abs(afterPlan.gl - before.gl) < 0.01, String(afterPlan.gl));

        const detail = await call('GET', `/installments/plans/${plan.data.planId}`, null, token, branchId);
        const schedule = detail.data.schedule ?? [];
        check('DAA-05: جدول من 3 أقساط 380', schedule.length === 3
          && Math.abs(Number(schedule[0]?.amount) - 380) < 0.01,
        `${schedule.length} / ${schedule[0]?.amount}`);

        const paid = await call('POST', `/installments/schedule/${schedule[0].scheduleId}/pay`, {
          amount: 380, paidDate: date, cashAccountId: 1, notes: `DAA-05 ${stamp}`,
        }, token, branchId);
        check('DAA-05: سداد أول قسط', paid.ok, `${paid.status} — ${String(paid.data?.message ?? '')}`);
        if (paid.ok) {
          const inv = await call('GET', `/sales/invoices/${invoiceId}`, null, token, branchId);
          check('DAA-05: [العيب] سداد القسط يحرّك paid_amount',
            Math.abs(Number(inv.data?.header?.paidAmount ?? 0) - 380) < 0.01,
            String(inv.data?.header?.paidAmount));
          const afterPay = await balances();
          check('DAA-05: دفتر العميل = GL AR بعد السداد (760)',
            Math.abs(afterPay.ledger - 760) < 0.01 && Math.abs(afterPay.gl - 760) < 0.01,
            JSON.stringify(afterPay));
          const j = await client.query(
            `SELECT (SELECT COALESCE(SUM(debit),0) FROM gl_entries WHERE journal_id=j.journal_id) AS d,
                    (SELECT COALESCE(SUM(credit),0) FROM gl_entries WHERE journal_id=j.journal_id) AS c
               FROM gl_journals j WHERE j.source_type='installment'
              ORDER BY j.journal_id DESC LIMIT 1`,
          );
          check('DAA-05: قيد السداد متوازن',
            j.rows.length > 0 && Math.abs(Number(j.rows[0].d) - Number(j.rows[0].c)) < 0.005,
            j.rows.length ? `${j.rows[0].d}/${j.rows[0].c}` : 'لا قيد');
        }

        // Over-payment is capped to the schedule line, never spills over.
        const over = await call('POST', `/installments/schedule/${schedule[1].scheduleId}/pay`, {
          amount: 999, paidDate: date, cashAccountId: 1,
        }, token, branchId);
        check('DAA-05: السداد الزائد محدود برصيد القسط',
          over.ok && Math.abs(Number(over.data?.paid) - 380) < 0.01,
          String(over.data?.paid));

        // Concurrency on the last line: total applied must equal its amount.
        const [p1, p2] = await Promise.all([300, 300].map((amount) =>
          call('POST', `/installments/schedule/${schedule[2].scheduleId}/pay`, {
            amount, paidDate: date, cashAccountId: 1,
          }, token, branchId)));
        check('DAA-05: سباق السداد — كلا الطلبين مقبولان بلا تجاوز',
          p1.ok && p2.ok
            && Math.abs(Number(p1.data?.paid) + Number(p2.data?.paid) - 380) < 0.01,
          `${p1.data?.paid}+${p2.data?.paid}`);
        const final = await balances();
        check('DAA-05: التسوية الكاملة لا تترك قيدًا يتيمًا',
          Math.abs(final.ledger) < 0.01 && Math.abs(final.gl) < 0.01, JSON.stringify(final));
        const fullInv = await call('GET', `/sales/invoices/${invoiceId}`, null, token, branchId);
        check('DAA-05: الفاتورة مسددة بالكامل 1140',
          Math.abs(Number(fullInv.data?.header?.paidAmount ?? 0) - 1140) < 0.01,
          String(fullInv.data?.header?.paidAmount));
      }

      // A plan pointing at another customer's invoice must be refused.
      const otherInv = await call('POST', '/sales/invoices', {
        invoiceType: 1, branchId, warehouseId: 1, partyId: other.data.partyId, paymentType: 2,
        paidAmount: 0, invoiceDate: date,
        lines: [{ itemId, unitId: 1, quantity: 1, unitPrice: 1000, discountPct: 0, taxPct: 14 }],
      }, token, branchId);
      if (otherInv.ok) {
        const wrong = await call('POST', '/installments/plans', {
          partyId, invoiceId: otherInv.data.invoiceId, totalAmount: 1140,
          downPayment: 0, installmentCount: 2, startDate: date,
        }, token, branchId);
        check('DAA-05: [العيب] خطة على فاتورة عميل آخر مرفوضة', wrong.status === 400,
          String(wrong.status));
      }

      // Standalone plan must not create a phantom debtor either.
      const standaloneBefore = await balances();
      const stand = await call('POST', '/installments/plans', {
        partyId, title: `خطة مستقلة ${stamp}`, totalAmount: 300,
        downPayment: 0, installmentCount: 2, startDate: date,
      }, token, branchId);
      check('DAA-05: خطة مستقلة', stand.ok, String(stand.status));
      const standaloneAfter = await balances();
      check('DAA-05: [العيب] الخطة المستقلة لا تضيف دينًا بلا GL',
        Math.abs(standaloneAfter.ledger - standaloneBefore.ledger) < 0.01,
        `${standaloneBefore.ledger} → ${standaloneAfter.ledger}`);
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-07 — a purchase return on an invoice-first purchase (no GRN)
  // credits INVENTORY even though the invoice debited GRNI.
  // The return must credit GRNI (not INVENTORY) when the parent
  // invoice has no GRN links.
  // ------------------------------------------------------------------ //
  'DAA-07': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-07: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);
    const date = new Date().toISOString().slice(0, 10);

    const partyRes = await call('POST', '/parties', {
      name: `مورد مرتجع بلا GRN ${stamp}`, partyType: 2,
    }, token, branchId);
    const partyId = partyRes.data?.partyId;
    check('DAA-07: مورد الفحص', partyRes.ok && !!partyId, String(partyId));
    const itemRes = await call('POST', '/items', {
      code: `D07-${stamp}`, name: `صنف مرتجع بلا GRN ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    check('DAA-07: صنف الفحص', itemRes.ok && !!itemId, String(itemId));

    // A) Purchase invoice WITHOUT GRN (invoice-first) → return must credit GRNI
    const invNoGrn = await call('POST', '/sales/invoices', {
      invoiceType: 2, branchId, warehouseId: 1, partyId, paymentType: 2,
      paidAmount: 0, invoiceDate: date,
      lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-07: فاتورة شراء بلا GRN', invNoGrn.ok, String(invNoGrn.status));
    if (!invNoGrn.ok) return;
    const parentNoGrnId = invNoGrn.data.invoiceId;

    const retNoGrn = await call('POST', '/sales/invoices', {
      invoiceType: 4, branchId, warehouseId: 1, partyId, paymentType: 2,
      paidAmount: 0, invoiceDate: date,
      parentInvoiceId: parentNoGrnId,
      lines: [{ itemId, unitId: 1, quantity: 2, unitPrice: 600, discountPct: 0, taxPct: 14 }],
    }, token, branchId);
    check('DAA-07: مرتجع على فاتورة بلا GRN', retNoGrn.ok, String(retNoGrn.status));
    if (!retNoGrn.ok) return;

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    });
    await client.connect();
    try {
      const getBalances = async (forPartyId) => {
        // Correct account codes: INVENTORY=1104, GRNI=2107, AP=2101, VAT_INPUT=1105
        // VAT entries don't carry party_id in GL, so query without party filter
        const inv = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='1104' AND e.party_id=$1::int`, [forPartyId],
        );
        const grni = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='2107' AND e.party_id=$1::int`, [forPartyId],
        );
        const ap = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='2101' AND e.party_id=$1::int`, [forPartyId],
        );
        const vatIn = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='1105'`, [],
        );
        return { inv: Number(inv.rows[0].b), grni: Number(grni.rows[0].b), ap: Number(ap.rows[0].b), vatIn: Number(vatIn.rows[0].b) };
      };

      const before = await getBalances(partyId);
      // Purchase invoice (invoice-first): Dr GRNI 3000, Dr VAT_IN 420, Cr AP 3420
      check('DAA-07: الأساس قبل المرتجع — GRNI 3000, VAT_IN 420, AP -3420',
        before.inv === 0 && before.grni === 3000 && before.vatIn === 420 && before.ap === -3420,
        JSON.stringify(before));

      const after = await getBalances(partyId);
      // Return (2 units at 600 = 1200 cost, VAT 168, total 1368):
      // Dr AP 1368, Cr GRNI 1200, Cr VAT_IN 168
      check('DAA-07: بعد المرتجع — GRNI 1800 (3000-1200), VAT_IN 252 (420-168), AP -2052 (-3420+1368)',
        after.inv === 0 && after.grni === 1800 && after.vatIn === 252 && after.ap === -2052,
        JSON.stringify(after));

      // B) Purchase invoice WITH GRN → return credits INVENTORY (correct)
      const supplier = await call('POST', '/parties', {
        name: `مورد بمرفق GRN ${stamp}`, partyType: 2,
      }, token, branchId);
      const item2 = await call('POST', '/items', {
        code: `D07B-${stamp}`, name: `صنف بمرفق GRN ${stamp}`,
        baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
      }, token, branchId);
      const order = await call('POST', '/orders', {
        orderType: 2, partyId: supplier.data.partyId, warehouseId: 1, expectedDate: date,
        lines: [{ itemId: item2.data.itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
      }, token, branchId);
      await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
      const od = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
      const grn = await call('POST', '/purchases/receipts', {
        orderId: order.data.orderId, warehouseId: 1,
        receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
        receiptDate: date,
        lines: (od.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5 })),
        clientRequestId: `daa07-grn-${stamp}`,
      }, token, branchId);
      check('DAA-07: توريد بمرفق GRN', grn.ok, String(grn.status));
      // Get the actual GRN line ID (not order line ID)
      const grnDetail = await call('GET', `/purchases/receipts/${grn.data.receiptId}`, null, token, branchId);
      const grnLineId = grnDetail.data.lines[0].lineId;
      const invWithGrn = await call('POST', '/sales/invoices', {
        invoiceType: 2, branchId, warehouseId: 1, partyId: supplier.data.partyId, paymentType: 2,
        paidAmount: 0, invoiceDate: date,
        lines: [{ itemId: item2.data.itemId, unitId: 1, quantity: 5, unitPrice: 600, discountPct: 0, taxPct: 14 }],
        receiptLinks: [{ receiptLineId: grnLineId, qty: 5 }],
      }, token, branchId);
      check('DAA-07: فاتورة شراء بمرفق GRN', invWithGrn.ok, String(invWithGrn.status));
      if (invWithGrn.ok) {
        const retWithGrn = await call('POST', '/sales/invoices', {
          invoiceType: 4, branchId, warehouseId: 1, partyId: supplier.data.partyId, paymentType: 2,
          paidAmount: 0, invoiceDate: date,
          parentInvoiceId: invWithGrn.data.invoiceId,
          lines: [{ itemId: item2.data.itemId, unitId: 1, quantity: 2, unitPrice: 600, discountPct: 0, taxPct: 14 }],
        }, token, branchId);
        check('DAA-07: مرتجع على فاتورة بمرفق GRN', retWithGrn.ok,
          `${retWithGrn.status} — ${String(retWithGrn.data?.message ?? retWithGrn.data ?? '')}`);
        if (retWithGrn.ok) {
          // For with-GRN case, the supplier is different (supplier.data.partyId)
          const supplierId = supplier.data.partyId;
          const inv2 = await client.query(
            `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
               JOIN gl_accounts a ON a.account_id=e.account_id
               JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
              WHERE a.code='1104' AND e.party_id=$1::int`, [supplierId],
          );
          const grni2 = await client.query(
            `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
               JOIN gl_accounts a ON a.account_id=e.account_id
               JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
              WHERE a.code='2107' AND e.party_id=$1::int`, [supplierId],
          );
          const ap2 = await client.query(
            `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
               JOIN gl_accounts a ON a.account_id=e.account_id
               JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
              WHERE a.code='2101' AND e.party_id=$1::int`, [supplierId],
          );
          const vatIn2 = await client.query(
            `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
               JOIN gl_accounts a ON a.account_id=e.account_id
               JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
              WHERE a.code='1105' AND e.party_id=$1::int`, [supplierId],
          );
          const final = { inv: Number(inv2.rows[0].b), grni: Number(grni2.rows[0].b), ap: Number(ap2.rows[0].b), vatIn: Number(vatIn2.rows[0].b) };
          // With GRN: purchase debited INVENTORY (1104) 3000, return credits INVENTORY -1200
          // GRNI stays 0, AP: -3420 + 1368 = -2052, VAT_IN: 420 - 168 = 252
          check('DAA-07: بمرفق GRN → INVENTORY = 1800 (3000-1200)',
            Math.abs(final.inv - 1800) < 0.01, String(final.inv));
          check('DAA-07: بمرفق GRN → GRNI = 0', final.grni === 0, String(final.grni));
          check('DAA-07: بمرفق GRN → AP = -2052, VAT_IN = 252',
            final.ap === -2052 && final.vatIn === 252, JSON.stringify(final));
        }
      }

      // Verify journal balance for both returns.
      const unbalanced = await client.query(
        `SELECT j.journal_id FROM gl_journals j
          WHERE j.source_type IN ('purchase_invoice','invoice') AND j.status=2 AND ABS(
            (SELECT COALESCE(SUM(debit),0) FROM gl_entries WHERE journal_id=j.journal_id) -
            (SELECT COALESCE(SUM(credit),0) FROM gl_entries WHERE journal_id=j.journal_id)) > 0.005`,
      );
      check('DAA-07: كل قيود المشتريات والمرتجعات متوازنة', Number(unbalanced.rowCount ?? unbalanced.rows.length) === 0,
        `${unbalanced.rows.length} قيد غير متوازن`);
    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-08 — supplier statement must reflect ALL settlement documents:
  // credit notes, claims, advances, purchase returns, cancellations.
  // Current code only reads purchase invoices (type 2) from v_invoice_overdue.
  // ------------------------------------------------------------------ //
  'DAA-08': async () => {
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: CODE,
    });
    const token = login.data?.accessToken;
    const branchId = login.data?.activeBranchId;
    check('DAA-08: دخول المدير', login.ok, String(login.status));
    if (!login.ok) return;
    const stamp = Date.now().toString().slice(-6);
    const date = new Date().toISOString().slice(0, 10);

    const supplierRes = await call('POST', '/parties', {
      name: `مورد كشف حساب ${stamp}`, partyType: 2,
    }, token, branchId);
    const supplierId = supplierRes.data?.partyId;
    check('DAA-08: مورد الفحص', supplierRes.ok && !!supplierId, String(supplierId));
    const itemRes = await call('POST', '/items', {
      code: `D08-${stamp}`, name: `صنف كشف حساب ${stamp}`,
      baseUnitId: 1, costPrice: 600, sellPrice: 1000, vatPct: 14,
    }, token, branchId);
    const itemId = itemRes.data?.itemId;
    check('DAA-08: صنف الفحص', itemRes.ok && !!itemId, String(itemId));

    const pg = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
    const client = new pg.Client({
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
      ssl: process.env.PGHOST?.includes('supabase') || process.env.PGHOST?.includes('pooler') ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    await client.query('SET search_path TO "tenant_main"');
    try {
      // Helper: get supplier statement via API
      const getStatement = async () => {
        const r = await call('GET', `/purchases/suppliers/${supplierId}/statement`, null, token, branchId);
        return r.data;
      };

      // Helper: get GL AP balance for this supplier
      const getGlAp = async () => {
        const r = await client.query(
          `SELECT COALESCE(SUM(e.debit-e.credit),0)::numeric AS b FROM gl_entries e
             JOIN gl_accounts a ON a.account_id=e.account_id
             JOIN gl_journals j ON j.journal_id=e.journal_id AND j.status=2
            WHERE a.code='2101' AND e.party_id=$1::int`, [supplierId],
        );
        return Number(r.rows[0].b);
      };

      // 1) Create purchase invoice 3420 (5*600 + 14% VAT)
      const order = await call('POST', '/orders', {
        orderType: 2, partyId: supplierId, warehouseId: 1, expectedDate: date,
        lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, taxPct: 14 }],
      }, token, branchId);
      await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
      const od = await call('GET', `/orders/${order.data.orderId}`, null, token, branchId);
      const grn = await call('POST', '/purchases/receipts', {
        orderId: order.data.orderId, warehouseId: 1,
        receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
        receiptDate: date,
        lines: (od.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 5 })),
        clientRequestId: `daa08-grn-${stamp}`,
      }, token, branchId);
      check('DAA-08: توريد', grn.ok, String(grn.status));
      // Get GRN detail to get the actual GRN line ID (not order line ID)
      const grnDetail = await call('GET', `/purchases/receipts/${grn.data.receiptId}`, null, token, branchId);
      const grnLineId = grnDetail.data.lines[0].lineId;
      const inv = await call('POST', '/sales/invoices', {
        invoiceType: 2, branchId, warehouseId: 1, partyId: supplierId, paymentType: 2,
        paidAmount: 0, invoiceDate: date,
        lines: [{ itemId, unitId: 1, quantity: 5, unitPrice: 600, discountPct: 0, taxPct: 14 }],
        receiptLinks: [{ receiptLineId: grnLineId, qty: 5 }],
      }, token, branchId);
      check('DAA-08: فاتورة شراء 3420', inv.ok, String(inv.status));
      if (!inv.ok) return;

      let stmt = await getStatement();
      check('DAA-08: [العيب] الفاتورة تظهر في AP items', stmt.ap_items.some(i => i.invoice_no === inv.data.invoiceNo), String(stmt.ap_items.length));
      check('DAA-08: [العيب] الرصيد الصافي = 3420', Math.abs(stmt.net_position - 3420) < 0.01, String(stmt.net_position));
      const gl1 = await getGlAp();
      // GL AP is negative (credit balance for supplier), statement net_position is positive
      check('DAA-08: [العيب] كشف المورد = |GL AP|', Math.abs(stmt.net_position - Math.abs(gl1)) < 0.01, `stmt=${stmt.net_position} gl=${gl1}`);

      // 2) Purchase return 1368 (2 units * 600 + VAT) should REDUCE balance
      const ret = await call('POST', '/sales/invoices', {
        invoiceType: 4, branchId, warehouseId: 1, partyId: supplierId, paymentType: 2,
        paidAmount: 0, invoiceDate: date, parentInvoiceId: inv.data.invoiceId,
        lines: [{ itemId, unitId: 1, quantity: 2, unitPrice: 600, discountPct: 0, taxPct: 14 }],
      }, token, branchId);
      check('DAA-08: مرتجع شراء 1368', ret.ok, String(ret.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] المرتجع يخفض الرصيد إلى 2052 (3420-1368)', Math.abs(stmt.net_position - 2052) < 0.01, `net=${stmt.net_position}`);
      const gl2 = await getGlAp();
      check('DAA-08: [العيب] كشف المورد = |GL AP| بعد المرتجع', Math.abs(stmt.net_position - Math.abs(gl2)) < 0.01, `stmt=${stmt.net_position} gl=${gl2}`);

      // 3) Supplier credit note 500 should REDUCE balance further
      const cn = await call('POST', '/purchases/credit-notes', {
        partyId: supplierId, originalInvoiceId: inv.data.invoiceId,
        cnDate: date, subtotal: 500, taxAmount: 70,
        reason: 'اختلاف سعر DAA-08', clientRequestId: `daa08-cn-${stamp}`,
      }, token, branchId);
      check('DAA-08: إشعار دائن مورد 570', cn.ok, String(cn.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] الإشعار الدائن يخفض الرصيد إلى 1482 (2052-570)', Math.abs(stmt.net_position - 1482) < 0.01, `net=${stmt.net_position}`);
      const gl3 = await getGlAp();
      check('DAA-08: [العيب] كشف المورد = |GL AP| بعد الإشعار', Math.abs(stmt.net_position - Math.abs(gl3)) < 0.01, `stmt=${stmt.net_position} gl=${gl3}`);

      // 4) Supplier advance 1000 (debit balance for supplier) should appear separately
      const adv = await call('POST', '/purchases/supplier-advances', {
        partyId: supplierId, orderId: order.data.orderId,
        amount: 1000, advanceDate: date, notes: 'سلفة DAA-08',
        clientRequestId: `daa08-adv-${stamp}`,
      }, token, branchId);
      check('DAA-08: سلفة مورد 1000', adv.ok, String(adv.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] السلفة تظهر في قسم السلف', stmt.advances.items.some(a => a.amount === 1000), String(stmt.advances.items.length));
      check('DAA-08: [العيب] المركز الصافي = AP - Advances = 1482 - 1000 = 482', Math.abs(stmt.net_position - 482) < 0.01, `net=${stmt.net_position} adv=${stmt.advances.available}`);
      const gl4 = await getGlAp();
      // GL AP unchanged by advance (advance hits different GL accounts)
      check('DAA-08: GL AP = 1482 بعد السلفة', Math.abs(Math.abs(gl4) - 1482) < 0.01, String(gl4));

      // 5) Apply advance 1000 to invoice → reduces AP
      const apply = await call('POST', `/purchases/supplier-advances/${adv.data.advanceId}/apply`, {
        invoiceId: inv.data.invoiceId, amount: 1000,
        clientRequestId: `daa08-apply-${stamp}`,
      }, token, branchId);
      check('DAA-08: تخصيص السلفة 1000', apply.ok, String(apply.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] بعد التخصيص: AP = 482 (1482-1000)، advances=0، net=482', Math.abs(stmt.net_position - 482) < 0.01, `net=${stmt.net_position} ap=${stmt.ap_aging.total} adv=${stmt.advances.available}`);
      const gl5 = await getGlAp();
      check('DAA-08: GL AP = 482 بعد التخصيص', Math.abs(Math.abs(gl5) - 482) < 0.01, String(gl5));

      // 6) Supplier claim - credit received 200 should reduce AP
      const claim = await call('POST', '/purchases/supplier-claims', {
        partyId: supplierId, claimAmount: 200, claimType: 1,
        receiptId: grn.data.receiptId, notes: 'نقص DAA-08',
        clientRequestId: `daa08-claim-${stamp}`,
      }, token, branchId);
      check('DAA-08: مطالبة مورد 200', claim.ok, String(claim.status));
      // Settle claim as credit received
      const settle = await call('POST', `/purchases/supplier-claims/${claim.data.claimId}/settle`, {
        settlementMode: 3, // credit received
        notes: 'تسوية DAA-08',
      }, token, branchId);
      check('DAA-08: تسوية المطالبة كإشعار دائن', settle.ok, String(settle.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] مطالبة مسواة تخفض الرصيد إلى 282 (482-200)', Math.abs(stmt.net_position - 282) < 0.01, `net=${stmt.net_position}`);
      const gl6 = await getGlAp();
      check('DAA-08: [العيب] كشف المورد = |GL AP| بعد المطالبة', Math.abs(stmt.net_position - Math.abs(gl6)) < 0.01, `stmt=${stmt.net_position} gl=${gl6}`);

      // 7) Cancellation of credit note should REVERSE its effect
      const cancelCn = await call('POST', `/purchases/credit-notes/${cn.data.creditNoteId}/cancel`, {
        reason: 'إلغاء DAA-08',
      }, token, branchId);
      check('DAA-08: إلغاء الإشعار الدائن', cancelCn.ok, String(cancelCn.status));
      stmt = await getStatement();
      check('DAA-08: [العيب] بعد إلغاء الإشعار: الرصيد يعود 282+570=852', Math.abs(stmt.net_position - 852) < 0.01, `net=${stmt.net_position}`);
      const gl7 = await getGlAp();
      check('DAA-08: [العيب] كشف المورد = |GL AP| بعد إلغاء الإشعار', Math.abs(stmt.net_position - Math.abs(gl7)) < 0.01, `stmt=${stmt.net_position} gl=${gl7}`);

      // 8) Verify running balance integrity - every movement changes net_position by correct amount
      const finalStmt = await getStatement();
      const finalGl = await getGlAp();
      check('DAA-08: مطابقة نهائية كشف المورد = |GL AP|', Math.abs(finalStmt.net_position - Math.abs(finalGl)) < 0.01, `stmt=${finalStmt.net_position} gl=${finalGl}`);

      // 9) Document type separation: AP items vs advances vs credit notes
      check('DAA-08: فصل أنواع المستندات - AP items لا تشمل المرتجعات/الإشعارات', 
        finalStmt.ap_items.every(i => !['RETURN','CREDIT_NOTE'].includes(i.doc_type ?? '')) &&
        finalStmt.advances.items.every(a => a.amount > 0), 'types separated');

    } finally {
      await client.end();
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-06 — reversing a GRN that already has a purchase invoice.
  // The approved alternative is: cancel the invoice first (voids links),
  // then reverse the receipt.
  // ------------------------------------------------------------------ //
  'DAA-06': async () => {
    const admin = await call('POST', '/auth/login', { userName: 'admin', password: PASSWORD, companyCode: CODE });
    const token = admin.data?.accessToken;
    const branchId = admin.data?.activeBranchId;
    check('DAA-06: دخول المدير', admin.ok, String(admin.status));
    if (!admin.ok) return;

    const stamp = Date.now().toString().slice(-6);
    const units = await call('GET', '/catalog/units', undefined, token, branchId);
    const pcs = (units.data ?? []).find((u) => u.code === 'PCS') ?? units.data?.[0];
    const item = await call('POST', '/items', {
      code: `DAA06-${stamp}`, name: `صنف DAA-06 ${stamp}`, baseUnitId: pcs.unitId,
      costPrice: 100, sellPrice: 150, vatPct: 14,
    }, token, branchId);
    const party = await call('POST', '/parties', {
      name: `مورد DAA-06 ${stamp}`, partyType: 2,
    }, token, branchId);
    const warehouses = await call('GET', '/catalog/warehouses', undefined, token, branchId);
    const wh = warehouses.data?.[0];
    check('DAA-06: تجهيز صنف/مورد/مخزن', item.ok && party.ok && !!wh,
      `${item.status}/${party.status}`);

    async function newReceipt(label) {
      const order = await call('POST', '/orders', {
        orderType: 2, partyId: party.data.partyId, warehouseId: wh.warehouseId,
        expectedDate: new Date().toISOString().slice(0, 10),
        lines: [{ itemId: item.data.itemId, unitId: pcs.unitId, quantity: 20, unitPrice: 100, taxPct: 14 }],
      }, token, branchId);
      await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 }, token, branchId);
      const detail = await call('GET', `/orders/${order.data.orderId}`, undefined, token, branchId);
      const receipt = await call('POST', '/purchases/receipts', {
        orderId: order.data.orderId, warehouseId: wh.warehouseId,
        receivedBy: admin.data.user.userId, inspectedBy: admin.data.user.userId,
        receiptDate: new Date().toISOString().slice(0, 10),
        lines: (detail.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 20 })),
        clientRequestId: `daa06-${label}-${stamp}`,
      }, token, branchId);
      const rd = await call('GET', `/purchases/receipts/${receipt.data.receiptId}`, undefined, token, branchId);
      return { receiptId: receipt.data.receiptId, lines: rd.data?.lines ?? [] };
    }

    const a = await newReceipt('a');
    check('DAA-06: محضر استلام مُرحّل', !!a.receiptId && a.lines.length > 0,
      `${a.receiptId} · ${a.lines.length} سطر`);

    // Link it to a purchase invoice (FIFO path).
    const invoice = await call('POST', '/sales/invoices', {
      invoiceType: 2, branchId, warehouseId: wh.warehouseId, partyId: party.data.partyId,
      paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
      lines: [{ itemId: item.data.itemId, unitId: pcs.unitId, quantity: 10, unitPrice: 100, taxPct: 14 }],
    }, token, branchId);
    check('DAA-06: فاتورة شراء مرتبطة بالمحضر', invoice.ok, String(invoice.status));

    const balances = async () => {
      const tb = await call('GET', '/accounting/reports/trial-balance', undefined, token, branchId);
      const rows = tb.data?.lines ?? tb.data?.rows ?? tb.data ?? [];
      const pickBalance = (code) => Number((rows.find((r) => String(r.code) === code) ?? {}).balance ?? 0);
      return { grni: pickBalance('2107'), stock: pickBalance('1104') };
    };
    const before = await balances();
    const beforeQty = await call('GET', '/inventory/balances', undefined, token, branchId);
    const qtyBefore = Number((beforeQty.data ?? []).find((r) => Number(r.itemId) === Number(item.data.itemId))?.onHandQty ?? 0);

    // AFTER the fix: the reversal is refused with no state change.
    const reversed = await call('POST', `/purchases/receipts/${a.receiptId}/reverse`, {}, token, branchId);
    const after = await balances();
    const afterQty = await call('GET', '/inventory/balances', undefined, token, branchId);
    const qtyAfter = Number((afterQty.data ?? []).find((r) => Number(r.itemId) === Number(item.data.itemId))?.onHandQty ?? 0);
    check('DAA-06: عكس محضر مُفوتر مرفوض', reversed.status === 400,
      `${reversed.status} — ${String(reversed.data?.message ?? '').slice(0, 80)}`);
    check('DAA-06: GRNI/المخزون لم يتحركا (ذرّية الرفض)',
      after.grni === before.grni && after.stock === before.stock && qtyAfter === qtyBefore,
      `GRNI ${before.grni}→${after.grni} · 1104 ${before.stock}→${after.stock} · qty ${qtyBefore}→${qtyAfter}`);

    // The approved alternative: cancel the invoice (voids links), then reverse.
    const cancelled = await call('POST', `/purchases/invoices/${invoice.data.invoiceId}/cancel`, {}, token, branchId);
    check('DAA-06: إلغاء فاتورة الشراء معتمد', cancelled.ok, String(cancelled.status));
    const afterCancel = await call('POST', `/purchases/receipts/${a.receiptId}/reverse`, {}, token, branchId);
    check('DAA-06: عكس المحضر متاح بعد إلغاء الفاتورة', afterCancel.ok, String(afterCancel.status));
    const repeat = await call('POST', `/purchases/receipts/${a.receiptId}/reverse`, {}, token, branchId);
    check('DAA-06: عكس المحضر للمرة الثانية مرفوض', repeat.status === 400, String(repeat.status));

    // A receipt with NO invoice must still be reversible (legitimate path).
    const b = await newReceipt('b');
    const plain = await call('POST', `/purchases/receipts/${b.receiptId}/reverse`, {}, token, branchId);
    check('DAA-06: عكس محضر غير مُفوتر مسموح', plain.ok, String(plain.status));
  },

  // ------------------------------------------------------------------ //
  // DAA-27 — avoiding a POSTED journal must not erase it silently.
  // Repro BEFORE the fix: void returns 200, the journal leaves every
  // status=2 report, and the party ledger entry stays behind.
  // ------------------------------------------------------------------ //
  'DAA-27': async () => {
    const admin = await call('POST', '/auth/login', { userName: 'admin', password: PASSWORD, companyCode: CODE });
    const token = admin.data?.accessToken;
    const branchId = admin.data?.activeBranchId;
    check('DAA-27: دخول المدير', admin.ok, String(admin.status));
    if (!admin.ok) return;

    const accounts = await call('GET', '/treasury/accounts', undefined, token, branchId);
    const drawer = (accounts.data ?? []).find((a) => Number(a.type) === 1) ?? accounts.data?.[0];
    const parties = await call('GET', '/parties?type=1&pageSize=1', undefined, token, branchId);
    let partyId = (parties.data?.items ?? parties.data ?? [])[0]?.partyId;
    if (!partyId) {
      partyId = (await call('POST', '/parties', {
        name: `عميل DAA-27 ${Date.now()}`, partyType: 1,
      }, token, branchId)).data?.partyId;
    }
    const stamp = Date.now().toString().slice(-6);

    // A receipt voucher writes invoice/ledger/cash/GL atomically.
    const voucher = await call('POST', '/accounting/vouchers', {
      voucherType: 1, partyId, cashAccountId: drawer.cashAccountId,
      amount: 1200, paymentMethod: 1,
      description: `DAA-27 repro ${stamp}`, voucherDate: new Date().toISOString().slice(0, 10),
    }, token, branchId);
    check('DAA-27: إنشاء سند قبض بقياد مرحّل', voucher.ok,
      `${voucher.status} — ${String(voucher.data?.message ?? '').slice(0, 90)}`);
    if (!voucher.ok || !voucher.data?.journalId) return;
    const journalId = voucher.data.journalId;

    const before = await call('GET', `/accounting/journals/${journalId}`, undefined, token, branchId);
    const statusBefore = Number(before.data?.header?.status ?? before.data?.status);
    check('DAA-27: القيد مرحّل قبل الإبطال', statusBefore === 2, `status=${statusBefore}`);

    const ledgerBefore = await call('GET', `/parties/${partyId}/statement`, undefined, token, branchId);
    const rowsBefore = (ledgerBefore.data?.lines ?? []).length;
    const balanceBefore = Number(ledgerBefore.data?.party?.balance ?? 0);
    check('DAA-27: حركة الدفتر الفرعي موجودة قبل الإبطال', rowsBefore >= 1, `${rowsBefore} حركة · رصيد ${balanceBefore}`);

    // Permission boundary first, while the journal is still posted.
    // Accountant legitimately HAS accounting.post — use a cashier (no accounting perms).
    const roles = await call('GET', '/admin/roles', undefined, token, branchId);
    const cashierRole = (roles.data ?? []).find((r) => r.name === 'كاشير');
    if (cashierRole) {
      const u = await call('POST', '/admin/users', {
        userName: `daa27_${stamp}`, fullName: 'كاشير الفحص', password: 'Daa27#Test1',
        isActive: true, defaultBranchId: branchId, roleIds: [cashierRole.roleId],
      }, token, branchId);
      if (u.ok) {
        const limited = await call('POST', '/auth/login', {
          userName: `daa27_${stamp}`, password: 'Daa27#Test1', companyCode: CODE,
        });
        const denied = await call('POST', `/accounting/journals/${journalId}/void`, {},
          limited.data?.accessToken, branchId);
        check('DAA-27: صلاحية accounting.post مطلوبة', denied.status === 403,
          `${denied.status} — ${String(denied.data?.message ?? '').slice(0, 60)}`);
      }
    }

    // AFTER the fix: voiding a POSTED journal must be refused with no state change.
    const voided = await call('POST', `/accounting/journals/${journalId}/void`, {}, token, branchId);
    const after = await call('GET', `/accounting/journals/${journalId}`, undefined, token, branchId);
    const statusAfter = Number(after.data?.header?.status ?? after.data?.status);
    check('DAA-27: إبطال قيد مرحّل مرفوض', voided.status === 400,
      `${voided.status} — ${String(voided.data?.message ?? '').slice(0, 80)}`);
    check('DAA-27: القيد يبقى مرحّلًا (ذرّية الرفض)', statusAfter === 2, `status=${statusAfter}`);

    const listed = await call('GET', '/accounting/journals?status=2&limit=200', undefined, token, branchId);
    const visible = (listed.data ?? []).some((j) => Number(j.journalId) === Number(journalId));
    check('DAA-27: القيد يظل في تقرير المرحّلين', visible, `visible=${visible}`);

    const ledgerAfter = await call('GET', `/parties/${partyId}/statement`, undefined, token, branchId);
    const rowsAfter = (ledgerAfter.data?.lines ?? []).length;
    const balanceAfter = Number(ledgerAfter.data?.party?.balance ?? 0);
    check('DAA-27: الدفتر الفرعي لم يتغير',
      rowsAfter === rowsBefore && balanceAfter === balanceBefore,
      `${rowsBefore}→${rowsAfter} حركة · ${balanceBefore}→${balanceAfter} رصيد`);

    const reversals = await call('GET', '/accounting/journals?limit=300', undefined, token, branchId);
    const mirror = (reversals.data ?? []).some(
      (j) => String(j.sourceType ?? '') === 'reversal' && String(j.description ?? '').includes(String(journalId)),
    );
    check('DAA-27: لم يُنشأ قيد عكسي وهمي', !mirror, `mirror=${mirror}`);

    // The legitimate path — voiding a DRAFT — must keep working.
    const glAccounts = await call('GET', '/accounting/accounts?pageSize=200', undefined, token, branchId);
    const allAccounts = glAccounts.data?.accounts ?? glAccounts.data ?? [];
    const accA = allAccounts.find((x) => String(x.code) === '5101') ?? allAccounts[0];
    const accB = allAccounts.find((x) => String(x.code) === '4101') ?? allAccounts[1];
    const draft = await call('POST', '/accounting/journals', {
      post: false, journalDate: new Date().toISOString().slice(0, 10),
      description: `DAA-27 draft ${stamp}`,
      lines: [
        { accountId: accA.accountId, debit: 100, credit: 0 },
        { accountId: accB.accountId, debit: 0, credit: 100 },
      ],
    }, token, branchId);
    check('DAA-27: إنشاء قيد مسودة', draft.ok && draft.data?.journalId > 0,
      `${draft.status} — ${String(draft.data?.message ?? '').slice(0, 70)}`);
    if (draft.ok && draft.data?.journalId) {
      const draftVoid = await call('POST', `/accounting/journals/${draft.data.journalId}/void`, {}, token, branchId);
      check('DAA-27: إبطال المسودة مسموح', draftVoid.ok, String(draftVoid.status));
      const repeatDraft = await call('POST', `/accounting/journals/${draft.data.journalId}/void`, {}, token, branchId);
      check('DAA-27: إبطال مسودة للمرة الثانية مرفوض', repeatDraft.status === 400, String(repeatDraft.status));
    }

    // Closed period: assertPeriodOpen runs even for post:false, so no draft can
    // be created inside a closed period; a posted journal from one is still
    // blocked by the status guard — the fix opens no period-related side hole.
    const periods = await call('GET', '/accounting/periods', undefined, token, branchId);
    const periodRows = Array.isArray(periods.data) ? periods.data
      : (periods.data?.periods ?? periods.data?.items ?? []);
    const closed = periodRows.find((p) => p.isClosed === true || Number(p.isClosed) === 1);
    if (closed) {
      const draftInClosed = await call('POST', '/accounting/journals', {
        post: false, journalDate: String(closed.startDate ?? '').slice(0, 10),
        description: 'DAA-27 فترة مقفولة',
        lines: [
          { accountId: accA.accountId, debit: 10, credit: 0 },
          { accountId: accB.accountId, debit: 0, credit: 10 },
        ],
      }, token, branchId);
      check('DAA-27: مسودة في فترة مقفولة مرفوضة', draftInClosed.status === 400,
        `${draftInClosed.status} — ${String(draftInClosed.data?.message ?? '').slice(0, 70)}`);
      const allJournals = await call('GET', '/accounting/journals?status=2&limit=300', undefined, token, branchId);
      const fromClosed = (allJournals.data ?? []).find((j) => String(j.journalDate ?? '').slice(0, 7)
        === String(closed.startDate ?? '').slice(0, 7));
      if (fromClosed) {
        const voidClosed = await call('POST', `/accounting/journals/${fromClosed.journalId}/void`, {}, token, branchId);
        check('DAA-27: قيد مرحّل في فترة مقفولة لا يُبطل', voidClosed.status === 400,
          `${voidClosed.status} — ${String(voidClosed.data?.message ?? '').slice(0, 70)}`);
      }
    }
  },

  // ------------------------------------------------------------------ //
  // DAA-35 — installment plans require a write permission
  // ------------------------------------------------------------------ //
  'DAA-35': async () => {
    const admin = await call('POST', '/auth/login', { userName: 'admin', password: PASSWORD, companyCode: CODE });
    check('DAA-35: دخول المدير', admin.ok, String(admin.status));
    const token = admin.data.accessToken;
    const branchId = admin.data.activeBranchId;

    // A cashier holds sales.view / pos.operate but NOT sales.manage or parties.manage.
    const roles = await call('GET', '/admin/roles', undefined, token, branchId);
    const cashierRole = (roles.data ?? []).find((r) => r.name === 'كاشير');
    const users = await call('GET', '/admin/users', undefined, token, branchId);
    const stamp = Date.now().toString().slice(-6);
    const cashier = await call('POST', '/admin/users', {
      userName: `daa35_${stamp}`, fullName: 'كاشير الفحص', password: 'Daa35#Test1',
      isActive: true, defaultBranchId: branchId, isCashier: true,
      roleIds: cashierRole ? [cashierRole.roleId] : [],
    }, token, branchId);
    check('DAA-35: إنشاء مستخدم كاشير للفحص', cashier.ok || cashier.status === 400, String(cashier.status));

    const limited = await call('POST', '/auth/login', {
      userName: `daa35_${stamp}`, password: 'Daa35#Test1', companyCode: CODE,
    });
    check('DAA-35: دخول الكاشير', limited.ok, String(limited.status));

    const parties = await call('GET', '/parties?type=1&pageSize=1', undefined, token, branchId);
    let partyId = (parties.data?.items ?? parties.data ?? [])[0]?.partyId;
    if (!partyId) {
      const created = await call('POST', '/parties', {
        name: `عميل DAA-35 ${stamp}`, partyType: 1, phone: '01000000000',
      }, token, branchId);
      partyId = created.data?.partyId;
    }
    check('DAA-35: يوجد عميل للفحص', !!partyId, String(partyId));

    const refused = await call('POST', '/installments/plans', {
      partyId, startDate: new Date().toISOString().slice(0, 10),
      totalAmount: 3000, installmentCount: 3, downPayment: 0, notes: 'DAA-35',
    }, limited.data?.accessToken, branchId);
    check('DAA-35: كاشير بلا صلاحية مرفوض (403)', refused.status === 403,
      `${refused.status} — ${String(refused.data?.message ?? '').slice(0, 80)}`);

    const allowed = await call('POST', '/installments/plans', {
      partyId, startDate: new Date().toISOString().slice(0, 10),
      totalAmount: 3000, installmentCount: 3, downPayment: 0, notes: `DAA-35 positive ${stamp}`,
    }, token, branchId);
    check('DAA-35: المصرَّح له (مدير) ينشئ الخطة', allowed.ok,
      `${allowed.status} — ${String(allowed.data?.message ?? '').slice(0, 80)}`);
  },
};

(async () => {
  const keys = only.length ? only : Object.keys(sections);
  for (const key of keys) {
    const section = sections[key];
    if (!section) { console.log(`⚠️ لا يوجد قسم ${key} — ربما لم يُنفَّذ بعد`); continue; }
    console.log(`\n=== ${key} ===`);
    try { await section(); } catch (error) {
      failed += 1;
      console.error(`❌ ${key} فشل تشغيله: ${error.message}`);
    }
  }
  console.log(`\n${failed ? `❌ ${failed}/${passed + failed}` : `✅ ${passed}/${passed}`} فحصًا`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
