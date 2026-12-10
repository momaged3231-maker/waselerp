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
