/*
 * Self-registration tests — a visitor creates their own company.
 *
 *   node tools/register-test.js
 *
 * Proves:
 *   - the registration form is validated (Arabic messages, nothing created),
 *   - a new company gets its own schema, its own administrator and a registry row,
 *   - the visitor is signed in immediately and the company code is returned,
 *   - the new company is fully isolated from the default installation,
 *   - the company appears in the platform console and can be deleted from there.
 *
 * Environment:
 *   API_BASE      default http://localhost:4000/api
 *   COMPANY_CODE  the default company (MAIN)
 *   PGHOST/PGPORT/… — the database that hosts the schemas
 */
const path = require('path');
const crypto = require('crypto');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = (process.env.COMPANY_CODE ?? 'MAIN').toUpperCase();
const PLATFORM_USER = 'platform_register_admin';
const PLATFORM_PASSWORD = 'PlatformRegister#2026';

const results = [];
function check(name, condition, extra = '') {
  results.push({ name, ok: !!condition });
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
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

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

function dbConfig() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const managed = /sslmode=require|pooler\.|supabase\.|neon\.tech|render\.com/i.test(url);
    return { connectionString: url, ssl: managed ? { rejectUnauthorized: false } : undefined };
  }
  return {
    host: process.env.PGHOST ?? 'localhost',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'postgres',
    password: process.env.PGPASSWORD ?? 'postgres',
    database: process.env.PGDATABASE ?? 'wasel',
  };
}

const stamp = Date.now().toString().slice(-6);

(async () => {
  const client = new Client(dbConfig());
  await client.connect();

  try {
    // ---- a platform administrator of our own ---------------------------- //
    const { hash, salt } = hashPassword(PLATFORM_PASSWORD);
    await client.query(
      `INSERT INTO platform.platform_users (user_name, full_name, password_hash, password_salt, is_active)
       VALUES ($1::text, 'مختبر التسجيل', $2::text, $3::text, true)
       ON CONFLICT (user_name) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, password_salt = EXCLUDED.password_salt, is_active = true`,
      [PLATFORM_USER, hash, salt],
    );

    // ---- validation ----------------------------------------------------- //
    const companiesBefore = await client.query('SELECT count(*)::int c FROM platform.tenants');
    const shortPassword = await api('POST', '/auth/register', {
      companyName: 'شركة الاختبار', ownerName: 'مالك', userName: 'owner1', password: '123',
    });
    check('a short password is refused with an Arabic message',
      shortPassword.status === 400 && /8/.test(String(shortPassword.data?.message)),
      String(shortPassword.data?.message));

    const badUser = await api('POST', '/auth/register', {
      companyName: 'شركة الاختبار', ownerName: 'مالك', userName: 'ab', password: 'Password#2026',
    });
    check('a too-short user name is refused',
      badUser.status === 400 && /اسم المستخدم/.test(String(badUser.data?.message)),
      String(badUser.data?.message));

    const badEmail = await api('POST', '/auth/register', {
      companyName: 'شركة الاختبار', ownerName: 'مالك', userName: 'owner1',
      password: 'Password#2026', email: 'not-an-email',
    });
    check('a malformed e-mail is refused',
      badEmail.status === 400 && /البريد/.test(String(badEmail.data?.message)),
      String(badEmail.data?.message));

    const after = await client.query('SELECT count(*)::int c FROM platform.tenants');
    check('a refused registration creates nothing',
      Number(after.rows[0].c) === Number(companiesBefore.rows[0].c),
      `${companiesBefore.rows[0].c} → ${after.rows[0].c} companies`);

    // ---- the real registration ------------------------------------------ //
    const userName = `owner${stamp}`;
    const password = 'Password#2026';
    const started = Date.now();
    const registration = await api('POST', '/auth/register', {
      companyName: `شركة التسجيل ${stamp}`,
      ownerName: 'مالك الشركة',
      userName,
      password,
      phone: '01000000000',
      email: `owner${stamp}@example.com`,
    });
    const elapsed = Date.now() - started;
    console.log(`   ↳ registration took ${elapsed}ms`);

    check('the registration succeeds',
      registration.status === 201 && !!registration.data?.accessToken,
      String(registration.data?.message ?? registration.status));
    check('the registration returns the company code',
      typeof registration.data?.companyCode === 'string' && registration.data.companyCode.length >= 4,
      String(registration.data?.companyCode));
    check('the new administrator is signed in immediately',
      registration.data?.user?.userName === userName && registration.data?.activeBranchId > 0,
      `${registration.data?.user?.userName} / branch ${registration.data?.activeBranchId}`);
    check('the new administrator holds the administrator permissions',
      (registration.data?.permissions ?? []).includes('accounting.manage'));
    check('the new company starts as «تجريبي»',
      registration.data?.tenant?.status === 'trial', String(registration.data?.tenant?.status));

    const code = registration.data?.companyCode;
    const schema = `tenant_${String(code ?? '').toLowerCase()}`;

    // ---- the schema ------------------------------------------------------ //
    const schemaExists = await client.query(
      `SELECT count(*)::int c FROM pg_namespace WHERE nspname = $1::text`, [schema],
    );
    check('the company owns a schema of its own', Number(schemaExists.rows[0].c) === 1, schema);

    const tables = await client.query(
      `SELECT count(*)::int c FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=$1::text AND c.relkind='r'`, [schema],
    );
    check('the company schema carries the whole structure', Number(tables.rows[0].c) > 100,
      `${tables.rows[0].c} tables`);

    const templateUsers = await client.query(
      `SELECT count(*)::int c FROM "${schema}".users`, [],
    );
    check('the company has exactly one user — its own administrator',
      Number(templateUsers.rows[0].c) === 1, `${templateUsers.rows[0].c} users`);

    const accounts = await client.query(
      `SELECT count(*)::int c FROM "${schema}".gl_accounts`, [],
    );
    check('the company gets the chart of accounts', Number(accounts.rows[0].c) > 40,
      `${accounts.rows[0].c} accounts`);

    const settings = await client.query(
      `SELECT setting_value FROM "${schema}".app_settings WHERE setting_key='CompanyName'`, [],
    );
    check('the company name is written to the company profile',
      settings.rows[0]?.setting_value === `شركة التسجيل ${stamp}`,
      String(settings.rows[0]?.setting_value));

    // ---- the registry ---------------------------------------------------- //
    const registry = await client.query(
      `SELECT tenant_id, tenant_code, schema_name, company_name, status, is_active, trial_ends_at
         FROM platform.tenants WHERE tenant_code=$1::text`, [code],
    );
    check('the company is registered in the central registry',
      registry.rows.length === 1 && registry.rows[0].schema_name === schema,
      JSON.stringify(registry.rows[0]));
    check('the registry row is active and «تجريبي»',
      registry.rows[0]?.is_active === true && registry.rows[0]?.status === 'trial');

    // ---- isolation -------------------------------------------------------- //
    const mainLogin = await api('POST', '/auth/login', {
      userName: 'admin', password: 'admin123', companyCode: COMPANY_CODE,
    });
    check('the default company still signs in', mainLogin.status === 201, String(mainLogin.status));

    const mainItem = await api('POST', '/items', {
      code: `REG-MAIN-${stamp}`, name: 'صنف الشركة الأصل', baseUnitId: 1, costPrice: 3, sellPrice: 5,
    }, mainLogin.data?.accessToken);
    check('the default company can create an item', mainItem.status === 201, String(mainItem.status));

    const newItem = await api('POST', '/items', {
      code: `REG-NEW-${stamp}`, name: 'صنف الشركة الجديدة', baseUnitId: 1, costPrice: 3, sellPrice: 5,
    }, registration.data?.accessToken);
    check('the new company can create an item', newItem.status === 201, String(newItem.status));

    const leak = await api('GET', `/items?search=REG-MAIN-${stamp}`, null, registration.data?.accessToken);
    const leakedRows = Array.isArray(leak.data) ? leak.data.length : (leak.data?.items?.length ?? 0);
    check('the new company never sees the other company\'s rows', leakedRows === 0,
      `${leakedRows} rows`);

    const crossTenant = await api('GET', `/items/${mainItem.data?.itemId}`, null, registration.data?.accessToken);
    // The ids of the two companies overlap (both start at 1), so the id may
    // resolve — but it must never resolve to the *other* company's row.
    const crossCode = crossTenant.data?.item?.code ?? crossTenant.data?.code ?? null;
    check('the new company never reads the other company\'s item',
      crossTenant.status === 404 || crossTenant.status === 403 || crossCode !== `REG-MAIN-${stamp}`,
      `${crossTenant.status} / ${crossCode}`);

    // ---- signing in again with the code ----------------------------------- //
    const secondLogin = await api('POST', '/auth/login', {
      userName, password, companyCode: code,
    });
    check('the company signs in with its code',
      secondLogin.status === 201 && secondLogin.data?.tenant?.code === code,
      String(secondLogin.data?.tenant?.code));

    const wrongCode = await api('POST', '/auth/login', {
      userName, password, companyCode: 'ZZZZZZ',
    });
    check('a wrong company code is refused', wrongCode.status === 401, String(wrongCode.status));

    const wrongPassword = await api('POST', '/auth/login', {
      userName, password: 'WrongPassword#1', companyCode: code,
    });
    check('a wrong password is refused', wrongPassword.status === 401, String(wrongPassword.status));

    // ---- the platform console sees it -------------------------------------- //
    const platformLogin = await api('POST', '/auth/login', {
      userName: PLATFORM_USER, password: PLATFORM_PASSWORD,
    });
    check('the platform administrator signs in', platformLogin.status === 201, String(platformLogin.status));
    const list = await api('GET', '/platform/tenants', null, platformLogin.data?.accessToken);
    const listed = (list.data?.companies ?? []).find((c) => c.code === code);
    check('the new company appears in the platform console', !!listed, JSON.stringify(listed));
    check('the platform console counts the company\'s users', listed?.userCount === 1,
      String(listed?.userCount));

    const audit = await api('GET', '/platform/audit?limit=50', null, platformLogin.data?.accessToken);
    check('the registration is recorded in the platform audit trail',
      (audit.data ?? []).some((a) => a.action === 'tenant.register'));

    // ---- cleanup through the platform console -------------------------------- //
    const tenantId = registry.rows[0].tenant_id;
    const wrongConfirm = await api('DELETE', `/platform/tenants/${tenantId}`, {
      confirm: 'WRONG',
    }, platformLogin.data?.accessToken);
    check('the delete refuses a wrong confirmation code', wrongConfirm.status === 400,
      String(wrongConfirm.data?.message));

    const deleted = await api('DELETE', `/platform/tenants/${tenantId}`, {
      confirm: code,
    }, platformLogin.data?.accessToken);
    check('the company is deleted with the right confirmation code',
      deleted.status === 200 && deleted.data?.deleted === true, JSON.stringify(deleted.data));

    const schemaGone = await client.query(
      `SELECT count(*)::int c FROM pg_namespace WHERE nspname=$1::text`, [schema],
    );
    check('the company schema is dropped', Number(schemaGone.rows[0].c) === 0);

    const goneLogin = await api('POST', '/auth/login', {
      userName, password, companyCode: code,
    });
    check('the deleted company can no longer sign in', goneLogin.status === 401,
      String(goneLogin.status));

    // ---- the registration brake -------------------------------------------- //
    // The endpoint is public, so it must refuse to let one visitor create
    // companies without limit. The window is one hour per IP.
    const limit = Number(process.env.REGISTER_LIMIT_PER_HOUR ?? 10);
    const companiesBeforeFlood = await client.query('SELECT count(*)::int c FROM platform.tenants');
    let limited = null;
    let attempts = 0;
    for (; attempts <= limit + 5; attempts++) {
      const response = await api('POST', '/auth/register', {
        companyName: 'شركة تجاوز', ownerName: 'مالك', userName: 'flooder', password: 'x',
      });
      if (response.status === 429) { limited = response; break; }
    }
    check('the registration endpoint has a per-IP brake',
      !!limited && limited.status === 429,
      limited ? String(limited.data?.message) : `no limit after ${attempts} attempts`);
    check('the brake explains itself in Arabic',
      /ساعة/.test(String(limited?.data?.message ?? '')),
      String(limited?.data?.message));

    // A refused attempt never creates a company.
    const afterLimit = await client.query('SELECT count(*)::int c FROM platform.tenants');
    check('the refused attempts created no company',
      Number(afterLimit.rows[0].c) === Number(companiesBeforeFlood.rows[0].c),
      `${companiesBeforeFlood.rows[0].c} → ${afterLimit.rows[0].c} companies`);

    await client.query('DELETE FROM platform.platform_users WHERE user_name = $1::text', [PLATFORM_USER]);
  } finally {
    await client.end();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n❌ ${failed} / ${results.length} فحصًا فاشلًا` : `\n✅ ${results.length} / ${results.length} فحصًا ناجحًا`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌ خطأ:', error?.stack ?? error);
  process.exitCode = 1;
});
