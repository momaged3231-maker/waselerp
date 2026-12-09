/* Removes every company except the default one (local test databases only). */
const { Client } = require('../../apps/api/node_modules/pg');
(async () => {
  const c = new Client({
    host: process.env.PGHOST ?? 'localhost',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'postgres',
    password: process.env.PGPASSWORD ?? 'postgres',
    database: process.env.PGDATABASE ?? 'wasel',
  });
  await c.connect();
  const keep = process.argv[2] ?? 'public';
  const rows = await c.query('select tenant_id, tenant_code, schema_name from platform.tenants');
  console.log('before:', JSON.stringify(rows.rows));
  for (const row of rows.rows) {
    if (row.schema_name === keep) continue;
    await c.query(`drop schema if exists "${row.schema_name}" cascade`);
  }
  const removed = await c.query('delete from platform.tenants where schema_name <> $1::text', [keep]);
  console.log('removed registry rows:', removed.rowCount);
  const left = await c.query('select nspname from pg_namespace where nspname like $1', ['tenant_%']);
  console.log('tenant schemas:', JSON.stringify(left.rows));
  await c.end();
})();
