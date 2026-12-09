/*
 * Multi-tenant isolation tests (schema-per-company).
 *
 *   node tools/tenant-test.js
 *
 * The test provisions a throwaway company schema next to the one under test
 * and proves that:
 *   - each company logs in with its own company code,
 *   - a company only ever sees its own rows,
 *   - a suspended company can neither log in nor keep using an old token,
 *   - a company user can never reach the platform registry.
 *
 * Environment:
 *   API_BASE      default http://localhost:4000/api
 *   COMPANY_CODE  the company under test (default MAIN)
 *   PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE — the database that hosts the
 *   schemas (default localhost:5432 postgres/postgres wasel).
 *
 * Requires the API to be built (`cd apps/api && npm run build`) — the test
 * provisions its second company schema with the same tooling an operator
 * uses: `migrate-all.js --schema=…` + `seed.js --schema=…`.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = (process.env.COMPANY_CODE ?? 'MAIN').toUpperCase();
const TEST_CODE = 'TNTST';
const TEST_SCHEMA = 'tenant_tntst';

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
    // ---- provision the throwaway company ------------------------------- //
    const migrate = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, 'pg', 'migrate-all.js'), process.env.PGDATABASE ?? 'wasel', `--schema=${TEST_SCHEMA}`],
      { encoding: 'utf8' },
    );
    if (migrate.status !== 0) {
      console.error(migrate.stdout, migrate.stderr);
      throw new Error('تعذر تجهيز مخطط شركة الاختبار');
    }
    const seed = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'apps', 'api', 'dist', 'cli', 'seed.js'), `--schema=${TEST_SCHEMA}`],
      { encoding: 'utf8', env: { ...process.env } },
    );
    if (seed.status !== 0) {
      console.error(seed.stdout, seed.stderr);
      throw new Error('تعذر بذر مخطط شركة الاختبار');
    }

    await client.query(
      `INSERT INTO platform.tenants (tenant_code, schema_name, company_name, status, is_active)
       VALUES ($1::text, $2::text, 'شركة الاختبار', 'trial', true)
       ON CONFLICT (tenant_code) DO UPDATE
         SET schema_name = EXCLUDED.schema_name, company_name = EXCLUDED.company_name,
             status = 'trial', is_active = true`,
      [TEST_CODE, TEST_SCHEMA],
    );

    const mainSchema = (await client.query(
      `SELECT schema_name FROM platform.tenants WHERE tenant_code = $1::text`,
      [COMPANY_CODE],
    )).rows[0]?.schema_name;
    check('the company under test is registered', !!mainSchema, mainSchema ?? 'missing');

    // ---- one marker row per company ------------------------------------ //
    await client.query(
      `INSERT INTO ${mainSchema}.items (code, name, base_unit_id, cost_price, sell_price, is_active)
       SELECT 'TNT-MAIN','صنف الشركة الأولى',1,10,20,true
        WHERE NOT EXISTS (SELECT 1 FROM ${mainSchema}.items WHERE code='TNT-MAIN')`,
    );
    await client.query(
      `INSERT INTO ${TEST_SCHEMA}.items (code, name, base_unit_id, cost_price, sell_price, is_active)
       SELECT 'TNT-TEST','صنف الشركة الثانية',1,10,20,true
        WHERE NOT EXISTS (SELECT 1 FROM ${TEST_SCHEMA}.items WHERE code='TNT-TEST')`,
    );

    // ---- login per company --------------------------------------------- //
    const mainLogin = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123', companyCode: COMPANY_CODE });
    const testLogin = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123', companyCode: TEST_CODE });
    check('login with the company code', mainLogin.status === 201 && mainLogin.data?.tenant?.code === COMPANY_CODE,
      JSON.stringify(mainLogin.data?.tenant ?? mainLogin.data?.message));
    check('login with the second company code', testLogin.status === 201 && testLogin.data?.tenant?.code === TEST_CODE,
      JSON.stringify(testLogin.data?.tenant ?? testLogin.data?.message));

    // ---- data isolation -------------------------------------------------- //
    const mainItems = await api('GET', '/items?pageSize=200', null, mainLogin.data?.accessToken);
    const testItems = await api('GET', '/items?pageSize=200', null, testLogin.data?.accessToken);
    const mainCodes = (mainItems.data?.items ?? []).map((i) => i.code);
    const testCodes = (testItems.data?.items ?? []).map((i) => i.code);
    check('company A reads its own item', mainCodes.includes('TNT-MAIN'));
    check('company A cannot read company B item', !mainCodes.includes('TNT-TEST'));
    check('company B reads its own item', testCodes.includes('TNT-TEST'));
    check('company B cannot read company A item', !testCodes.includes('TNT-MAIN'));

    // ---- ambiguous user name without a company code --------------------- //
    const ambiguous = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
    check('a shared user name asks for the company code',
      ambiguous.status === 401 && /كود الشركة/.test(String(ambiguous.data?.message ?? '')),
      String(ambiguous.data?.message));

    // ---- unknown company code ------------------------------------------- //
    const unknown = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123', companyCode: 'NOPE-XX' });
    check('an unknown company code is rejected', unknown.status === 401, String(unknown.data?.message));

    // ---- suspension ------------------------------------------------------ //
    await client.query(`UPDATE platform.tenants SET status='suspended' WHERE tenant_code=$1::text`, [TEST_CODE]);
    const suspendedLogin = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123', companyCode: TEST_CODE });
    check('a suspended company cannot log in', suspendedLogin.status === 403, String(suspendedLogin.data?.message));
    const suspendedCall = await api('GET', '/items', null, testLogin.data?.accessToken);
    check('a suspended company loses its old session', suspendedCall.status === 403, String(suspendedCall.data?.message));
    await client.query(`UPDATE platform.tenants SET status='trial' WHERE tenant_code=$1::text`, [TEST_CODE]);

    // ---- platform boundary ----------------------------------------------- //
    const platformRegistry = await api('GET', '/platform/tenants', null, mainLogin.data?.accessToken);
    check('a company user cannot reach the platform registry',
      platformRegistry.status === 403 || platformRegistry.status === 404, String(platformRegistry.status));

    // ---- writes stay inside the company ---------------------------------- //
    const created = await api('POST', '/items', {
      code: `TNT-W-${Date.now()}`, name: 'صنف معزول', baseUnitId: 1, costPrice: 3, sellPrice: 5,
    }, mainLogin.data?.accessToken);
    check('a company can create its own item', created.status === 201 && !!created.data?.itemId, String(created.status));
    const leaked = await client.query(`SELECT count(*)::int AS c FROM ${TEST_SCHEMA}.items WHERE code LIKE 'TNT-W-%'`);
    check('the new row never appears in the other company', leaked.rows[0].c === 0, String(leaked.rows[0].c));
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
