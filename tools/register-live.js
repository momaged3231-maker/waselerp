/*
 * Live verification of the self-registration on a deployed API.
 *
 *   API_BASE=https://waselerp.vercel.app/api node tools/register-live.js
 *
 * Registers a real company, proves it is isolated from the default one,
 * then deletes it through the platform console (the API's own delete path).
 * Nothing is left behind.
 */
const BASE = process.env.API_BASE ?? 'https://waselerp.vercel.app/api';
const PLATFORM_USER = process.env.PLATFORM_USER ?? 'superadmin';
const PLATFORM_PASSWORD = process.env.PLATFORM_PASSWORD;

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

async function api(method, apiPath, body, bearer) {
  const headers = { 'Content-Type': 'application/json' };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(`${BASE}${apiPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data };
}

const stamp = Date.now().toString().slice(-6);

(async () => {
  // ---- the public door ---------------------------------------------------- //
  const invalid = await api('POST', '/auth/register', {
    companyName: 'x', ownerName: 'y', userName: 'z', password: '1',
  });
  check('the endpoint is public and validates the form',
    invalid.status === 400 && /اسم الشركة/.test(String(invalid.data?.message)),
    `${invalid.status} — ${invalid.data?.message}`);

  const userName = `live${stamp}`;
  const password = 'Live#Register2026';
  const started = Date.now();
  const registration = await api('POST', '/auth/register', {
    companyName: `شركة الفحص الحي ${stamp}`,
    ownerName: 'مالك الفحص',
    userName,
    password,
    phone: '01000000000',
    email: `live${stamp}@example.com`,
  });
  const elapsed = Date.now() - started;
  console.log(`   ↳ registration took ${elapsed}ms`);

  check('the registration succeeds on the live API',
    registration.status === 201 && !!registration.data?.accessToken,
    `${registration.status} — ${registration.data?.message ?? ''}`);
  check('the company code comes back',
    typeof registration.data?.companyCode === 'string' && registration.data.companyCode.length >= 4,
    String(registration.data?.companyCode));
  check('the administrator is signed in immediately',
    registration.data?.user?.userName === userName && registration.data?.activeBranchId > 0,
    `${registration.data?.user?.userName} / branch ${registration.data?.activeBranchId}`);
  check('the company starts as «تجريبي»',
    registration.data?.tenant?.status === 'trial', String(registration.data?.tenant?.status));

  const code = registration.data?.companyCode;
  if (!code) {
    console.log('❌ no company code — aborting');
    process.exitCode = 1;
    return;
  }

  // ---- isolation ---------------------------------------------------------- //
  const item = await api('POST', '/items', {
    code: `LIVE-${stamp}`, name: 'صنف الشركة الحية', baseUnitId: 1, costPrice: 3, sellPrice: 5,
  }, registration.data?.accessToken);
  check('the new company can create its own item', item.status === 201, String(item.status));

  const mainLogin = await api('POST', '/auth/login', {
    userName: 'admin', password: 'admin123', companyCode: 'MAIN',
  });
  check('the default company still signs in', mainLogin.status === 201, String(mainLogin.status));

  const leaked = await api('GET', `/items?search=LIVE-${stamp}`, null, mainLogin.data?.accessToken);
  const leakedRows = Array.isArray(leaked.data) ? leaked.data.length : (leaked.data?.items?.length ?? 0);
  check('the default company never sees the new company\'s rows', leakedRows === 0, `${leakedRows} rows`);

  const units = await api('GET', '/catalog/units', null, registration.data?.accessToken);
  check('the new company has its own reference data',
    units.status === 200 && Array.isArray(units.data) && units.data.length === 6,
    `${units.status} — ${Array.isArray(units.data) ? units.data.length : '?'} units`);

  // ---- signing in again --------------------------------------------------- //
  const second = await api('POST', '/auth/login', { userName, password, companyCode: code });
  check('the company signs in with its code',
    second.status === 201 && second.data?.tenant?.code === code, String(second.data?.tenant?.code));

  const wrongCode = await api('POST', '/auth/login', { userName, password, companyCode: 'ZZZZZZ' });
  check('a wrong company code is refused', wrongCode.status === 401, String(wrongCode.status));

  // ---- the platform console sees it ---------------------------------------- //
  const platformLogin = await api('POST', '/auth/login', {
    userName: PLATFORM_USER, password: PLATFORM_PASSWORD,
  });
  check('the platform administrator signs in', platformLogin.status === 201, String(platformLogin.status));

  const list = await api('GET', '/platform/tenants', null, platformLogin.data?.accessToken);
  const listed = (list.data?.companies ?? []).find((c) => c.code === code);
  check('the new company appears in the platform console', !!listed, JSON.stringify(listed));
  check('the console counts its users', listed?.userCount === 1, String(listed?.userCount));

  const audit = await api('GET', '/platform/audit?limit=50', null, platformLogin.data?.accessToken);
  check('the registration is in the platform audit trail',
    (audit.data ?? []).some((a) => a.action === 'tenant.register'));

  // ---- cleanup ------------------------------------------------------------- //
  const tenantId = listed?.id;
  const wrong = await api('DELETE', `/platform/tenants/${tenantId}`, { confirm: 'WRONG' },
    platformLogin.data?.accessToken);
  check('the delete refuses a wrong confirmation code', wrong.status === 400, String(wrong.data?.message));

  const deleted = await api('DELETE', `/platform/tenants/${tenantId}`, { confirm: code },
    platformLogin.data?.accessToken);
  check('the company is deleted with the right code',
    deleted.status === 200 && deleted.data?.deleted === true, JSON.stringify(deleted.data));

  const gone = await api('POST', '/auth/login', { userName, password, companyCode: code });
  check('the deleted company can no longer sign in', gone.status === 401, String(gone.status));

  const after = await api('GET', '/platform/tenants', null, platformLogin.data?.accessToken);
  check('the company is gone from the console',
    !(after.data?.companies ?? []).some((c) => c.code === code));

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n❌ ${failed} / ${results.length} فحصًا فاشلًا` : `\n✅ ${results.length} / ${results.length} فحصًا ناجحًا`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌ خطأ:', error?.stack ?? error);
  process.exitCode = 1;
});
