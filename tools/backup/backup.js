/*
 * WaselERP — full database backup.
 *
 *   node tools/backup/backup.js [--label nightly] [--retention 14] [--storage local|supabase]
 *                               [--no-prune] [--json]
 *
 * What it does, in order (every step logged, any failure exits non-zero):
 *   1. connects with DATABASE_URL (or PG*) and discovers every application
 *      schema (public, platform, tenant_*) — system and Supabase-internal
 *      schemas are skipped;
 *   2. records a per-table row-count manifest (schema, table, rows) — this is
 *      what the restore drill compares against;
 *   3. pg_dump of exactly those schemas, custom format, compressed, no owner /
 *      no privileges (so it restores into any database);
 *   4. writes <stamp>.manifest.json next to the dump, both carrying the dump's
 *      sha256 and size;
 *   5. uploads dump + manifest to the storage driver (local dir or Supabase
 *      Storage bucket — somewhere other than the machine that made it);
 *   6. applies retention (keeps the newest N successful backups);
 *   7. records the run in platform.backup_runs (visible through list.js and
 *      GET /api/admin/backup/runs), success or failure.
 *
 * Safe on a live database: pg_dump takes one MVCC snapshot and only holds
 * ACCESS SHARE locks; nothing is written to the source.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));
const { openStorage } = require('./storage');

/** Schemas that are never ours: Postgres internals and Supabase platform ones. */
const IGNORED_SCHEMAS = new Set([
  'information_schema',
  'pg_catalog',
  'pg_toast',
  'auth',
  'storage',
  'realtime',
  'extensions',
  'graphql',
  'graphql_public',
  'vault',
  'pgsodium',
  'pgsodium_masks',
  'net',
  'cron',
  'supabase_migrations',
  'supabase_functions',
  '_realtime',
  '_analytics',
  'pgbouncer',
]);

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : true;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

function connectionConfig(database) {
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
    database: database ?? process.env.PGDATABASE ?? 'wasel',
  };
}

/** pg_dump / pg_restore must not be older than the server, or they refuse. */
function toolPath(envName, binary) {
  const explicit = process.env[envName];
  if (explicit) return explicit;
  try {
    return execFileSync('sh', ['-c', `command -v ${binary}`], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(
      `${binary} غير موجود على هذا الجهاز — ثبّت postgresql-client (نفس إصدار السيرفر أو أحدث) أو اضبط ${envName}`,
    );
  }
}

function versionMajor(output) {
  const match = /(\d+)(?:\.\d+)?/.exec(output ?? '');
  return match ? Number(match[1]) : 0;
}

async function discoverSchemas(client) {
  const { rows } = await client.query(
    `SELECT nspname FROM pg_namespace
      WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
      ORDER BY nspname`,
  );
  const names = rows
    .map((row) => String(row.nspname))
    .filter((name) => !IGNORED_SCHEMAS.has(name) && !name.startsWith('supabase'));
  // Keep the schemas this product owns. `public` is the MAIN company, `platform`
  // is the registry, every other company lives in `tenant_<code>`.
  return names.filter((name) => name === 'public' || name === 'platform' || name.startsWith('tenant_'));
}

/** Row counts per table, for every app schema — the drill's comparison base. */
async function tableCounts(client, schemas) {
  const counts = {};
  for (const schema of schemas) {
    const { rows } = await client.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = $1 AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
      [schema],
    );
    for (const row of rows) {
      const table = String(row.table_name);
      const counted = await client.query(
        `SELECT COUNT(*)::bigint AS c FROM "${schema}"."${table}"`,
      );
      counts[`${schema}.${table}`] = Number(counted.rows[0].c);
    }
  }
  return counts;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

/** Best-effort audit row: the backup must still count as done if this fails. */
async function recordRun(client, record) {
  if (!client) return;
  try {
    await client.query(
      `INSERT INTO platform.backup_runs
         (kind, status, object_key, size_bytes, sha256, table_count, row_count, storage, started_at, finished_at, details, error)
       VALUES ($1::varchar, $2::varchar, $3::text, $4::bigint, $5::text, $6::int, $7::bigint, $8::text, $9::timestamptz, now(), $10::jsonb, $11::text)`,
      [
        record.kind,
        record.status,
        record.objectKey ?? null,
        record.sizeBytes ?? null,
        record.sha256 ?? null,
        record.tableCount ?? null,
        record.rowCount ?? null,
        record.storage ?? null,
        record.startedAt,
        JSON.stringify(record.details ?? {}),
        record.error ?? null,
      ],
    );
  } catch (error) {
    console.warn(`[backup] تعذر تسجيل نتيجة النسخة في platform.backup_runs: ${error.message}`);
  }
}

async function main() {
  const startedAt = new Date();
  const label = String(arg('label', 'nightly'));
  const retention = Number(arg('retention', process.env.BACKUP_RETENTION ?? 14));
  const storageKind = String(arg('storage', process.env.BACKUP_STORAGE ?? 'local'));
  const asJson = hasFlag('json');
  const log = (...parts) => {
    if (!asJson) console.log('[backup]', ...parts);
    else console.error('[backup]', ...parts);
  };

  const storage = openStorage(storageKind);
  log(`storage=${storage.kind} (${storage.location})`);

  const client = new Client(connectionConfig());
  await client.connect();
  let dumpPath = null;
  try {
    const serverVersion = await client.query('SHOW server_version');
    const pgDump = toolPath('PG_DUMP', 'pg_dump');
    const clientMajor = versionMajor(execFileSync(pgDump, ['--version'], { encoding: 'utf8' }));
    const serverMajor = versionMajor(serverVersion.rows[0].server_version);
    // Not just "not older": a NEWER pg_dump writes settings the older server
    // rejects on restore (PG17's `transaction_timeout` against a 16 server was
    // exactly that), so the major versions must match.
    if (clientMajor !== serverMajor) {
      throw new Error(
        `pg_dump إصداره ${clientMajor} والسيرفر ${serverMajor} — لازم يتطابقا، وإلا فالنسخة لا تُستعاد على نفس السيرفر. ثبّت postgresql-client-${serverMajor} واضبط PG_DUMP على مساره.`,
      );
    }

    const schemas = await discoverSchemas(client);
    if (!schemas.length) throw new Error('لا توجد مخططات تطبيقية للنسخ');
    log(`schemas: ${schemas.join(', ')}`);

    const counts = await tableCounts(client, schemas);
    const tableCount = Object.keys(counts).length;
    const rowCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
    log(`tables=${tableCount} rows=${rowCount}`);

    const name = `${stamp(startedAt)}-${label}`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasel-backup-'));
    dumpPath = path.join(tmpDir, `${name}.dump`);

    // One consistent snapshot of the app's own schemas. --no-owner /
    // --no-privileges keep the dump restorable by any role on any server.
    // pg_dump must be told where the database is: the app connects with
    // DATABASE_URL, but pg_dump only reads PGHOST/PG* — without this it would
    // silently dump whatever answers on the local socket (or nothing).
    const dumpArgs = [
      '--format=custom',
      '--compress=6',
      '--no-owner',
      '--no-privileges',
      '--file',
      dumpPath,
      ...(process.env.DATABASE_URL ? [`--dbname=${process.env.DATABASE_URL}`] : []),
      ...schemas.flatMap((schema) => ['--schema', schema]),
    ];
    execFileSync(pgDump, dumpArgs, {
      env: process.env,
      stdio: ['ignore', 'ignore', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });

    const dump = fs.readFileSync(dumpPath);
    if (dump.length < 1024) throw new Error('ملف النسخة فارغ أو تالف');
    const dumpSha = sha256(dump);

    const manifest = {
      version: 1,
      name,
      kind: 'database-backup',
      createdAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      label,
      server: {
        version: serverVersion.rows[0].server_version,
        database: (await client.query('SELECT current_database() AS d')).rows[0].d,
      },
      schemas,
      tableCount,
      rowCount,
      tables: counts,
      dump: { file: `${name}.dump`, bytes: dump.length, sha256: dumpSha },
      status: 'success',
    };
    const manifestBody = Buffer.from(JSON.stringify(manifest, null, 2));

    await storage.put(`${name}.dump`, dump, 'application/octet-stream');
    await storage.put(`${name}.manifest.json`, manifestBody, 'application/json');
    log(`uploaded ${name}.dump (${(dump.length / 1048576).toFixed(2)} MB) sha256=${dumpSha.slice(0, 12)}`);

    // Retention: newest N successful dumps; a manifest only goes with its dump.
    let pruned = [];
    if (!hasFlag('no-prune') && retention > 0) {
      const listed = await storage.list('');
      const dumps = listed
        .filter((item) => item.key.endsWith('.dump'))
        .sort((a, b) => (a.key < b.key ? 1 : -1));
      for (const old of dumps.slice(retention)) {
        const oldName = old.key.replace(/\.dump$/, '');
        await storage.remove(old.key);
        await storage.remove(`${oldName}.manifest.json`);
        pruned.push(old.key);
      }
      if (pruned.length) log(`pruned ${pruned.length} backup(s) beyond retention=${retention}`);
    }

    await recordRun(client, {
      kind: 'backup',
      status: 'success',
      objectKey: `${name}.dump`,
      sizeBytes: dump.length,
      sha256: dumpSha,
      tableCount,
      rowCount,
      storage: storage.kind,
      startedAt: startedAt.toISOString(),
      details: { name, schemas, retention, pruned, manifestKey: `${name}.manifest.json` },
    });

    const result = {
      status: 'success',
      name,
      bytes: dump.length,
      sha256: dumpSha,
      tables: tableCount,
      rows: rowCount,
      schemas,
      storage: storage.kind,
      pruned,
    };
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else console.log(`[backup] DONE ${name}`);
  } catch (error) {
    const message = error?.message ?? String(error);
    console.error(`[backup] FAILED: ${message}`);
    await recordRun(client, {
      kind: 'backup',
      status: 'failed',
      storage: storage.kind,
      startedAt: startedAt.toISOString(),
      error: message,
    });
    process.exitCode = 1;
  } finally {
    if (dumpPath && fs.existsSync(path.dirname(dumpPath))) {
      fs.rmSync(path.dirname(dumpPath), { recursive: true, force: true });
    }
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`[backup] fatal: ${error?.message ?? error}`);
  process.exit(1);
});
