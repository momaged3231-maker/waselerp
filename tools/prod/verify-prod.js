/* Production DB verification — pre (before wipe) / post (after setup).
 *   node tools/prod/verify-prod.js pre|post     (requires DATABASE_URL)
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));

function cfg() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL required');
  const managed = /sslmode=require|pooler\.|supabase\.|neon\.tech|render\.com/i.test(url);
  return { connectionString: url, ssl: managed ? { rejectUnauthorized: false } : undefined };
}

(async () => {
  const c = new Client(cfg());
  await c.connect();
  const one = async (s) => (await c.query(s)).rows[0];
  const mode = process.argv[2] || 'post';

  if (mode === 'pre') {
    const t = await one(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'`);
    console.log(`[pre] tables in target DB: ${t.n}`);
    const rows = await c.query(`SELECT relname n, n_live_tup v FROM pg_stat_user_tables ORDER BY n_live_tup DESC LIMIT 5`);
    for (const r of rows.rows) console.log(`   ${r.n}: ~${r.v} rows`);
    console.log('[pre] راجع الأرقام أعلاه قبل أي WIPE — هذه آخر فرصة للنسخ الاحتياطي.');
  } else {
    const checks = [
      ['tables (full schema)', `SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'`],
      ['users', `SELECT count(*)::int n FROM users`],
      ['branches', `SELECT count(*)::int n FROM branches`],
      ['gl_accounts', `SELECT count(*)::int n FROM gl_accounts`],
      ['gl_mappings', `SELECT count(*)::int n FROM gl_mappings`],
      ['cash_accounts', `SELECT count(*)::int n FROM cash_accounts`],
      ['warehouses', `SELECT count(*)::int n FROM warehouses`],
      ['tax_categories', `SELECT count(*)::int n FROM tax_categories`],
      ['units', `SELECT count(*)::int n FROM units`],
      ['invoices (expected 0)', `SELECT count(*)::int n FROM invoices`],
      ['parties (expected 0)', `SELECT count(*)::int n FROM parties`],
      ['items (expected 0)', `SELECT count(*)::int n FROM items`],
    ];
    for (const [label, s] of checks) {
      const r = await one(s);
      console.log(`   ${label}: ${r.n}`);
    }
    const admin = await c.query(`SELECT user_name FROM users WHERE user_name='admin'`);
    const root = await one(`SELECT code FROM gl_accounts WHERE code='1'`);
    console.log(`   admin user exists: ${admin.rows.length === 1 ? 'YES' : 'NO — SEED FAILED'}`);
    console.log(`   root account '1':  ${root ? root.code : 'MISSING — SEED FAILED'}`);
  }
  await c.end();
})().catch((e) => { console.error('[verify] FAILED:', e.message); process.exit(1); });
