/**
 * Batch 2 / B2.2 — TD-46 flag, TD-55 trust proxy, TD-62 backpost ip (+ TD-63 doc).
 */
const path = require('path');
const fs = require('fs');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4102/api';
const PORT = Number(process.env.PGPORT ?? 5700);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b, headers = {}) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId), ...headers }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // B2.2-01 — default false, then enforced
  const seed = (await db.query("SELECT setting_value FROM app_settings WHERE setting_key='enforce_client_request_id'")).rows[0];
  const item = (await api('POST', '/items', { code: `B22-${Date.now()}`, name: 'B22 item', baseUnitId: 1, costPrice: 10, sellPrice: 10 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B22 stock', lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 50, unitCost: 10 }] });
  const payload = { invoiceType: 1, branchId, warehouseId: 1, paymentType: 1, paidAmount: 0, lines: [{ itemId: item, unitId: 1, quantity: 1, unitPrice: 10 }] };
  const before = await api('POST', '/sales/invoices', payload);
  await db.query("UPDATE app_settings SET setting_value='true' WHERE setting_key='enforce_client_request_id'");
  const blocked = await api('POST', '/sales/invoices', payload);
  const blockedVoucher = await api('POST', '/accounting/vouchers', { voucherType: 1, amount: 10 });
  await db.query("UPDATE app_settings SET setting_value='false' WHERE setting_key='enforce_client_request_id'");
  const after = await api('POST', '/sales/invoices', payload);
  check('B2.2-01 enforce flag', seed?.setting_value === 'false' && before.status === 201 && blocked.status === 400
    && blocked.body.message === 'clientRequestId مطلوب' && blockedVoucher.status === 400 && after.status === 201,
    JSON.stringify({ seed, before: before.status, blocked: blocked.status, msg: blocked.body.message, voucher: blockedVoucher.status, after: after.status }));

  // B2.2-03 — documentation
  const doc = path.join(__dirname, '..', 'docs', 'AUDIT-RULES.md');
  const text = fs.existsSync(doc) ? fs.readFileSync(doc, 'utf8') : '';
  check('B2.2-03 AUDIT-RULES.md', text.includes('backup.*') && text.includes('catalog/items.*') && text.includes('Enforcement'), `bytes=${text.length}`);

  // B2.2-04 — period.backpost audit carries the caller ip
  const p = (await api('POST', '/accounting/periods', { name: `B22 ${Date.now()}`, startDate: '2026-03-01', endDate: '2026-03-31' })).body;
  await api('POST', `/accounting/periods/${p.periodId}/manual-lock`, { reason: 'B22 backpost test' });
  const acc1 = (await db.query("SELECT account_id FROM gl_accounts WHERE code='1101'")).rows[0].account_id;
  const acc2 = (await db.query("SELECT account_id FROM gl_accounts WHERE code='4104'")).rows[0].account_id;
  const j = await api('POST', '/accounting/journals', {
    journalDate: '2026-03-15', description: 'B22 backpost', sourceType: 'manual', backpostReason: 'اختبار تتبع IP',
    lines: [{ accountId: acc1, debit: 10, credit: 0 }, { accountId: acc2, debit: 0, credit: 10 }],
  }, { 'X-Forwarded-For': '203.0.113.9' });
  const audit = (await db.query("SELECT ip_address, details FROM activity_log WHERE action='period.backpost' ORDER BY activity_log_id DESC LIMIT 1")).rows[0];
  const forwarded = (await db.query("SELECT ip_address FROM activity_log WHERE action='gl.journal.create' ORDER BY activity_log_id DESC LIMIT 1")).rows[0];
  check('B2.2-04 period.backpost ip not null', j.status === 201 && audit?.ip_address === '203.0.113.9', JSON.stringify({ j: j.status, body: j.body, audit }));
  check('B2.2-02 trust proxy X-Forwarded-For', forwarded?.ip_address === '203.0.113.9', JSON.stringify(forwarded));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
