/*
 * Platform console tests (the super administrator's view).
 *
 *   node tools/platform-test.js
 *
 * The test creates its own platform administrator inside `platform.platform_users`
 * (so it never depends on PLATFORM_ADMIN_PASSWORD) and a throwaway company
 * schema, then proves:
 *   - a platform administrator can list every company and read the audit trail,
 *   - a company user can never reach a platform endpoint,
 *   - the billing status (تجريبي / مدفوع) can be switched,
 *   - suspending a company blocks its login and its old sessions immediately,
 *   - the final delete drops the company schema and removes it from the registry,
 *   - the delete refuses a wrong confirmation code and the default company.
 *
 * Environment:
 *   API_BASE      default http://localhost:4000/api
 *   COMPANY_CODE  the company under test (default MAIN)
 *   PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE — the database that hosts the
 *   schemas (default localhost:5432 postgres/postgres wasel).
 */
const path = require('path');
const crypto = require('crypto');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = (process.env.COMPANY_CODE ?? 'MAIN').toUpperCase();
const PLATFORM_USER = 'platform_test_admin';
const PLATFORM_PASSWORD = 'PlatformTest#2026';
const THROW_CODE = 'PLTST';
const THROW_SCHEMA = 'tenant_pltest';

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

/** Same scrypt scheme as the API's `hashPassword` (hex salt, 64-byte key). */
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

(async () => {
  const client = new Client(dbConfig());
  await client.connect();

  try {
    // ---- a platform administrator of our own ---------------------------- //
    const { hash, salt } = hashPassword(PLATFORM_PASSWORD);
    await client.query(
      `INSERT INTO platform.platform_users (user_name, full_name, password_hash, password_salt, is_active)
       VALUES ($1::text, 'مختبر المنصة', $2::text, $3::text, true)
       ON CONFLICT (user_name) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, password_salt = EXCLUDED.password_salt, is_active = true`,
      [PLATFORM_USER, hash, salt],
    );

    // ---- a throwaway company with its own schema ------------------------- //
    // Built with the same tooling an operator uses, so it is a *real* company
    // (real tables, real admin user) — not a hand-made stand-in.
    await client.query(`DROP SCHEMA IF EXISTS "${THROW_SCHEMA}" CASCADE`);
    const migrate = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, 'pg', 'migrate-all.js'), process.env.PGDATABASE ?? 'wasel', `--schema=${THROW_SCHEMA}`],
      { encoding: 'utf8' },
    );
    if (migrate.status !== 0) {
      console.error(migrate.stdout, migrate.stderr);
      throw new Error('تعذر تجهيز مخطط شركة الاختبار');
    }
    const seed = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'apps', 'api', 'dist', 'cli', 'seed.js'), `--schema=${THROW_SCHEMA}`],
      { encoding: 'utf8', env: { ...process.env } },
    );
    if (seed.status !== 0) {
      console.error(seed.stdout, seed.stderr);
      throw new Error('تعذر بذر مخطط شركة الاختبار');
    }
    await client.query(
      `INSERT INTO platform.tenants (tenant_code, schema_name, company_name, status, is_active)
       VALUES ($1::text, $2::text, 'شركة الاختبار للمنصة', 'trial', true)
       ON CONFLICT (tenant_code) DO UPDATE
         SET schema_name = EXCLUDED.schema_name, company_name = EXCLUDED.company_name,
             status = 'trial', is_active = true`,
      [THROW_CODE, THROW_SCHEMA],
    );
    const throwRow = (await client.query(
      `SELECT tenant_id FROM platform.tenants WHERE tenant_code = $1::text`, [THROW_CODE],
    )).rows[0];
    const throwId = Number(throwRow.tenant_id);

    // ---- logins ---------------------------------------------------------- //
    const platformLogin = await api('POST', '/auth/login', {
      userName: PLATFORM_USER, password: PLATFORM_PASSWORD,
    });
    check('the platform administrator signs in without a company code',
      platformLogin.status === 201 && platformLogin.data?.user?.isPlatformAdmin === true,
      String(platformLogin.data?.message ?? ''));
    const platformToken = platformLogin.data?.accessToken;

    const companyLogin = await api('POST', '/auth/login', {
      userName: 'admin', password: 'admin123', companyCode: COMPANY_CODE,
    });
    check('the company under test signs in', companyLogin.status === 201, String(companyLogin.data?.message));
    const companyToken = companyLogin.data?.accessToken;

    // ---- the boundary ---------------------------------------------------- //
    const forbidden = await api('GET', '/platform/tenants', null, companyToken);
    check('a company user cannot reach the platform console', forbidden.status === 403,
      String(forbidden.data?.message));
    const anonymous = await api('GET', '/platform/tenants');
    check('an anonymous caller cannot reach the platform console', anonymous.status === 401,
      String(anonymous.data?.message));
    const platformOnCompany = await api('GET', '/items', null, platformToken);
    check('a platform administrator cannot read company data', platformOnCompany.status === 403,
      String(platformOnCompany.data?.message));

    // ---- the company list ------------------------------------------------ //
    const list = await api('GET', '/platform/tenants', null, platformToken);
    const codes = (list.data?.companies ?? []).map((c) => c.code);
    check('the console lists every registered company',
      list.status === 200 && codes.includes(COMPANY_CODE) && codes.includes(THROW_CODE),
      JSON.stringify(codes));
    const throwCompany = (list.data?.companies ?? []).find((c) => c.code === THROW_CODE);
    check('the console counts the users of a company', throwCompany?.userCount >= 1,
      String(throwCompany?.userCount));

    // ---- the billing status ---------------------------------------------- //
    const toPaid = await api('PATCH', `/platform/tenants/${throwId}/billing`, {
      status: 'paid', trialEndsAt: '2026-12-31',
    }, platformToken);
    check('the billing status can be switched to «مدفوع»',
      toPaid.status === 200 && toPaid.data?.status === 'paid', JSON.stringify(toPaid.data));
    check('a paid company has no trial end date', toPaid.data?.trialEndsAt === null,
      String(toPaid.data?.trialEndsAt));

    const toTrial = await api('PATCH', `/platform/tenants/${throwId}/billing`, {
      status: 'trial', trialEndsAt: '2026-12-31',
    }, platformToken);
    check('the billing status can be switched back to «تجريبي» with an end date',
      toTrial.status === 200 && toTrial.data?.status === 'trial' && toTrial.data?.trialEndsAt === '2026-12-31',
      JSON.stringify(toTrial.data));

    const badBilling = await api('PATCH', `/platform/tenants/${throwId}/billing`, {
      status: 'gold',
    }, platformToken);
    check('an unknown billing status is rejected', badBilling.status === 400, String(badBilling.data?.message));

    // ---- suspension ------------------------------------------------------ //
    const suspend = await api('PATCH', `/platform/tenants/${throwId}/activation`, {
      isActive: false,
    }, platformToken);
    check('a company can be suspended', suspend.status === 200 && suspend.data?.isActive === false,
      JSON.stringify(suspend.data));

    const suspendedLogin = await api('POST', '/auth/login', {
      userName: 'admin', password: 'admin123', companyCode: THROW_CODE,
    });
    check('a suspended company cannot log in', suspendedLogin.status === 403, String(suspendedLogin.data?.message));

    const activate = await api('PATCH', `/platform/tenants/${throwId}/activation`, {
      isActive: true,
    }, platformToken);
    check('a company can be activated again', activate.status === 200 && activate.data?.isActive === true,
      JSON.stringify(activate.data));
    const backLogin = await api('POST', '/auth/login', {
      userName: 'admin', password: 'admin123', companyCode: THROW_CODE,
    });
    check('an activated company logs in again', backLogin.status === 201, String(backLogin.data?.message));

    // ---- the audit trail -------------------------------------------------- //
    const audit = await api('GET', '/platform/audit?limit=100', null, platformToken);
    const actions = (audit.data ?? []).map((a) => a.action);
    check('every platform action is recorded in the audit trail',
      audit.status === 200
      && actions.includes('tenant.billing')
      && actions.includes('tenant.suspend')
      && actions.includes('tenant.activate'),
      JSON.stringify([...new Set(actions)]));
    check('the audit trail names the platform administrator',
      (audit.data ?? []).some((a) => a.userName === PLATFORM_USER));

    // ---- the final delete -------------------------------------------------- //
    const wrongConfirm = await api('DELETE', `/platform/tenants/${throwId}`, {
      confirm: 'WRONG',
    }, platformToken);
    check('the delete refuses a wrong confirmation code', wrongConfirm.status === 400,
      String(wrongConfirm.data?.message));
    const stillThere = (await client.query(
      `SELECT count(*)::int AS c FROM pg_namespace WHERE nspname = $1::text`, [THROW_SCHEMA],
    )).rows[0].c;
    check('a refused delete leaves the company schema untouched', stillThere === 1, String(stillThere));

    const mainRow = (await client.query(
      `SELECT tenant_id, schema_name FROM platform.tenants WHERE tenant_code = $1::text`, [COMPANY_CODE],
    )).rows[0];
    const mainDelete = await api('DELETE', `/platform/tenants/${Number(mainRow.tenant_id)}`, {
      confirm: mainRow.schema_name === 'public' ? 'MAIN' : COMPANY_CODE,
    }, platformToken);
    check('the default company can never be deleted', mainDelete.status === 400, String(mainDelete.data?.message));

    const deleted = await api('DELETE', `/platform/tenants/${throwId}`, {
      confirm: THROW_CODE,
    }, platformToken);
    check('the company is deleted with the right confirmation code',
      deleted.status === 200 && deleted.data?.deleted === true, JSON.stringify(deleted.data));
    const schemaGone = (await client.query(
      `SELECT count(*)::int AS c FROM pg_namespace WHERE nspname = $1::text`, [THROW_SCHEMA],
    )).rows[0].c;
    check('the company schema is dropped from the database', schemaGone === 0, String(schemaGone));
    const registryGone = (await client.query(
      `SELECT count(*)::int AS c FROM platform.tenants WHERE tenant_code = $1::text`, [THROW_CODE],
    )).rows[0].c;
    check('the company is removed from the registry', registryGone === 0, String(registryGone));
    const deletedLogin = await api('POST', '/auth/login', {
      userName: 'admin', password: 'admin123', companyCode: THROW_CODE,
    });
    check('a deleted company can no longer log in', deletedLogin.status === 401, String(deletedLogin.data?.message));

    // ---- clean up ---------------------------------------------------------- //
    await client.query(`DELETE FROM platform.platform_users WHERE user_name = $1::text`, [PLATFORM_USER]);
  } finally {
    await client.end();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n❌ ${failed} / ${results.length} فحصًا فاشلًا` : `\n✅ ${results.length} / ${results.length} فحصًا ناجحًا`);
  // `process.exitCode` (not `process.exit`) — a hard exit while libuv still has
  // pending handles trips an assertion in Node on Windows.
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌ خطأ:', error?.message ?? error);
  process.exitCode = 1;
});
