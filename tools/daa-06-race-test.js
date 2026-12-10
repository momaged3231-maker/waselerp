/*
 * DAA-06 concurrency / final-reconciliation proof.
 *
 * Proves or disproves: can a purchase-invoice link be created for a receipt
 * that has ALREADY been reversed? All three link paths are exercised:
 * explicit receiptLinks, FIFO auto-match, and the exception/override path.
 *
 *   API_BASE=… node tools/daa-06-race-test.js
 *
 * The DB reads below are READ-ONLY SQL against the LOCAL test database;
 * every mutation goes through the API. Never point this at production.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'admin123';
const CODE = process.env.COMPANY_CODE ?? '';
const STAMP = Date.now().toString().slice(-6);
let seq = 0;
let token = '';
let branchId = 1;

async function call(method, endpoint, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${endpoint}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, data };
}

const sql = new Client({
  host: process.env.PGHOST ?? 'localhost',
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? 'postgres',
  password: process.env.PGPASSWORD ?? 'postgres',
  database: process.env.PGDATABASE ?? 'wasel',
});

async function dbState(receiptId, itemId) {
  const r = await sql.query(
    `SELECT posting_status, status, gl_journal_id FROM purchase_receipts WHERE receipt_id = $1`, [receiptId],
  );
  const links = await sql.query(
    `SELECT count(*)::int AS n FROM purchase_invoice_links WHERE receipt_id = $1 AND voided_at IS NULL`, [receiptId],
  );
  const qty = await sql.query(
    `SELECT COALESCE(SUM(q.on_hand_qty),0)::numeric AS n FROM item_warehouse_qty q
      JOIN warehouses w ON w.warehouse_id = q.warehouse_id
     WHERE q.item_id = $1 AND q.unit_id = (SELECT base_unit_id FROM items WHERE item_id = $1)`, [itemId],
  );
  const moves = await sql.query(
    `SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1 AND reference_id = $2 AND reference_type = 1`,
    [itemId, receiptId],
  );
  const gl = await sql.query(
    `SELECT count(*)::int AS n FROM gl_journals WHERE source_type = 'grn' AND source_id = $1`, [receiptId],
  );
  return {
    postingStatus: Number(r.rows[0]?.posting_status),
    receiptStatus: Number(r.rows[0]?.status),
    activeLinks: links.rows[0].n,
    qty: Number(qty.rows[0].n),
    movements: moves.rows[0].n,
    grnJournals: gl.rows[0].n,
  };
}

async function setup() {
  const login = await call('POST', '/auth/login', { userName: 'admin', password: PASSWORD, companyCode: CODE });
  token = login.data.accessToken;
  branchId = login.data.activeBranchId;
  const label = `${STAMP}-${++seq}`;
  const units = await call('GET', '/catalog/units');
  const pcs = (units.data ?? []).find((u) => u.code === 'PCS') ?? units.data[0];
  const item = await call('POST', '/items', {
    code: `RACE-${label}`, name: `صنف سباق ${label}`, baseUnitId: pcs.unitId,
    costPrice: 100, sellPrice: 150, vatPct: 14,
  });
  const supplier = await call('POST', '/parties', { name: `مورد سباق ${label}`, partyType: 2 });
  const warehouses = await call('GET', '/catalog/warehouses');
  const warehouseId = warehouses.data[0].warehouseId;
  const order = await call('POST', '/orders', {
    orderType: 2, partyId: supplier.data.partyId, warehouseId,
    expectedDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId: item.data.itemId, unitId: pcs.unitId, quantity: 20, unitPrice: 100, taxPct: 14 }],
  });
  await call('POST', `/orders/${order.data.orderId}/status`, { status: 2 });
  const detail = await call('GET', `/orders/${order.data.orderId}`);
  const receipt = await call('POST', '/purchases/receipts', {
    orderId: order.data.orderId, warehouseId,
    receivedBy: login.data.user.userId, inspectedBy: login.data.user.userId,
    receiptDate: new Date().toISOString().slice(0, 10),
    lines: (detail.data.lines ?? []).map((l) => ({ orderLineId: l.lineId ?? l.orderLineId, acceptedQty: 20 })),
    clientRequestId: `race-${label}`,
  });
  const rd = await call('GET', `/purchases/receipts/${receipt.data.receiptId}`);
  return {
    itemId: item.data.itemId, supplierId: supplier.data.partyId, warehouseId,
    receiptId: receipt.data.receiptId, lines: rd.data?.lines ?? [],
    pcsId: pcs.unitId,
  };
}

(async () => {
  await sql.connect();
  const login = await call('POST', '/auth/login', { userName: 'admin', password: PASSWORD, companyCode: CODE });
  token = login.data.accessToken;
  branchId = login.data.activeBranchId;

  for (const route of ['explicit', 'fifo', 'override']) {
    const s = await setup();
    // Reverse FIRST (unlinked receipt → legitimately reversible).
    const rev = await call('POST', `/purchases/receipts/${s.receiptId}/reverse`, {});
    const stateAfterReverse = await dbState(s.receiptId, s.itemId);
    console.log(`\n[${route}] after reverse:`, JSON.stringify(stateAfterReverse));

    let linkResult;
    if (route === 'explicit') {
      linkResult = await call('POST', '/sales/invoices', {
        invoiceType: 2, branchId, warehouseId: s.warehouseId, partyId: s.supplierId,
        paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
        receiptLinks: [{ receiptLineId: s.lines[0].lineId, qty: 5 }],
        lines: [{ itemId: s.itemId, unitId: s.pcsId, quantity: 5, unitPrice: 100, taxPct: 14 }],
      });
    } else if (route === 'fifo') {
      linkResult = await call('POST', '/sales/invoices', {
        invoiceType: 2, branchId, warehouseId: s.warehouseId, partyId: s.supplierId,
        paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
        lines: [{ itemId: s.itemId, unitId: s.pcsId, quantity: 5, unitPrice: 100, taxPct: 14 }],
      });
    } else {
      const inv = await call('POST', '/purchases/invoices', {
        branchId, warehouseId: s.warehouseId, partyId: s.supplierId,
        paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
        lines: [{ itemId: s.itemId, unitId: s.pcsId, quantity: 5, unitPrice: 100, taxPct: 14 }],
      });
      linkResult = inv.ok
        ? await call('POST', `/purchases/invoices/${inv.data.invoiceId}/exception`, {
          reason: 'DAA-06 race probe',
          links: [{ receipt_line_id: s.lines[0].lineId, qty: 5 }],
        })
        : inv;
    }
    const state = await dbState(s.receiptId, s.itemId);
    console.log(`[${route}] link status:`, linkResult.status,
      String(linkResult.data?.message ?? '').slice(0, 90));
    console.log(`[${route}] final:`, JSON.stringify(state));
    console.log(`[${route}] ${state.postingStatus === 3 && state.activeLinks > 0
      ? '❌ عيب: رابط نشط على محضر معكوس' : '✅ لا رابط على محضر معكوس'}`);
  }

  // Final reconciliation on the approved path: invoice → cancel → reverse.
  const s = await setup();
  const inv = await call('POST', '/sales/invoices', {
    invoiceType: 2, branchId, warehouseId: s.warehouseId, partyId: s.supplierId,
    paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId: s.itemId, unitId: s.pcsId, quantity: 10, unitPrice: 100, taxPct: 14 }],
  });
  const linked = await dbState(s.receiptId, s.itemId);
  const cancel = await call('POST', `/purchases/invoices/${inv.data.invoiceId}/cancel`, {});
  const afterCancel = await dbState(s.receiptId, s.itemId);
  const reverse = await call('POST', `/purchases/receipts/${s.receiptId}/reverse`, {});
  const final = await dbState(s.receiptId, s.itemId);
  console.log('\n[reconcile] link:', JSON.stringify(linked));
  console.log('[reconcile] cancel:', cancel.status, JSON.stringify(afterCancel));
  console.log('[reconcile] reverse:', reverse.status, JSON.stringify(final));
  // GRN movement (IN) + its reversal (purchaseReturn) = 2 movements, one GRN
  // journal; the reversal journal carries source_type='reversal', not 'grn'.
  const glCheck = await sql.query(
    `SELECT COALESCE(SUM(e.debit - e.credit),0)::numeric AS net
       FROM gl_entries e JOIN gl_accounts a ON a.account_id = e.account_id
       JOIN gl_mappings m ON m.account_id = e.account_id AND m.mapping_key = 'GRNI'
      WHERE e.party_id = $1`, [s.supplierId],
  );
  console.log('[reconcile] GRNI party net:', glCheck.rows[0].net);
  console.log('[reconcile]', final.postingStatus === 3 && final.activeLinks === 0
    && final.qty === 0 && final.movements === 2 && final.grnJournals === 1
    ? '✅ مطابقة نهائية سليمة' : '⚠️ راجع الأرقام أعلاه');

  // Parallel stress: a link creation and a reversal launched together must
  // never end with an active link on a reversed receipt (either order).
  for (let i = 0; i < 6; i += 1) {
    const p = await setup();
    const [link, rev] = await Promise.allSettled([
      call('POST', '/sales/invoices', {
        invoiceType: 2, branchId, warehouseId: p.warehouseId, partyId: p.supplierId,
        paymentType: 2, paidAmount: 0, invoiceDate: new Date().toISOString().slice(0, 10),
        receiptLinks: [{ receiptLineId: p.lines[0].lineId, qty: 5 }],
        lines: [{ itemId: p.itemId, unitId: p.pcsId, quantity: 5, unitPrice: 100, taxPct: 14 }],
      }),
      call('POST', `/purchases/receipts/${p.receiptId}/reverse`, {}),
    ]);
    const st = await dbState(p.receiptId, p.itemId);
    const bad = st.postingStatus === 3 && st.activeLinks > 0;
    console.log(`[parallel ${i + 1}] link=${link.status}/${link.value?.status ?? '-'} `
      + `rev=${rev.status}/${rev.value?.status ?? '-'} `
      + `posting=${st.postingStatus} links=${st.activeLinks} qty=${st.qty} `
      + `${bad ? '❌ عيب' : '✅ سليم'}`);
  }
})().catch((e) => { console.error('❌', e?.stack ?? e); process.exitCode = 1; })
  .finally(() => sql.end());
