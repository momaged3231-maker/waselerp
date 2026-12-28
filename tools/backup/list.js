/*
 * WaselERP — backup status: the visible list that makes a failure noticed.
 *
 *   node tools/backup/list.js [--limit 20] [--check] [--max-age-hours 30] [--json]
 *
 * Shows the recent backup runs (from platform.backup_runs, so failures that
 * never produced a file still show up) next to what is actually in storage
 * (size, age, sha). With --check it exits non-zero when the newest successful
 * backup is older than --max-age-hours or the newest run failed — that is the
 * signal to wire into monitoring.
 */
const path = require('node:path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));
const { openStorage } = require('./storage');

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : true;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

function connectionConfig() {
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
    database: process.env.PGDATABASE ?? 'wasel',
  };
}

const mb = (bytes) => `${(Number(bytes ?? 0) / 1048576).toFixed(2)} MB`;
const ageHours = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : Infinity);
const humanAge = (hours) => {
  if (!Number.isFinite(hours)) return '—';
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
};

async function main() {
  const asJson = hasFlag('json');
  const limit = Number(arg('limit', 20));
  const maxAgeHours = Number(arg('max-age-hours', process.env.BACKUP_MAX_AGE_HOURS ?? 30));

  const storage = openStorage(process.env.BACKUP_STORAGE ?? 'local');
  const objects = await storage.list('').catch((error) => {
    console.error(`[backup:list] تعذر قراءة التخزين: ${error.message}`);
    return [];
  });
  const dumpObjects = new Map(
    objects.filter((item) => item.key.endsWith('.dump')).map((item) => [item.key, item]),
  );

  let runs = [];
  let dbError = null;
  const client = new Client(connectionConfig());
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT run_id, kind, status, object_key, size_bytes, sha256, table_count, row_count,
              storage, started_at, finished_at, error
         FROM platform.backup_runs
        ORDER BY run_id DESC
        LIMIT $1::int`,
      [limit],
    );
    runs = rows;
  } catch (error) {
    dbError = error.message;
  } finally {
    await client.end().catch(() => {});
  }

  const rows = runs.map((run) => ({
    at: run.started_at,
    kind: run.kind,
    status: run.status,
    name: run.object_key ?? '—',
    size: run.size_bytes ? mb(run.size_bytes) : '—',
    tables: run.table_count ?? '—',
    rows: run.row_count ?? '—',
    age: humanAge(ageHours(run.started_at)),
    sha: run.sha256 ? String(run.sha256).slice(0, 12) : '—',
    error: run.error ?? null,
    inStorage: run.object_key ? dumpObjects.has(run.object_key) : false,
  }));

  const newestSuccess = runs.find((run) => run.status === 'success' && run.kind === 'backup');
  const newestDrill = runs.find((run) => run.status === 'success' && run.kind === 'restore_drill');
  const newestAge = newestSuccess ? ageHours(newestSuccess.started_at) : Infinity;
  const healthy = newestAge <= maxAgeHours && runs[0]?.status !== 'failed';

  const result = {
    storage: storage.kind,
    location: storage.location,
    healthy,
    newestSuccessAt: newestSuccess?.started_at ?? null,
    newestSuccessAgeHours: Number.isFinite(newestAge) ? Number(newestAge.toFixed(2)) : null,
    newestRestoreDrillAt: newestDrill?.started_at ?? null,
    maxAgeHours,
    runs: rows,
    dbError,
  };

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[backup:list] storage=${storage.kind} (${storage.location})`);
    if (dbError) console.log(`[backup:list] تعذر قراءة platform.backup_runs: ${dbError}`);
    console.log('');
    console.log('  العمر   الحالة    النوع            الحجم       الجداول  السطور   الاسم');
    for (const row of rows) {
      const status = String(row.status).padEnd(8);
      const kind = String(row.kind).padEnd(15);
      console.log(
        `  ${String(row.age).padEnd(6)} ${status} ${kind} ${String(row.size).padEnd(11)} ${String(row.tables).padEnd(8)} ${String(row.rows).padEnd(8)} ${row.name}${row.inStorage ? '' : ' (غير موجود في التخزين)'}`,
      );
      if (row.error) console.log(`          ↳ ${String(row.error).slice(0, 160)}`);
    }
    if (!rows.length) console.log('  (لا توجد نسخ مسجلة)');
    console.log('');
    console.log(
      `[backup:list] آخر نسخة ناجحة: ${result.newestSuccessAt ?? 'لا يوجد'} (${humanAge(newestAge)} — الحد ${maxAgeHours}h)`,
    );
    console.log(`[backup:list] آخر تجربة استعادة ناجحة: ${result.newestRestoreDrillAt ?? 'لا يوجد'}`);
    console.log(healthy ? '[backup:list] OK' : '[backup:list] STALE — النسخ الاحتياطي غير منتظم أو آخر محاولة فاشلة');
  }

  if (hasFlag('check') && !healthy) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`[backup:list] fatal: ${error?.message ?? error}`);
  process.exit(1);
});
