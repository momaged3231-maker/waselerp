/*
 * Applies db/migrations to EVERY company schema, not just `public`.
 *
 *   DATABASE_URL=… node tools/pg/migrate-all-tenants.js [postgres]
 *
 * Schema-per-company means one migration must run once per schema. This tool
 * lists every registered company schema plus `public` and `tenant_template`,
 * then runs tools/pg/migrate-all.js for each of them (its per-schema ledger
 * keeps re-runs safe). A failure in one schema does not stop the others.
 */
const { spawnSync } = require('child_process');
const path = require('path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));

const database = process.argv[2] ?? 'wasel';

function clientConfig() {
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
    database,
  };
}

(async () => {
  const client = new Client(clientConfig());
  await client.connect();
  const schemas = new Set(['public', 'tenant_template']);
  try {
    const rows = await client.query(
      `SELECT schema_name FROM platform.tenants WHERE schema_name IS NOT NULL`,
    );
    for (const row of rows.rows) schemas.add(row.schema_name);
  } catch (error) {
    console.log(`[tenants] platform registry not readable (${error.message}) — migrating public + template only`);
  } finally {
    await client.end();
  }

  let failed = 0;
  for (const schema of [...schemas].sort()) {
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, 'migrate-all.js'), database, `--schema=${schema}`],
      { stdio: 'inherit', env: process.env },
    );
    if (result.status !== 0) {
      failed += 1;
      console.error(`[tenants] ❌ ${schema}`);
    } else {
      console.log(`[tenants] ✓ ${schema}`);
    }
  }
  console.log(failed ? `\n❌ ${failed} مخطط فشل` : `\n✅ تم ترحيل ${schemas.size} مخططًا`);
  process.exitCode = failed ? 1 : 0;
})();
