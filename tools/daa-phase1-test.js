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
