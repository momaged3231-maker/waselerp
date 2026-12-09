/*
 * Trial-company demo engine.
 *
 *   API_BASE=https://waselerp.vercel.app/api node tools/demo-tenants.js
 *   ONLY=cafe node tools/demo-tenants.js        # one profile
 *   DEMO_DAYS=14 node tools/demo-tenants.js     # shorter history
 *
 * Every company is created through the real public registration endpoint,
 * then filled through the real API: branches, warehouses, treasury, catalog,
 * customers, purchase receipts (GRN — the path that actually adds stock),
 * a month of sales, and a few business-specific documents.
 */
/* eslint-disable no-console */

const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@1234';
const DAYS = Number(process.env.DEMO_DAYS ?? 30);
const PROFILES = [
  ...require('./demo-profiles-a'),
  ...require('./demo-profiles-b'),
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let seed = 20261209;
function reseed(offset) { seed = (20261209 + offset * 7919) >>> 0; }
function random() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
const pick = (list) => list[Math.floor(random() * list.length)];
const between = (min, max) => Math.floor(random() * (max - min + 1)) + min;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
function daysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

async function http(method, path, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.token) headers.Authorization = `Bearer ${ctx.token}`;
  if (ctx.branchId) headers['x-branch-id'] = String(ctx.branchId);
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = typeof data === 'string' ? data : (data?.message ?? JSON.stringify(data));
    throw new Error(`${method} ${path} → ${response.status}: ${message}`);
  }
  return data;
}

async function registerCompany(profile) {
  const payload = {
    companyName: profile.companyName,
    ownerName: profile.ownerName,
    userName: 'admin',
    password: PASSWORD,
    phone: profile.phone,
    email: `${profile.key}@demo.wasel.local`,
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`${BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (response.status === 429) {
      console.log('   … فرملة التسجيل نشطة — انتظار دقيقة قبل إعادة المحاولة');
      await sleep(65_000);
      continue;
    }
    if (!response.ok) throw new Error(`register → ${response.status}: ${JSON.stringify(data)}`);
    return data;
  }
  throw new Error('تعذر التسجيل: فرملة التسجيل نشطة — أعد المحاولة لاحقًا');
}

/** A purchase order → confirm → GRN (this is what adds stock) → purchase invoice. */
async function receiveStock(ctx, branch, warehouseId, supplierId, needs, daysAgoValue, bank) {
  const lines = needs.map(({ item, quantity }) => ({
    itemId: item.itemId, unitId: item.baseUnitId,
    quantity: Math.max(1, Math.ceil(quantity)),
    unitPrice: item.costPrice, discountPct: 0, taxPct: item.vatPct,
  }));
  if (!lines.length) return;
  const scoped = { ...ctx, branchId: branch.branchId };
  if (process.env.DEMO_DEBUG) {
    console.log(`   [debug] GRN branch=${branch.branchId} warehouse=${warehouseId} bank=${bank?.cashAccountId} items=${lines.length}`);
  }

  const order = await http('POST', '/orders', {
    orderType: 2, partyId: supplierId, warehouseId,
    expectedDate: daysAgo(daysAgoValue), notes: 'توريد بضاعة — بيانات الديمو', lines,
  }, scoped);
  const orderId = order.orderId ?? order.order_id;
  await http('POST', `/orders/${orderId}/status`, { status: 2 }, scoped);
  const detail = await http('GET', `/orders/${orderId}`, null, scoped);
  const receipt = await http('POST', '/purchases/receipts', {
    orderId, warehouseId, receivedBy: ctx.userId, inspectedBy: ctx.userId,
    receiptDate: daysAgo(daysAgoValue),
    lines: (detail.lines ?? []).map((line) => ({
      orderLineId: line.lineId ?? line.orderLineId,
      acceptedQty: Number(line.quantity),
    })),
    clientRequestId: `demo-grn-${ctx.companyCode}-${branch.branchId}-${daysAgoValue}`,
  }, scoped);
  const receiptDetail = await http('GET', `/purchases/receipts/${receipt.receiptId}`, null, scoped);
  const receiptLinks = (receiptDetail.lines ?? []).map((line) => ({
    receiptLineId: line.lineId ?? line.receiptLineId,
    qty: Number(line.acceptedQty ?? line.receivedQty ?? 0),
  }));
  // A cash account must belong to the invoice's branch. If this branch has no
  // bank of its own, leave the purchase invoice on credit instead.
  const branchBank = bank && Number(bank.branchId) === Number(branch.branchId) ? bank : null;
  await http('POST', '/sales/invoices', {
    invoiceType: 2, branchId: branch.branchId, warehouseId, partyId: supplierId,
    paymentType: branchBank ? 3 : 2,
    paidAmount: branchBank
      ? round2(lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0) * 0.5)
      : 0,
    cashAccountId: branchBank?.cashAccountId,
    invoiceDate: daysAgo(daysAgoValue), receiptLinks,
    lines: lines.map(({ itemId, unitId, quantity, unitPrice, taxPct }) => ({
      itemId, unitId, quantity, unitPrice, discountPct: 0, taxPct,
    })),
    notes: 'فاتورة توريد — بيانات الديمو',
  }, scoped);
}

async function seedCompany(profile) {
  console.log(`\n=== ${profile.companyName} ===`);
  const session = await registerCompany(profile);
  const ctx = {
    token: session.accessToken, branchId: session.activeBranchId,
    userId: session.user.userId, companyCode: session.companyCode, profile,
    http, pick, between, round2, daysAgo, password: PASSWORD,
  };
  console.log(`   كود الشركة: ${session.companyCode}`);

  // branches
  const branchRows = await http('GET', '/catalog/branches', null, ctx);
  const branches = [];
  for (const spec of profile.branches) {
    if (spec.code === 'MAIN') {
      const current = branchRows.find((b) => b.code === 'MAIN') ?? branchRows[0];
      await http('PUT', `/admin/branches/${current.branchId}`, {
        code: 'MAIN', name: spec.name, address: spec.address, phone: spec.phone,
        city: spec.city, isActive: true,
      }, { ...ctx, branchId: current.branchId });
      branches.push({ ...current, ...spec });
    } else {
      const created = await http('POST', '/admin/branches', {
        code: spec.code, name: spec.name, address: spec.address, phone: spec.phone, city: spec.city,
      }, { ...ctx, branchId: branches[0]?.branchId ?? session.activeBranchId });
      branches.push({ ...created, ...spec });
    }
  }
  ctx.branches = branches;
  ctx.branchId = branches[0].branchId;

  // warehouses
  const warehouseRows = await http('GET', '/catalog/warehouses', null, ctx);
  const warehouses = [];
  for (const branch of branches) {
    const existing = warehouseRows.find((w) => Number(w.branchId) === Number(branch.branchId));
    if (existing) { warehouses.push(existing); continue; }
    const created = await http('POST', '/catalog/warehouses', {
      branchId: branch.branchId, code: `WH-${branch.code}`,
      name: `مخزن ${branch.name}`, isDefault: true, isActive: true,
    }, { ...ctx, branchId: branch.branchId });
    warehouses.push({ ...created, branchId: branch.branchId });
  }
  ctx.warehouses = warehouses;

  // treasury
  const accounts = await http('GET', '/treasury/accounts', null, ctx);
  const drawer = accounts.find((a) => Number(a.type) === 1) ?? accounts[0];
  await http('PUT', `/treasury/accounts/${drawer.cashAccountId}`, {
    name: `خزينة ${branches[0].name}`, type: 1, isActive: true,
  }, { ...ctx, branchId: branches[0].branchId });
  const allAccounts = [{ ...drawer, branchId: branches[0].branchId }];
  for (const spec of profile.accounts ?? []) {
    const branch = branches[spec.branch ?? 0];
    const created = await http('POST', '/treasury/accounts', {
      name: spec.name, type: spec.type, bankName: spec.bankName,
      accountNo: spec.accountNo, openingBalance: spec.openingBalance ?? 0,
    }, { ...ctx, branchId: branch.branchId });
    // POST returns only { cashAccountId } — keep the kind and branch we asked
    // for so the payment helpers can choose an account of the right branch.
    allAccounts.push({ ...spec, ...created, branchId: branch.branchId });
  }
  ctx.drawer = allAccounts[0];
  ctx.bank = allAccounts.find((a) => Number(a.type) === 2) ?? allAccounts[0];
  ctx.accounts = allAccounts;
  const drawerFor = (b) => allAccounts.find((a) => Number(a.type) === 1
    && Number(a.branchId) === Number(branches[b].branchId))?.cashAccountId ?? drawer.cashAccountId;
  const bankFor = (b) => allAccounts.find((a) => Number(a.type) === 2
    && Number(a.branchId) === Number(branches[b].branchId)) ?? ctx.bank;
  const cardFor = (b) => allAccounts.find((a) => Number(a.type) === 3
    && Number(a.branchId) === Number(branches[b].branchId));

  // categories + items
  const units = await http('GET', '/catalog/units', null, ctx);
  const unitId = (code) => units.find((u) => u.code === code)?.unitId ?? units[0].unitId;
  const categories = {};
  for (const name of profile.categories) {
    const created = await http('POST', '/catalog/categories', { name, parentId: null }, ctx);
    categories[name] = created.categoryId;
  }
  const created = [];
  for (const [code, name, cat, unit, cost, sell, vat, opts = {}] of profile.items) {
    const saved = await http('POST', '/items', {
      code, name, categoryId: categories[cat], baseUnitId: unitId(unit),
      costPrice: cost, sellPrice: sell, vatPct: vat, reorderPoint: 5,
      minPrice: cost, isActive: true, isService: !!opts.service, isGrouped: false,
    }, { ...ctx, branchId: branches[opts.branch ?? 0].branchId });
    const row = {
      itemId: saved.itemId, code, name, categoryId: categories[cat],
      baseUnitId: unitId(unit), costPrice: cost, sellPrice: sell, vatPct: vat,
      service: !!opts.service, grouped: opts.grouped,
      branch: opts.branch ?? 0, units: [[unit, 1, sell]],
    };
    if (opts.units?.length) {
      await http('POST', `/items/${saved.itemId}/units`, {
        units: opts.units.map(([code2, factor, price]) => ({
          unitId: unitId(code2), factor, sellPrice: price,
          buyPrice: round2(cost * factor), isDefault: false,
        })),
      }, ctx);
      row.units.push(...opts.units);
    }
    created.push(row);
  }
  ctx.created = created;
  ctx.byCode = Object.fromEntries(created.map((item) => [item.code, item]));

  // parties
  const customers = [];
  for (const [name, phone, address, creditLimit] of profile.customers) {
    const party = await http('POST', '/parties', {
      name, partyType: 1, phone, address, creditLimit, isActive: true,
    }, ctx);
    customers.push({ ...party, name, phone });
  }
  const suppliers = [];
  for (const [name, phone, address, creditLimit] of profile.suppliers) {
    const party = await http('POST', '/parties', {
      name, partyType: 2, phone, address, creditLimit, isActive: true,
    }, ctx);
    suppliers.push({ ...party, name, phone });
  }
  ctx.customers = customers;
  ctx.suppliers = suppliers;

  // staff — users with real roles + HR employees
  const roles = await http('GET', '/admin/roles', null, ctx);
  const roleIdFor = (needle) => roles.find((r) => String(r.name ?? '').includes(needle))?.roleId;
  ctx.staffByUser = {};
  for (const spec of profile.staff ?? []) {
    const branch = branches[spec.branch ?? 0];
    const roleIds = [roleIdFor(spec.role), roleIdFor('مدير')].filter(Boolean);
    const user = await http('POST', '/admin/users', {
      userName: spec.userName, fullName: spec.fullName, password: PASSWORD,
      isActive: true, email: `${spec.userName}@demo.local`, phone: '01000000000',
      defaultBranchId: branch.branchId, isCashier: !!spec.cashier,
      isSalesRep: !!spec.rep, maxDiscountPct: 10, roleIds,
    }, { ...ctx, branchId: branches[0].branchId });
    ctx.staffByUser[spec.userName] = { ...user, userName: spec.userName };
    const departments = await http('GET', '/hr/departments', null, { ...ctx, branchId: branch.branchId });
    let dept = departments.find((d) => d.name === spec.dept);
    if (!dept) dept = await http('POST', '/hr/departments', { name: spec.dept }, { ...ctx, branchId: branch.branchId });
    await http('POST', '/hr/employees', {
      name: spec.fullName, jobTitle: spec.jobTitle, departmentId: dept.departmentId,
      phone: '01000000000', mobile: '01000000000', nationalId: null,
    }, { ...ctx, branchId: branch.branchId }).catch(() => undefined);
  }

  // sales plan — grouped items are a BOM demo and are not sold
  const pools = branches.map((_, i) => created.filter((item) => item.branch === i && !item.grouped));
  const salesPlan = [];
  for (let day = DAYS - 1; day >= 0; day -= 1) {
    for (let b = 0; b < branches.length; b += 1) {
      if (random() < 0.18) continue;
      const pool = pools[b].length ? pools[b] : created.filter((i) => !i.grouped);
      const lines = [];
      for (let l = 0; l < between(1, 4); l += 1) {
        const item = pick(pool);
        const big = item.units.length > 1 && random() > 0.78;
        const [unitCode, factor, price] = big ? item.units[1] : item.units[0];
        lines.push({
          item, unitId: unitId(unitCode), factor,
          quantity: item.service ? between(1, 3) : between(1, 5),
          unitPrice: price, discountPct: random() > 0.85 ? 5 : 0, taxPct: item.vatPct,
        });
      }
      const gross = lines.reduce((s, l) => s + l.quantity * l.unitPrice * (1 - l.discountPct / 100), 0);
      const tax = lines.reduce((s, l) => s + l.quantity * l.unitPrice * (1 - l.discountPct / 100) * (l.taxPct / 100), 0);
      const total = round2(gross + tax);
      const roll = random();
      const card = cardFor(b);
      const bank = bankFor(b);
      const nonCash = card?.cashAccountId ?? (Number(bank?.branchId) === Number(branches[b].branchId)
        ? bank.cashAccountId : null);
      let paymentType = 1;
      let paidAmount = total;
      let payments = [];
      if (roll < 0.55 || !nonCash) {
        payments = [{ method: 1, amount: total, cashAccountId: drawerFor(b) }];
      } else if (roll < 0.72) {
        const cashPart = round2(total * 0.4);
        payments = [
          { method: 1, amount: cashPart, cashAccountId: drawerFor(b) },
          { method: 2, amount: round2(total - cashPart), cashAccountId: nonCash },
        ];
        paymentType = 3;
      } else if (roll < 0.88) {
        paymentType = 2;
        paidAmount = 0;
      } else {
        const cashPart = round2(total * 0.5);
        payments = [
          { method: 1, amount: cashPart, cashAccountId: drawerFor(b) },
          { method: 2, amount: round2(total - cashPart), cashAccountId: nonCash },
        ];
        paidAmount = cashPart;
        paymentType = 3;
      }
      salesPlan.push({
        branch: branches[b], warehouseId: warehouses[b].warehouseId,
        party: pick(customers), lines, total, paymentType, paidAmount, payments, day, b,
      });
    }
  }

  // stock the shelves with GRNs — every stocked item gets an opening quantity
  // (maintenance tickets and table orders consume parts the sales plan may not)
  for (let b = 0; b < branches.length; b += 1) {
    const needed = new Map();
    for (const item of created.filter((i) => i.branch === b && !i.service && !i.grouped)) {
      needed.set(item.itemId, 6);
    }
    for (const sale of salesPlan.filter((s) => s.b === b)) {
      for (const line of sale.lines) {
        if (line.item.service) continue;
        needed.set(line.item.itemId, (needed.get(line.item.itemId) ?? 0) + line.quantity * line.factor);
      }
    }
    const items = [...needed.entries()].map(([itemId, quantity]) => ({
      item: created.find((i) => i.itemId === itemId),
      quantity: Math.ceil(quantity * 1.4) + 5,
    })).filter((row) => row.item);
    if (items.length) {
      await receiveStock(ctx, branches[b], warehouses[b].warehouseId,
        suppliers[0].partyId, items, DAYS - 2, bankFor(b));
    }
  }

  // execute the sales
  for (const sale of salesPlan) {
    await http('POST', '/sales/invoices', {
      invoiceType: 1, branchId: sale.branch.branchId, warehouseId: sale.warehouseId,
      partyId: sale.party.partyId, paymentType: sale.paymentType,
      cashAccountId: drawerFor(sale.b), paidAmount: round2(sale.paidAmount),
      payments: sale.payments.length ? sale.payments : undefined,
      invoiceDate: daysAgo(sale.day),
      // The demo deliberately generates many credit sales; if one exceeds a
      // customer's limit, the API requires a reason (the admin has the
      // override permission). Harmless on invoices that stay within the limit.
      creditOverrideReason: 'بيانات عرض — تجاوز افتراضي لحد الائتمان',
      lines: sale.lines.map((l) => ({
        itemId: l.item.itemId, unitId: l.unitId, factor: l.factor,
        quantity: l.quantity, unitPrice: l.unitPrice,
        discountPct: l.discountPct, taxPct: l.taxPct,
      })),
      notes: '',
    }, { ...ctx, branchId: sale.branch.branchId });
  }

  if (profile.extra) await profile.extra(ctx);

  await http('PUT', '/admin/settings', {
    CompanyName: profile.companyName, CompanyPhone: profile.phone,
    CompanyAddress: profile.address, InvoiceFooter: profile.footer,
  }, ctx);

  console.log(`   ✓ ${branches.length} فرع · ${created.length} صنف · ${customers.length} عميل · ${salesPlan.length} فاتورة`);
  return {
    name: profile.companyName, code: session.companyCode,
    items: created.length, invoices: salesPlan.length,
  };
}

(async () => {
  const only = process.env.ONLY?.trim();
  const selected = only ? PROFILES.filter((p) => p.key === only || p.companyName.includes(only)) : PROFILES;
  if (!selected.length) throw new Error(`لا يوجد ملف ديمو باسم «${only}»`);
  const results = [];
  for (const profile of selected) results.push(await seedCompany(profile));

  // Handover file for the owner and for tools/demo-verify.js.
  const file = require('path').join(__dirname, 'demo-companies.json');
  require('fs').writeFileSync(file, JSON.stringify({
    generatedAt: new Date().toISOString(), base: BASE, password: PASSWORD, results,
  }, null, 2), 'utf8');
  console.log(`\n   حُفظ ملخص الشركات في tools/demo-companies.json`);

  console.log('\n════════════════════════════════════════════════════════════');
  console.log('  الشركات التجريبية — الدخول: admin / Demo@1234 + كود الشركة');
  console.log('════════════════════════════════════════════════════════════');
  for (const row of results) {
    console.log(`  ${row.name}\n     الكود: ${row.code}   (${row.items} صنف · ${row.invoices} فاتورة)`);
  }
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
