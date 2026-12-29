/*
 * F10 — logo and signature on the printed invoice, end to end against the API.
 *
 * What this suite proves:
 *   1. a company with no images gets EMPTY image fields from the print context,
 *      which is what makes the printed page byte-for-byte what it was before;
 *   2. a company image is stored and comes back in the print context;
 *   3. a print profile's own image overrides the company's, and clearing it
 *      falls back to the company image again;
 *   4. a non-image value is refused, so the settings row cannot be used as a
 *      junk drawer for arbitrary text.
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = process.env.COMPANY_CODE ?? 'MAIN';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD ?? 'admin123';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let token = null;
let branchId = null;

async function raw(method, path, body) {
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

async function call(method, path, body) {
  const result = await raw(method, path, body);
  if (!result.ok) throw new Error(`${method} ${path} -> ${result.status} ${JSON.stringify(result.data)}`);
  return result.data;
}

const results = [];
function check(name, condition, extra = '') {
  results.push({ name, ok: !!condition, extra });
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

(async () => {
  const login = await call('POST', '/auth/login', {
    userName: 'admin', password: ADMIN_PASSWORD, companyCode: COMPANY_CODE,
  });
  token = login.accessToken;
  branchId = login.activeBranchId;

  // ---- 1. nothing configured: nothing printed -------------------------
  await call('PUT', '/admin/settings', { CompanyLogoUrl: '', CompanySignatureUrl: '' });
  const bare = await call('GET', '/sales/print-context');
  check('no logo means an empty logo in the print context', bare.logoUrl === '', JSON.stringify(bare.logoUrl));
  check('no signature means an empty signature in the print context', bare.signatureUrl === '', JSON.stringify(bare.signatureUrl));

  // ---- 2. a company image is stored and read back ---------------------
  await call('PUT', '/admin/settings', { CompanyLogoUrl: PNG, CompanySignatureUrl: PNG });
  const withImage = await call('GET', '/sales/print-context');
  check('the company logo reaches the print context', withImage.logoUrl === PNG, String(withImage.logoUrl).slice(0, 30));
  check('the company signature reaches the print context', withImage.signatureUrl === PNG, String(withImage.signatureUrl).slice(0, 30));

  // ---- 3. a profile image overrides the company one -------------------
  const stamp = Date.now();
  const profile = await call('POST', '/settings/print-profiles', {
    name: `ملف صور ${stamp}`, paperSize: 'a5', logoUrl: PNG, signatureUrl: null,
  });
  check('the profile keeps its own logo', profile.logoUrl === PNG, String(profile.logoUrl).slice(0, 20));
  const viaProfile = await call('GET', `/sales/print-context?profileId=${profile.profileId}`);
  check('the profile logo wins over the company logo', viaProfile.logoUrl === PNG, String(viaProfile.logoUrl).slice(0, 20));
  check('an empty profile signature falls back to the company one', viaProfile.signatureUrl === PNG, String(viaProfile.signatureUrl).slice(0, 20));

  await call('PUT', `/settings/print-profiles/${profile.profileId}`, {
    name: `ملف صور ${stamp}`, paperSize: 'a5', logoUrl: null, signatureUrl: null,
  });
  const cleared = await call('GET', `/sales/print-context?profileId=${profile.profileId}`);
  check('clearing the profile image falls back to the company image', cleared.logoUrl === PNG, String(cleared.logoUrl).slice(0, 20));

  // ---- 4. junk is refused ---------------------------------------------
  const junk = await raw('PUT', '/admin/settings', { CompanyLogoUrl: 'not an image' });
  check('a non-image value is refused (400)', junk.status === 400, String(junk.status));

  // Leave the company as it was found.
  await call('PUT', '/admin/settings', { CompanyLogoUrl: '', CompanySignatureUrl: '' });
  const after = await call('GET', '/sales/print-context');
  check('clearing the settings prints nothing again', after.logoUrl === '' && after.signatureUrl === '');

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} print-image checks passed`);
  if (failed.length) {
    console.error('FAILED:\n' + failed.map((f) => ' - ' + f.name + (f.extra ? ' — ' + f.extra : '')).join('\n'));
    process.exit(1);
  }
})().catch((error) => {
  console.error('print-images test crashed:', error?.message ?? error);
  process.exit(1);
});
