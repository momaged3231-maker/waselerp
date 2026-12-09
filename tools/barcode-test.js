/*
 * Multi-barcode API checks — the same payloads the UI sends.
 *
 *   API_BASE=http://localhost:4000/api node tools/barcode-test.js
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const ADMIN = process.env.E2E_ADMIN_USER ?? 'admin';
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'admin123';
const CODE = process.env.COMPANY_CODE ?? '';

let token = '';
let branchId = 1;
let passed = 0;
let failed = 0;

function check(name, ok, extra = '') {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

async function call(method, path, body) {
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

async function itemBody(code, barcodes) {
  const units = await call('GET', '/catalog/units');
  return {
    code, name: `صنف باركود ${code}`, baseUnitId: units.data[0].unitId,
    costPrice: 10, sellPrice: 20, vatPct: 14, barcode: barcodes[0] ?? null, barcodes,
  };
}

(async () => {
  const login = await call('POST', '/auth/login', {
    userName: ADMIN, password: PASSWORD, companyCode: CODE,
  });
  check('تسجيل الدخول', login.ok, String(login.status));
  if (!login.ok) throw new Error(JSON.stringify(login.data));
  token = login.data.accessToken;
  branchId = login.data.activeBranchId;

  const stamp = Date.now().toString().slice(-6);
  const first = `BAR1-${stamp}`;
  const created = await call('POST', '/items', await itemBody(first, [`P-${stamp}`, `S-${stamp}`, `T-${stamp}`]));
  check('إنشاء صنف بثلاثة باركودات', created.status === 201 && created.data.itemId > 0,
    JSON.stringify(created.data).slice(0, 120));
  const itemId = created.data.itemId;

  const detail = await call('GET', `/items/${itemId}`);
  check('التفاصيل تُرجع كل الباركودات',
    JSON.stringify(detail.data?.barcodes) === JSON.stringify([`P-${stamp}`, `S-${stamp}`, `T-${stamp}`]),
    JSON.stringify(detail.data?.barcodes));

  for (const alias of [`P-${stamp}`, `S-${stamp}`, `T-${stamp}`]) {
    const found = await call('GET', `/items/lookup?code=${encodeURIComponent(alias)}`);
    check(`المسح يجد الصنف بالباركود ${alias}`,
      (found.data ?? []).some((r) => Number(r.itemId) === Number(itemId)));
  }

  const searched = await call('GET', `/items?search=S-${stamp}&pageSize=20`);
  check('البحث النصي يجد باركودًا إضافيًا',
    (searched.data?.items ?? searched.data ?? []).some((r) => Number(r.itemId) === Number(itemId)));

  const other = await call('POST', '/items', await itemBody(`BAR2-${stamp}`, [`S-${stamp}`]));
  check('باركود مستخدم لصنف آخر مرفوض', other.status === 400 || other.status === 500,
    `${other.status} — ${other.data?.message}`);
  check('رسالة الرفض عربية وواضحة',
    /مستخدم لصنف آخر|مكرر|duplicate/i.test(String(other.data?.message ?? '')));

  const updated = await call('PUT', `/items/${itemId}`, await itemBody(first, [`N-${stamp}`, `P-${stamp}`]));
  check('تعديل مجموعة الباركودات', updated.ok, String(updated.status));
  const after = await call('GET', `/items/${itemId}`);
  check('الباركود القديم اختفى والجديد موجود',
    JSON.stringify(after.data?.barcodes) === JSON.stringify([`N-${stamp}`, `P-${stamp}`]),
    JSON.stringify(after.data?.barcodes));
  const gone = await call('GET', `/items/lookup?code=S-${stamp}`);
  check('المسح لا يجد الباركود المحذوف',
    !(gone.data ?? []).some((r) => Number(r.itemId) === Number(itemId)));

  const csv = `code,barcode,name,category,unit,cost_price,sell_price,vat_pct,reorder_point\r\n` +
    `IMP-${stamp},I1-${stamp};I2-${stamp},صنف مستورد,,PCS,10,20,14,1\r\n`;
  const imported = await call('POST', '/items/import', { mode: 'apply', csv });
  check('استيراد CSV بباركودين في خلية واحدة', imported.ok && imported.data?.created === 1,
    JSON.stringify(imported.data).slice(0, 160));

  const importedDetail = await call('GET', `/items?search=I2-${stamp}&pageSize=20`);
  const row = (importedDetail.data?.items ?? importedDetail.data ?? []).find((r) => r.code === `IMP-${stamp}`);
  check('الباركود الثاني محفوظ بعد الاستيراد',
    !!row && (row.barcodes ?? []).includes(`I2-${stamp}`), JSON.stringify(row?.barcodes));

  const duplicateInList = await call('POST', '/items', await itemBody(`BAR3-${stamp}`, [`D-${stamp}`, `D-${stamp}`]));
  const dupDetail = duplicateInList.ok
    ? await call('GET', `/items/${duplicateInList.data.itemId}`) : null;
  check('التكرار داخل نفس الصنف يُوحَّد',
    JSON.stringify(dupDetail?.data?.barcodes) === JSON.stringify([`D-${stamp}`]),
    JSON.stringify(dupDetail?.data?.barcodes));

  const tooLong = await call('POST', '/items', await itemBody(`BAR4-${stamp}`, ['X'.repeat(61)]));
  check('باركود أطول من 60 حرفًا مرفوض', tooLong.status === 400,
    `${tooLong.status} — ${tooLong.data?.message}`);

  console.log(`\n${failed ? `❌ ${failed}/${passed + failed} فحصًا فاشلًا` : `✅ ${passed}/${passed} فحصًا ناجحًا`}`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌', error?.stack ?? error);
  process.exitCode = 1;
});
