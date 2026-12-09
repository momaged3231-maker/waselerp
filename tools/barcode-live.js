/*
 * Live multi-barcode verification against a deployed API — adds a secondary
 * barcode to one item, proves the lookup resolves it, then restores the item.
 *
 *   API_BASE=… COMPANY_CODE=… node tools/barcode-live.js
 */
const BASE = process.env.API_BASE ?? 'https://waselerp.vercel.app/api';
const CODE = process.env.COMPANY_CODE ?? 'B6PWBC';
const USER = process.env.E2E_ADMIN_USER ?? 'admin';
const PASSWORD = process.env.E2E_DEMO_PASSWORD ?? 'Demo@1234';
const ALIAS = process.env.LIVE_ALIAS ?? `62${Date.now().toString().slice(-11)}`;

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

(async () => {
  const login = await call('POST', '/auth/login', { userName: USER, password: PASSWORD, companyCode: CODE });
  check('الدخول', login.ok && login.data?.accessToken, String(login.status));
  const token = login.data.accessToken;
  const branchId = login.data.activeBranchId;

  const items = await call('GET', '/items?pageSize=100', undefined, token, branchId);
  const item = (items.data?.items ?? []).find((i) => i.code === 'WC-CAP') ?? (items.data?.items ?? [])[0];
  check('يوجد صنف ديمو للفحص', !!item, item?.code);
  if (!item) throw new Error('no item');

  const detail = await call('GET', `/items/${item.itemId}`, undefined, token, branchId);
  const originalBarcodes = detail.data?.barcodes ?? (detail.data?.barcode ? [detail.data.barcode] : []);
  const withAlias = [...new Set([...originalBarcodes, ALIAS])];

  const updated = await call('PUT', `/items/${item.itemId}`, {
    ...detail.data, barcode: withAlias[0] ?? null, barcodes: withAlias,
  }, token, branchId);
  check('إضافة باركود ثانٍ عبر الـAPI', updated.ok, String(updated.status));

  const after = await call('GET', `/items/${item.itemId}`, undefined, token, branchId);
  check('الباركود الثانٍ محفوظ', (after.data?.barcodes ?? []).includes(ALIAS),
    JSON.stringify(after.data?.barcodes));

  const found = await call('GET', `/items/lookup?code=${encodeURIComponent(ALIAS)}`, undefined, token, branchId);
  check('المسح يجد الصنف بالباركود الثاني',
    (found.data ?? []).some((r) => Number(r.itemId) === Number(item.itemId)),
    `${(found.data ?? []).length} نتيجة`);

  // restore
  const restored = await call('PUT', `/items/${item.itemId}`, {
    ...detail.data, barcode: originalBarcodes[0] ?? null, barcodes: originalBarcodes,
  }, token, branchId);
  check('إرجاع الصنف لحالته', restored.ok, String(restored.status));
  const gone = await call('GET', `/items/lookup?code=${encodeURIComponent(ALIAS)}`, undefined, token, branchId);
  check('الباركود المؤقت لم يعد يُحلّ', !(gone.data ?? []).length, `${(gone.data ?? []).length} نتيجة`);

  console.log(`\n${failed ? `❌ ${failed}/${passed + failed}` : `✅ ${passed}/${passed} فحصًا ناجحًا`}`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
