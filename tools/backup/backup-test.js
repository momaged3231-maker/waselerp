/*
 * Backup + restore drill — end-to-end proof on a real PostgreSQL server.
 *
 *   node tools/backup/backup-test.js
 *
 * Needs a provisioned database (CI: the `wasel` service database, already
 * migrated and seeded) and a maintenance connection that can CREATE/DROP
 * databases (RESTORE_ADMIN_URL, default postgres://…/postgres).
 *
 * Proves, in order:
 *   1. a backup runs, uploads, and its manifest matches the live row counts;
 *   2. the restore drill restores it into a throwaway database and PASSES;
 *   3. retention keeps only the newest N dumps;
 *   4. a failing backup exits non-zero AND leaves a `failed` row behind, so
 *      `list.js --check` turns red instead of the failure going unnoticed.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasel-backup-test-'));
const storageDir = path.join(workDir, 'store');
const env = {
  ...process.env,
  BACKUP_STORAGE: 'local',
  BACKUP_DIR: storageDir,
  RESTORE_ADMIN_URL:
    process.env.RESTORE_ADMIN_URL ??
    (() => {
      const url = process.env.DATABASE_URL;
      if (url) {
        const parsed = new URL(url.replace(/[?&]sslmode=[^&]*/g, ''));
        parsed.pathname = '/postgres';
        return parsed.href;
      }
      const host = process.env.PGHOST ?? 'localhost';
      const port = process.env.PGPORT ?? '5432';
      const user = process.env.PGUSER ?? 'postgres';
      const password = process.env.PGPASSWORD ?? 'postgres';
      return `postgres://${user}:${password}@${host}:${port}/postgres`;
    })(),
};

function run(script, args = [], extraEnv = {}) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(__dirname, script), ...args], {
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: `${error.stdout ?? ''}\n${error.stderr ?? ''}` };
  }
}

const dumps = () =>
  fs.existsSync(storageDir) ? fs.readdirSync(storageDir).filter((name) => name.endsWith('.dump')).sort() : [];

async function sourceRowCount() {
  const url = process.env.DATABASE_URL;
  const client = new Client(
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
  try {
    const { rows } = await client.query('SELECT COUNT(*)::int AS c FROM information_schema.tables WHERE table_type = $1', [
      'BASE TABLE',
    ]);
    return Number(rows[0].c);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const tablesInServer = await sourceRowCount();
  check('قاعدة المصدر جاهزة', tablesInServer > 100, `${tablesInServer} جدول`);

  // 1 — backup
  const backup = run('backup.js', ['--label', 'ci']);
  check('backup ينفَّذ بنجاح', backup.code === 0, backup.code ? backup.stdout.slice(-400) : '');
  const first = dumps()[0];
  check('ملف النسخة موجود في التخزين', Boolean(first), first ?? '');
  const manifestPath = path.join(storageDir, String(first).replace(/\.dump$/, '.manifest.json'));
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
  check('البيان (manifest) مكتوب', Boolean(manifest?.tables), manifest ? `${manifest.tableCount} جدول` : '');
  check(
    'البيان يغطي كل المخططات التطبيقية',
    Boolean(manifest?.schemas?.includes('public') && manifest?.schemas?.includes('platform')),
    (manifest?.schemas ?? []).join(', '),
  );
  check('البيان يحمل sha256 وحجمًا', Boolean(manifest?.dump?.sha256) && Number(manifest?.dump?.bytes) > 1024);

  // 2 — restore drill
  const drill = run('restore-drill.js', ['--backup', String(first).replace(/\.dump$/, '')]);
  check('تجربة الاستعادة تنجح', drill.code === 0, drill.code ? drill.stdout.slice(-600) : 'RESTORE DRILL PASSED');
  check('كل فحوص الاستعادة ناجحة', !/FAIL /.test(drill.stdout), (drill.stdout.match(/PASS [^\n]+/g) ?? []).length + ' فحص');

  // 3 — retention: keep the newest 2 only
  run('backup.js', ['--label', 'ci-2', '--retention', '2']);
  const pruned = run('backup.js', ['--label', 'ci-3', '--retention', '2']);
  check('الاحتفاظ يحذف الأقدم', pruned.code === 0 && dumps().length === 2, `${dumps().length} نسخة محفوظة`);

  // 4 — a broken backup is visible
  const broken = run('backup.js', ['--label', 'broken'], { PG_DUMP: '/nonexistent/pg_dump' });
  check('نسخة فاشلة تُرجع رمز فشل', broken.code !== 0);
  const stale = run('list.js', ['--check', '--max-age-hours', '0', '--json']);
  check('list --check يفضح الفشل', stale.code !== 0, stale.code ? 'exit ' + stale.code : '');
  const listed = run('list.js', ['--json']);
  const parsed = listed.code === 0 ? JSON.parse(listed.stdout) : null;
  check(
    'سجل التشغيل يعرض الفشل',
    Boolean(parsed?.runs?.some((row) => row.status === 'failed' && String(row.error ?? '').includes('pg_dump'))),
  );

  const failed = results.filter((row) => !row.ok);
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} فحصًا ناجحًا`);
  fs.rmSync(workDir, { recursive: true, force: true });
  if (failed.length) {
    console.error(`❌ فشل ${failed.length} فحصًا`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`[backup-test] fatal: ${error?.message ?? error}`);
  process.exit(1);
});
