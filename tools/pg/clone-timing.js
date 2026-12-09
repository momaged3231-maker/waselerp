/*
 * Times the phases of the schema clone against a real database.
 *
 *   DATABASE_URL=… node tools/pg/clone-timing.js
 *
 * Clones the tenant template into a throwaway schema, prints the time each
 * phase took, then drops the throwaway schema again.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const { Client } = require(path.join(root, 'apps', 'api', 'node_modules', 'pg'));
const { cloneSchema } = require(path.join(root, 'apps', 'api', 'dist', 'common', 'tenant', 'schema-clone'));

const SOURCE = process.env.SOURCE_SCHEMA ?? 'tenant_template';
const TARGET = process.env.TARGET_SCHEMA ?? `tenant_timing_probe`;

/** Reads `apps/api/.env` so the probe can point at the managed database. */
function dotenvValue(key) {
  const file = path.join(root, 'apps', 'api', '.env');
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)\\s*$`));
    if (match) return match[1].replace(/^["']|["']$/g, '');
  }
  return undefined;
}

function config() {
  const url = process.env.DATABASE_URL ?? dotenvValue('DATABASE_URL');
  if (url) {
    const managed = /pooler\.|supabase\.|neon\.tech|render\.com/i.test(url);
    return {
      connectionString: url.replace(/[?&]sslmode=[^&]*/, ''),
      ssl: managed ? { rejectUnauthorized: false } : undefined,
    };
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
  const client = new Client(config());
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${TARGET}" CASCADE`);
    const started = Date.now();
    await client.query('BEGIN');
    const before = Date.now();
    await cloneSchema(client, SOURCE, TARGET, { copyData: true });
    const after = Date.now();
    await client.query('COMMIT');
    console.log(`clone total: ${after - before}ms`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('❌', error?.message ?? error);
    process.exitCode = 1;
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${TARGET}" CASCADE`).catch(() => undefined);
    await client.end();
  }
})();
