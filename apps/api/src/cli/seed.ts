/*
 * Seeds baseline data: permissions, roles, admin user, branch, units, cash account, settings.
 *
 *   node dist/cli/seed.js [--schema=<name>]
 *
 * `--schema=<name>` seeds a company schema (or the tenant template) instead
 * of `public`. Every statement is schema-agnostic.
 *
 * The data itself lives in `seed-data.ts` so the API can seed the tenant
 * template in-process as well.
 */
import { Client } from 'pg';
import { seedCompany } from './seed-data';

// DATABASE_URL (managed DBs: Supabase pooler/Neon/Render) takes priority.
// TLS is forced for managed hosts — never put sslmode in the URL itself,
// newer pg treats sslmode=require as verify-full (see AGENTS.md §7).
const DATABASE_URL = process.env.DATABASE_URL;
const MANAGED_DB = /sslmode=require|pooler\.|supabase\.|neon\.tech|render\.com/i.test(DATABASE_URL ?? '');
const CONFIG = DATABASE_URL
  ? { connectionString: DATABASE_URL, ssl: MANAGED_DB ? { rejectUnauthorized: false } : undefined }
  : {
      host: process.env.PGHOST ?? 'localhost',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'postgres',
      password: process.env.PGPASSWORD ?? 'postgres',
      database: process.env.PGDATABASE ?? 'wasel',
    };

(async () => {
  const schemaArg = process.argv.find((a) => a.startsWith('--schema='));
  const schema = schemaArg ? schemaArg.slice('--schema='.length) : 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    console.error('[seed] invalid --schema value:', schema);
    process.exit(1);
  }

  const client = new Client(CONFIG);
  await client.connect();
  if (schema !== 'public') {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    console.log(`[seed] schema=${schema}`);
  }
  await client.query(`SET search_path TO "${schema}"`);

  await seedCompany(client);

  const counts = await client.query(
    `SELECT (SELECT count(*)::int FROM permissions) AS permissions,
            (SELECT count(*)::int FROM roles) AS roles,
            (SELECT count(*)::int FROM users) AS users,
            (SELECT count(*)::int FROM branches) AS branches`,
  );
  console.log('[seed] done', counts.rows[0]);
  await client.end();
})().catch((error) => {
  console.error('[seed] error:', error);
  process.exit(1);
});
