/*
 * WaselERP — restore drill (a backup nobody restored is not a backup).
 *
 *   node tools/backup/restore-drill.js --backup <name|path> [--target <admin-url>]
 *                                      [--keep] [--json]
 *
 * What it proves, on a THROWAWAY database (never the source):
 *   1. the dump restores with pg_restore without errors;
 *   2. every app schema is back (public / platform / tenant_*);
 *   3. the migrations ledger came with it: `tools/pg/migrate-all.js` finds
 *      nothing new to apply, for `public` and for every tenant schema;
 *   4. row counts match the manifest table by table — no silently missing data.
 *
 * The throwaway database is dropped at the end unless --keep is passed.
 *
 * Env:
 *   RESTORE_ADMIN_URL   maintenance connection (default: postgres://…/postgres
 *                       derived from DATABASE_URL, else the local PG* defaults)
 *   BACKUP_STORAGE / BACKUP_DIR / SUPABASE_*   same as backup.js
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));
const { openStorage } = require('./storage');

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : true;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

function toolPath(envName, binary) {
  const explicit = process.env[envName];
  if (explicit) return explicit;
  try {
    return execFileSync('sh', ['-c', `command -v ${binary}`], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(`${binary} غير موجود — ثبّت postgresql-client أو اضبط ${envName}`);
  }
}

/** The connection that can CREATE/DROP databases, as an URL + parts. */
function adminTarget() {
  const explicit = process.env.RESTORE_ADMIN_URL ?? arg('target', null);
  const source = explicit && typeof explicit === 'string' ? explicit : process.env.DATABASE_URL;
  if (source) {
    const url = new URL(source.replace(/[?&]sslmode=[^&]*/g, ''));
    if (!explicit) url.pathname = '/postgres';
    return url;
  }
  const host = process.env.PGHOST ?? 'localhost';
  const port = process.env.PGPORT ?? '5432';
  const user = process.env.PGUSER ?? 'postgres';
  const password = process.env.PGPASSWORD ?? 'postgres';
  return new URL(`postgres://${user}:${password}@${host}:${port}/postgres`);
}

const sslFor = (url) => (/pooler\.|supabase\.|neon\.tech|render\.com/i.test(url.href) ? { rejectUnauthorized: false } : undefined);

async function withClient(url, database, work) {
  const target = new URL(url.href);
  if (database) target.pathname = `/${database}`;
  const client = new Client({ connectionString: target.href, ssl: sslFor(url) });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function loadBackup(storage, name) {
  if (name && fs.existsSync(name)) {
    const dump = fs.readFileSync(name);
    const manifestPath = name.replace(/\.dump$/, '.manifest.json');
    const manifest = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : null;
    return { dump, manifest, source: name };
  }
  const key = String(name ?? '').replace(/\.dump$/, '');
  if (!key) throw new Error('حدد النسخة: --backup <اسم النسخة أو مسار ملف .dump>');
  const dump = await storage.get(`${key}.dump`);
  let manifest = null;
  try {
    manifest = JSON.parse((await storage.get(`${key}.manifest.json`)).toString('utf8'));
  } catch {
    manifest = null;
  }
  return { dump, manifest, source: `${key}.dump` };
}

function repoMigrationCount() {
  const root = path.join(__dirname, '..', '..', 'db');
  const files = fs.readdirSync(path.join(root, 'migrations')).filter((f) => f.endsWith('.sql'));
  return files.length + 1; // + schema.postgres.sql
}

/** Best-effort row in platform.backup_runs of the SOURCE database, so the
 *  drill is as visible as the backup it proves. */
async function recordDrill(result, manifest) {
  let client = null;
  try {
    const url = process.env.DATABASE_URL;
    if (!url && !process.env.PGHOST) return;
    client = new Client(
      url
        ? { connectionString: url, ssl: /pooler\.|supabase\.|neon\.tech|render\.com/i.test(url) ? { rejectUnauthorized: false } : undefined }
        : {
            host: process.env.PGHOST ?? 'localhost',
            port: Number(process.env.PGPORT ?? 5432),
            user: process.env.PGUSER ?? 'postgres',
            password: process.env.PGPASSWORD ?? 'postgres',
            database: process.env.PGDATABASE ?? 'wasel',
          },
    );
    await client.connect();
    await client.query(
      `INSERT INTO platform.backup_runs
         (kind, status, object_key, table_count, row_count, storage, started_at, finished_at, details, error)
       VALUES ('restore_drill', $1::varchar, $2::text, $3::int, $4::bigint, $5::text, $6::timestamptz, now(), $7::jsonb, $8::text)`,
      [
        result.status,
        result.backup,
        manifest?.tableCount ?? null,
        manifest?.rowCount ?? null,
        process.env.BACKUP_STORAGE ?? 'local',
        result.at,
        JSON.stringify({ checks: result.checks, drillDatabase: result.drillDatabase, kept: result.kept, migrationsAppliedDuringDrill: result.migrationsAppliedDuringDrill }),
        result.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`).join(' · ').slice(0, 2000) || null,
      ],
    );
  } catch (error) {
    console.error(`[drill] تعذر تسجيل نتيجة الاستعادة في platform.backup_runs: ${error.message}`);
  } finally {
    await client?.end().catch(() => {});
  }
}

async function main() {
  const asJson = hasFlag('json');
  const keep = hasFlag('keep');
  const say = (...parts) => (asJson ? console.error('[drill]', ...parts) : console.log('[drill]', ...parts));
  const checks = [];
  const check = (name, ok, detail = '') => {
    checks.push({ name, ok: !!ok, detail });
    say(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  };

  const storage = openStorage(process.env.BACKUP_STORAGE ?? 'local');
  const backupName = arg('backup', process.env.BACKUP_NAME);
  const { dump, manifest, source } = await loadBackup(storage, backupName);
  say(`backup=${source} (${(dump.length / 1048576).toFixed(2)} MB)`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasel-drill-'));
  const dumpFile = path.join(tmpDir, 'restore.dump');
  fs.writeFileSync(dumpFile, dump);

  const admin = adminTarget();
  const drillDb = `wasel_drill_${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
  const pgRestore = toolPath('PG_RESTORE', 'pg_restore');
  const restoreMajor = Number((/(\d+)/.exec(execFileSync(pgRestore, ['--version'], { encoding: 'utf8' })) ?? [])[1] ?? 0);
  const dumpMajor = Number((/(\d+)/.exec(String(manifest?.server?.version ?? '')) ?? [])[1] ?? 0);
  if (dumpMajor && restoreMajor && dumpMajor !== restoreMajor) {
    console.error(`[drill] FAILED: pg_restore إصداره ${restoreMajor} والنسخة من سيرفر ${dumpMajor} — يجب التطابق`);
    process.exitCode = 1;
    return;
  }
  let created = false;
  let countsOk = false;
  let migrationsOk = false;
  try {
    await withClient(admin, null, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${drillDb}"`);
      await client.query(`CREATE DATABASE "${drillDb}" TEMPLATE template0`);
    });
    // A fresh database still carries an empty `public` schema (owned by
    // pg_database_owner since PG15); the dump recreates it itself, so drop it
    // first and the restore runs with zero ignored errors.
    await withClient(admin, drillDb, async (client) => {
      await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    });
    created = true;
    say(`throwaway database ${drillDb} created on ${admin.host}`);

    // 1 — restore
    let restoreError = null;
    try {
      execFileSync(pgRestore, ['--no-owner', '--no-privileges', '--dbname', (() => {
        const url = new URL(admin.href);
        url.pathname = `/${drillDb}`;
        return url.href;
      })(), dumpFile], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      restoreError = (error.stderr?.toString?.() ?? error.message ?? '').trim().slice(0, 2000);
    }
    check('pg_restore بلا أخطاء', !restoreError, restoreError ?? '');

    // 2 + 4 — schemas and row counts
    const counts = await withClient(admin, drillDb, async (client) => {
      const schemas = (
        await client.query(
          `SELECT nspname FROM pg_namespace
            WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
            ORDER BY nspname`,
        )
      ).rows.map((row) => String(row.nspname));
      const tables = (
        await client.query(
          `SELECT table_schema, table_name FROM information_schema.tables
            WHERE table_type = 'BASE TABLE'
              AND (table_schema = 'public' OR table_schema = 'platform' OR table_schema LIKE 'tenant\\_%')
            ORDER BY table_schema, table_name`,
        )
      ).rows;
      const perTable = {};
      for (const table of tables) {
        const counted = await client.query(
          `SELECT COUNT(*)::bigint AS c FROM "${table.table_schema}"."${table.table_name}"`,
        );
        perTable[`${table.table_schema}.${table.table_name}`] = Number(counted.rows[0].c);
      }
      return { schemas, perTable };
    });

    if (manifest) {
      const expectedSchemas = manifest.schemas ?? [];
      const missingSchemas = expectedSchemas.filter((schema) => !counts.schemas.includes(schema));
      check('كل المخططات موجودة', missingSchemas.length === 0, missingSchemas.join(', ') || `${expectedSchemas.length} schema`);

      const expected = manifest.tables ?? {};
      const mismatches = [];
      for (const [table, rows] of Object.entries(expected)) {
        const actual = counts.perTable[table];
        if (actual === undefined) mismatches.push(`${table}: مفقود`);
        else if (actual !== rows) mismatches.push(`${table}: متوقع ${rows} / فعلي ${actual}`);
      }
      const extra = Object.keys(counts.perTable).filter((table) => !(table in expected));
      check(
        'أعداد السطور مطابقة للبيان',
        mismatches.length === 0,
        mismatches.length ? mismatches.slice(0, 8).join(' · ') : `${Object.keys(expected).length} جدول`,
      );
      check('لا جداول زائدة', extra.length === 0, extra.slice(0, 5).join(', '));
      countsOk = mismatches.length === 0 && missingSchemas.length === 0;
    } else {
      say('تحذير: لا يوجد بيان (manifest) مع هذه النسخة — لا يمكن مقارنة أعداد السطور');
      countsOk = false;
    }

    // 3 — migrations ledger: re-running the repo's migrator must find nothing new
    const env = {
      ...process.env,
      PGHOST: admin.hostname,
      PGPORT: admin.port || '5432',
      PGUSER: decodeURIComponent(admin.username),
      PGPASSWORD: decodeURIComponent(admin.password),
      PGDATABASE: drillDb,
    };
    delete env.DATABASE_URL;
    const migrationErrors = [];
    let appliedNow = 0;
    const schemasToCheck = ['public', ...counts.schemas.filter((schema) => schema.startsWith('tenant_'))];
    for (const schema of schemasToCheck) {
      const args = [path.join(__dirname, '..', 'pg', 'migrate-all.js'), drillDb];
      if (schema !== 'public') args.push(`--schema=${schema}`);
      let output = '';
      try {
        output = execFileSync(process.execPath, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      } catch (error) {
        output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
        migrationErrors.push(`${schema}: ${String(error.message).slice(0, 200)}`);
      }
      if (/DONE WITH ERRORS/i.test(output)) migrationErrors.push(`${schema}: migrate-all رصد أخطاء`);
      const newly = (output.match(/\.\.\. OK/g) ?? []).length;
      if (newly > 0) appliedNow += newly;
      if (newly > 0) say(`  ${schema}: ${newly} migration(s) applied during the drill (backup predates them)`);
    }
    check('فحص الـ migrations نجح على النسخة المستعادة', migrationErrors.length === 0, migrationErrors.join(' · '));

    const expectedFiles = repoMigrationCount();
    const ledger = await withClient(admin, drillDb, async (client) => {
      const rows = [];
      for (const schema of schemasToCheck) {
        const result = await client.query(
          `SELECT COUNT(*)::int AS n FROM "${schema}".schema_migrations`,
        ).catch(() => null);
        rows.push({ schema, count: result ? Number(result.rows[0].n) : -1 });
      }
      return rows;
    });
    const ledgerShort = ledger.filter((row) => row.count < expectedFiles);
    check(
      'سجل الـ migrations مكتمل في كل مخطط',
      ledgerShort.length === 0,
      ledgerShort.length ? ledgerShort.map((r) => `${r.schema}: ${r.count}/${expectedFiles}`).join(' · ') : `${ledger.length} schema × ${expectedFiles} ملف`,
    );
    migrationsOk = migrationErrors.length === 0 && ledgerShort.length === 0;

    const ok = !restoreError && countsOk && migrationsOk;
    const result = {
      status: ok ? 'success' : 'failed',
      backup: source,
      drillDatabase: drillDb,
      kept: keep,
      checks,
      tables: manifest?.tableCount ?? null,
      rows: manifest?.rowCount ?? null,
      migrationsAppliedDuringDrill: appliedNow,
      at: new Date().toISOString(),
    };

    if (!keep && created) {
      await withClient(admin, null, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS "${drillDb}" WITH (FORCE)`);
      });
      say(`throwaway database ${drillDb} dropped`);
    }
    await recordDrill(result, manifest);
    if (asJson) console.log(JSON.stringify(result, null, 2));
    say(ok ? 'RESTORE DRILL PASSED' : 'RESTORE DRILL FAILED');
    if (!ok) process.exitCode = 1;
  } catch (error) {
    console.error(`[drill] FAILED: ${error?.message ?? error}`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (created && !keep && process.exitCode) {
      // best effort cleanup on the failure path too
      await withClient(admin, null, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS "${drillDb}" WITH (FORCE)`);
      }).catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(`[drill] fatal: ${error?.message ?? error}`);
  process.exit(1);
});
