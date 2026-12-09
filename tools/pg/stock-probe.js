/*
 * Probe: how does stock actually get into a warehouse?
 *
 *   API_BASE=… node tools/pg/stock-probe.js
 *
 * Tries the three candidate paths and prints the resulting balance:
 *   1) a purchase invoice (invoiceType 2)
 *   2) a purchase order → GRN (purchases/receipts)
 *   3) a stock operation (inventory/operations)
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4010/api';

let token = null;
let branchId = null;

async function call(method, path, body, branchOverride) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const active = branchOverride ?? branchId;
  if (active) headers['x-branch-id'] = String(active);
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, data };
}

async function balance(itemId, warehouseId) {
  const res = await call('GET', `/inventory/balances?warehouseId=${warehouseId}`);
  const rows = res.data?.items ?? res.data ?? [];
  const row = Array.isArray(rows) ? rows.find((r) => Number(r.itemId) === Number(itemId)) : null;
  if (process.env.PROBE_VERBOSE) {
    console.log('    balances payload:', JSON.stringify(res.data).slice(0, 400));
  }
  return row ? Number(row.onHandQty ?? row.quantity ?? row.qty ?? row.balance ?? row.onHand ?? 0) : 0;
}

(async () => {
  const login = await call('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.data.accessToken;
  branchId = login.data.activeBranchId;
  console.log('login ok, branch', branchId);

  const warehouses = await call('GET', '/catalog/warehouses');
  const warehouseId = warehouses.data[0].warehouseId;
  console.log('warehouse', warehouseId);

  const units = await call('GET', '/catalog/units');
  const PCS = units.data.find((u) => u.code === 'PCS').unitId;

  const stamp = Date.now().toString().slice(-5);
  const supplier = await call('POST', '/parties', {
    name: `مورد الفحص ${stamp}`, partyType: 2, phone: '01000000001', address: 'القاهرة',
  });
  const supplierId = supplier.data.partyId;

  const item = await call('POST', '/items', {
    code: `PROBE-${stamp}`, name: 'صنف الفحص', baseUnitId: PCS, costPrice: 10, sellPrice: 15, vatPct: 14,
  });
  if (!item.ok) throw new Error(`item failed: ${JSON.stringify(item.data)}`);
  const itemId = item.data.itemId;
  console.log('item', itemId, 'balance now', await balance(itemId, warehouseId));

  // --- 1) purchase invoice -------------------------------------------- //
  const purchase = await call('POST', '/sales/invoices', {
    invoiceType: 2, branchId, warehouseId, partyId: supplierId,
    paymentType: 2, invoiceDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId, unitId: PCS, quantity: 10, unitPrice: 10, discountPct: 0, taxPct: 14 }],
  });
  console.log('purchase invoice:', purchase.status, JSON.stringify(purchase.data).slice(0, 160));
  console.log('  balance after purchase invoice:', await balance(itemId, warehouseId));

  // --- 2) purchase order → GRN --------------------------------------- //
  const order = await call('POST', '/orders', {
    orderType: 2, partyId: supplierId, warehouseId,
    expectedDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId, unitId: PCS, quantity: 20, unitPrice: 10, taxPct: 14 }],
  });
  console.log('purchase order:', order.status, JSON.stringify(order.data).slice(0, 200));
  if (order.ok) {
    const orderId = order.data.orderId ?? order.data.order_id;
    const confirm = await call('POST', `/orders/${orderId}/status`, { status: 2 });
    console.log('  confirm:', confirm.status, JSON.stringify(confirm.data).slice(0, 160));
    const detail = await call('GET', `/orders/${orderId}`);
    console.log('  order line:', JSON.stringify(detail.data?.lines?.[0] ?? {}));
    const orderLineId = detail.data?.lines?.[0]?.orderLineId ?? detail.data?.lines?.[0]?.lineId
      ?? detail.data?.lines?.[0]?.id;
    const receipt = await call('POST', '/purchases/receipts', {
      orderId, warehouseId, receivedBy: login.data.user?.userId ?? 1, inspectedBy: login.data.user?.userId ?? 1,
      receiptDate: new Date().toISOString().slice(0, 10),
      lines: [{ orderLineId, acceptedQty: 20 }],
    });
    console.log('  GRN:', receipt.status, JSON.stringify(receipt.data).slice(0, 200));
    console.log('  balance after GRN:', await balance(itemId, warehouseId));

    // --- 2b) bill the GRN (purchase invoice linked to the receipt) ------ //
    const receiptDetail = await call('GET', `/purchases/receipts/${receipt.data.receiptId}`);
    const receiptLines = receiptDetail.data?.lines ?? receiptDetail.data?.receiptLines ?? [];
    console.log('  receipt lines:', JSON.stringify(receiptLines).slice(0, 300));
    const links = receiptLines.map((l) => ({
      receiptLineId: l.receiptLineId ?? l.lineId ?? l.id,
      qty: Number(l.acceptedQty ?? l.receivedQty ?? 0),
    }));
    const bill = await call('POST', '/sales/invoices', {
      invoiceType: 2, branchId, warehouseId, partyId: supplierId,
      paymentType: 2, invoiceDate: new Date().toISOString().slice(0, 10),
      receiptLinks: links,
      lines: [{ itemId, unitId: PCS, quantity: 20, unitPrice: 10, discountPct: 0, taxPct: 14 }],
    });
    console.log('  bill (purchase invoice):', bill.status, JSON.stringify(bill.data).slice(0, 200));
    console.log('  balance after bill:', await balance(itemId, warehouseId));
  }

  // --- 3) a service item must not move stock --------------------------- //
  const serviceItem = await call('POST', '/items', {
    code: `PROBE-SVC-${stamp}`, name: 'خدمة الفحص', baseUnitId: PCS,
    costPrice: 0, sellPrice: 100, vatPct: 14, isService: true,
  });
  if (!serviceItem.ok) throw new Error(`service item failed: ${JSON.stringify(serviceItem.data)}`);
  const serviceId = serviceItem.data.itemId;
  const sale = await call('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: null,
    paymentType: 1, cashAccountId: (await call('GET', '/treasury/accounts')).data[0].cashAccountId,
    paidAmount: 114, invoiceDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId: serviceId, unitId: PCS, quantity: 2, unitPrice: 100, discountPct: 0, taxPct: 14 }],
  });
  console.log('  service sale:', sale.status, JSON.stringify(sale.data).slice(0, 140));
  console.log('  service balance (must stay 0):', await balance(serviceId, warehouseId));

  // --- 3) stock operation --------------------------------------------- //
  const op = await call('POST', '/inventory/operations', {
    operationType: 1, warehouseId, reason: 'رصيد افتتاحي للتجربة',
    lines: [{ itemId, unitId: PCS, quantity: 5, unitCost: 10 }],
  });
  console.log('stock operation:', op.status, JSON.stringify(op.data).slice(0, 200));
  console.log('  balance after operation:', await balance(itemId, warehouseId));
})().catch((error) => {
  console.error('❌', error?.message ?? error);
  process.exitCode = 1;
});
