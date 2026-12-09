/*
 * Proves the demo companies really hold data and stay isolated.
 *
 *   node tools/demo-verify.js                       # uses tools/demo-companies.json
 *   API_BASE=… node tools/demo-verify.js
 *
 * For every company: login by code (positive) + a wrong code (negative),
 * items / customers / invoices exist, stock is never negative, and no company
 * sees another company's item code.
 */
/* eslint-disable no-console */

const fs = require('fs');
const path = require('path');

const summaryFile = path.join(__dirname, 'demo-companies.json');
const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
const BASE = process.env.API_BASE ?? summary.base ?? 'http://localhost:4000/api';
const PASSWORD = process.env.DEMO_PASSWORD ?? summary.password ?? 'Demo@1234';

let passed = 0;
let failed = 0;
function check(name, ok, extra = '') {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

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
  return { status: response.status, data };
}

(async () => {
  for (const row of summary.results) {
    console.log(`\n=== ${row.name} (${row.code}) ===`);
    const login = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: row.code,
    });
    check('الدخول بكود الشركة', login.status === 201, String(login.status));
    if (login.status !== 201) continue;
    const token = login.data.accessToken;
    const branchId = login.data.activeBranchId;

    const wrong = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: 'ZZZZZZ',
    });
    check('كود خاطئ مرفوض', wrong.status === 401, String(wrong.status));

    const items = await call('GET', '/items?pageSize=200', null, token, branchId);
    const itemRows = items.data?.items ?? items.data ?? [];
    check('الأصناف موجودة', itemRows.length >= row.items, `${itemRows.length}/${row.items}`);

    const invoices = await call('GET', '/sales/invoices?pageSize=200', null, token, branchId);
    const invoiceRows = invoices.data?.items ?? invoices.data ?? [];
    check('الفواتير موجودة', invoiceRows.length >= row.invoices, `${invoiceRows.length}/${row.invoices}`);

    const balances = await call('GET', '/inventory/balances', null, token, branchId);
    const stockRows = balances.data?.items ?? balances.data ?? [];
    const negatives = stockRows.filter((s) => Number(s.onHandQty ?? 0) < -0.0001);
    check('لا أرصدة مخزون سالبة', negatives.length === 0,
      negatives.length ? negatives.slice(0, 3).map((n) => `${n.code}=${n.onHandQty}`).join(', ') : `${stockRows.length} أصناف`);

    const customers = await call('GET', '/parties?type=1&pageSize=100', null, token, branchId);
    const customerRows = customers.data?.items ?? customers.data ?? [];
    check('العملاء موجودون', customerRows.length >= 5, `${customerRows.length}`);
  }

  // Isolation: an item code that belongs to one company must be invisible to
  // every other company.
  if (summary.results.length > 1) {
    const first = summary.results[0];
    const a = await call('POST', '/auth/login', {
      userName: 'admin', password: PASSWORD, companyCode: first.code,
    });
    if (a.status === 201) {
      const items = await call('GET', '/items?pageSize=1', null, a.data.accessToken, a.data.activeBranchId);
      const code = (items.data?.items ?? items.data ?? [])[0]?.code;
      if (code) {
        let leaked = 0;
        for (const row of summary.results.slice(1)) {
          const login = await call('POST', '/auth/login', {
            userName: 'admin', password: PASSWORD, companyCode: row.code,
          });
          if (login.status !== 201) continue;
          const found = await call('GET', `/items?search=${encodeURIComponent(code)}`,
            null, login.data.accessToken, login.data.activeBranchId);
          const rows = found.data?.items ?? found.data ?? [];
          if (rows.some((i) => i.code === code)) leaked += 1;
        }
        check('العزل: لا شركة ترى أصناف شركة أخرى', leaked === 0, `${leaked} تسريب`);
      }
    }
  }

  console.log(`\n${failed ? `❌ ${failed}/${passed + failed} فحصًا فاشلًا` : `✅ ${passed}/${passed} فحصًا ناجحًا`}`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
