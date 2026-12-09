/* Compares the tenant template's reference data between two databases. */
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
  const r = await c.query(
    `SELECT
      (SELECT count(*)::int FROM tenant_template.permissions) AS permissions,
      (SELECT count(*)::int FROM tenant_template.roles) AS roles,
      (SELECT count(*)::int FROM tenant_template.role_permissions) AS role_permissions,
      (SELECT count(*)::int FROM tenant_template.users) AS users,
      (SELECT count(*)::int FROM tenant_template.units) AS units,
      (SELECT count(*)::int FROM tenant_template.gl_accounts) AS gl_accounts,
      (SELECT count(*)::int FROM tenant_template.gl_mappings) AS gl_mappings,
      (SELECT count(*)::int FROM tenant_template.app_settings) AS settings,
      (SELECT count(*)::int FROM tenant_template.branches) AS branches,
      (SELECT count(*)::int FROM tenant_template.warehouses) AS warehouses,
      (SELECT count(*)::int FROM tenant_template.cash_accounts) AS cash_accounts,
      (SELECT count(*)::int FROM tenant_template.cash_categories) AS cash_categories,
      (SELECT count(*)::int FROM tenant_template.currencies) AS currencies,
      (SELECT count(*)::int FROM tenant_template.cost_centers) AS cost_centers,
      (SELECT count(*)::int FROM tenant_template.price_lists) AS price_lists,
      (SELECT count(*)::int FROM tenant_template.tax_categories) AS tax_categories,
      (SELECT count(*)::int FROM tenant_template.periods) AS periods,
      (SELECT count(*)::int FROM tenant_template.crm_sources) AS crm_sources;`,
  );
  console.log(JSON.stringify(r.rows[0], null, 1));
  await c.end();
})();
