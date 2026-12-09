/* Compares the dashboard API to the demo invoices for every company. */
const fs = require('fs');
const path = require('path');
const summary = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-companies.json'), 'utf8'));
const BASE = process.env.API_BASE ?? summary.base;

(async () => {
  for (const row of summary.results) {
    const login = await fetch(`${BASE}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: 'admin', password: summary.password, companyCode: row.code }),
    }).then((r) => r.json());
    const h = { Authorization: `Bearer ${login.accessToken}`, 'x-branch-id': String(login.activeBranchId) };
    const d = await fetch(`${BASE}/reports/dashboard`, { headers: h }).then((r) => r.json());
    console.log(`${row.code}: sales=${d.todaySales} profit=${d.todayProfit} invoices=${d.todayInvoices} cash=${d.cashBalance} inventory=${d.inventoryValue} receivables=${d.receivables}`);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
