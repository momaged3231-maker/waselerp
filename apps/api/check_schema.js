const { Client } = require('pg');
const client = new Client({ 
  connectionString: 'postgresql://postgres.lkrywkixijclebyjxxoo:v8PYrIdss1qTIhqN@aws-1-eu-west-2.pooler.supabase.com:6543/postgres', 
  ssl: { rejectUnauthorized: false } 
});

async function test() {
  await client.connect();
  const r = await client.query('SELECT nspname FROM pg_namespace WHERE nspname = $1', ['tenant_main']);
  console.log('tenant_main schema exists:', r.rows.length > 0);
  const r2 = await client.query('SELECT tenant_code, schema_name, company_name FROM platform.tenants');
  console.log('platform.tenants:', r2.rows);
  const r3 = await client.query('SELECT count(*) as c FROM pg_namespace WHERE nspname = $1', ['tenant_main']);
  console.log('pg_namespace count:', r3.rows[0].c);
  await client.end();
}
test().catch(console.error);