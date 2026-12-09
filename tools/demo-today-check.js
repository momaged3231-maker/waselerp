/* Checks how many demo invoices fall on the dashboard's "today". */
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
    const res = await fetch(`${BASE}/sales/invoices?pageSize=200`, {
      headers: { Authorization: `Bearer ${login.accessToken}`, 'x-branch-id': String(login.activeBranchId) },
    }).then((r) => r.json());
    const today = new Date().toISOString().slice(0, 10);
    const rows = res.items ?? res;
    const byDate = {};
    for (const inv of rows) {
      const d = String(inv.invoiceDate ?? '').slice(0, 10);
      byDate[d] = (byDate[d] ?? 0) + 1;
    }
    console.log(`${row.code} ${row.name}: today(${today})=${byDate[today] ?? 0}  dates=${Object.keys(byDate).sort().slice(-4).join(',')}`);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
