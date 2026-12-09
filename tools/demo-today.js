/*
 * Keeps the demo dashboards alive: for every demo company and every branch,
 * ensures at least two sales invoices dated TODAY. Idempotent — re-running on
 * the same day adds nothing.
 *
 *   API_BASE=https://waselerp.vercel.app/api node tools/demo-today.js
 */
/* eslint-disable no-console */

const fs = require('fs');
const path = require('path');
const summary = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-companies.json'), 'utf8'));
const BASE = process.env.API_BASE ?? summary.base ?? 'http://localhost:4000/api';
const PASSWORD = process.env.DEMO_PASSWORD ?? summary.password ?? 'Demo@1234';
const TODAY = new Date().toISOString().slice(0, 10);

async function call(method, endpoint, body, token, branchId) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${endpoint}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) throw new Error(`${method} ${endpoint} → ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

async function refresh(row) {
  const login = await call('POST', '/auth/login', {
    userName: 'admin', password: PASSWORD, companyCode: row.code,
  });
  const branches = login.branches ?? [];
  let added = 0;
  for (const branch of branches) {
    const ctx = { token: login.accessToken, branchId: branch.branchId };
    const invoices = await call('GET', '/sales/invoices?pageSize=100', null, ctx.token, ctx.branchId);
    const todayCount = (invoices.items ?? invoices ?? []).filter(
      (inv) => String(inv.invoiceDate ?? '').slice(0, 10) === TODAY,
    ).length;
    if (todayCount >= 2) continue;

    const items = await call('GET', '/items?pageSize=200', null, ctx.token, ctx.branchId);
    const pool = (items.items ?? items ?? []).filter((i) => Number(i.sellPrice) > 0);
    const parties = await call('GET', '/parties?type=1&pageSize=20', null, ctx.token, ctx.branchId);
    const customers = parties.items ?? parties ?? [];
    const accounts = await call('GET', '/treasury/accounts', null, ctx.token, ctx.branchId);
    const drawer = accounts.find((a) => Number(a.type) === 1);
    if (!pool.length || !drawer) throw new Error(`لا توجد أصناف أو خزينة في ${branch.name}`);

    for (let n = todayCount; n < 2; n += 1) {
      const chosen = [pool[n % pool.length], pool[(n + 3) % pool.length]].filter(Boolean);
      const lines = chosen.map((item) => ({
        itemId: item.itemId,
        unitId: item.baseUnitId,
        quantity: 1,
        unitPrice: Number(item.sellPrice),
        discountPct: 0,
        taxPct: Number(item.vatPct ?? 14),
      }));
      await call('POST', '/sales/invoices', {
        invoiceType: 1, branchId: branch.branchId,
        warehouseId: (await call('GET', '/catalog/warehouses', null, ctx.token, ctx.branchId))[0]?.warehouseId,
        partyId: customers[0]?.partyId ?? null,
        paymentType: 1, cashAccountId: drawer.cashAccountId,
        paidAmount: lines.reduce((s, l) => s + l.quantity * l.unitPrice * 1.14, 0),
        invoiceDate: TODAY, lines,
        notes: 'حركة يومية — بيانات عرض',
        creditOverrideReason: 'بيانات عرض',
      }, ctx.token, ctx.branchId);
      added += 1;
    }
  }
  console.log(`✅ ${row.name} (${row.code}) — ${added} فاتورة اليوم`);
}

(async () => {
  for (const row of summary.results) await refresh(row);
  console.log(`\nتم التأكد من نشاط اليوم (${TODAY}) لكل الشركات التجريبية.`);
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
