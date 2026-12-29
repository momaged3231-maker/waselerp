/*
 * Fails when a migration in this branch is not yet applied to production.
 *
 *   DATABASE_URL=… node tools/pg/pending-migrations.js
 *
 * Why: on 2026-12-28 a merge shipped code that read a column its migration had
 * not added, and login answered 500 until somebody ran the migration by hand.
 * The rule "migrations go first" was a sentence in AGENTS.md, and a sentence
 * does not fail a pull request. This does: it reads the migration files in the
 * branch and the ledger production actually has (schema_migrations, the same
 * table tools/pg/migrate-all.js writes), and exits non-zero when the branch is
 * ahead of production in any schema.
 *
 * The order this enforces is expand-then-contract: an additive migration is
 * applied to production while the old code still runs, the code that needs it
 * merges afterwards. A migration that drops or narrows something cannot follow
 * that order safely, so it needs its own two-step release — apply the additive
 * half, ship the code, then remove the old column or table in a later merge.
 *
 * Read-only: it never writes to the database.
 */
const fs = require('fs');
const path = require('path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'db', 'migrations');

/** Same ordering as tools/pg/migrate-all.js: date prefix, then number, then name. */
function sortKey(file) {
  const m = file.match(/^(\d{4}-\d{2}-\d{2})-([a-z]*?)(\d*)(.*)\.sql$/i);
  if (!m) return [file, 0, file];
  return [m[1], Number(m[3] || 0), m[2] + m[4]];
}

function compare(a, b) {
  const ka = sortKey(a);
  const kb = sortKey(b);
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

function clientConfig() {
  const url = process.env.DATABASE_URL;
  if (url) {
    // The same TLS rule the API and the backup scripts use for managed hosts.
    const managed = /sslmode=require|pooler\.|supabase\.|neon\.tech|render\.com/i.test(url);
    return { connectionString: url.replace(/[?&]sslmode=[^&]*/g, ''), ssl: managed ? { rejectUnauthorized: false } : undefined };
  }
  return {
    host: process.env.PGHOST ?? 'localhost',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'postgres',
    password: process.env.PGPASSWORD ?? 'postgres',
    database: process.env.PGDATABASE ?? 'wasel',
  };
}

async function main() {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort(compare);

  if (!files.length) {
    console.error('::error::لا توجد ملفات ترحيل في db/migrations');
    process.exit(1);
  }

  const client = new Client(clientConfig());
  await client.connect();
  try {
    // Every schema the deploy can serve: the platform registry, the template
    // new companies are cloned from, and every company's own schema.
    const schemaRows = await client.query(
      `SELECT nspname FROM pg_namespace
        WHERE nspname = 'public' OR nspname = 'tenant_template' OR nspname LIKE 'tenant\\_%'
        ORDER BY nspname`,
    );
    const schemas = schemaRows.rows.map((row) => row.nspname);
    if (!schemas.includes('public')) {
      console.error('::error::لم يتم العثور على مخطط public في قاعدة البيانات');
      process.exit(1);
    }

    let failures = 0;
    for (const schema of schemas) {
      const ledger = await client.query(
        `SELECT 1 FROM information_schema.tables
          WHERE table_schema = $1 AND table_name = 'schema_migrations'`,
        [schema],
      );
      if (!ledger.rowCount) {
        // `public` must have a ledger; a company schema that predates the
        // ledger is reported but not treated as a blocker on its own.
        if (schema === 'public') {
          console.error(`::error::مخطط public ليس فيه جدول schema_migrations — لا يمكن التحقق من الترحيلات`);
          failures += 1;
        } else {
          console.log(`⚠️  ${schema}: لا يوجد دفتر schema_migrations (مخطط قديم) — تم تجاهله`);
        }
        continue;
      }

      const applied = new Set(
        (await client.query(`SELECT filename FROM "${schema}".schema_migrations`)).rows.map((r) => r.filename),
      );
      const missing = files.filter((f) => {
        const qualified = `migrations/${f}`;
        return !applied.has(qualified) && !applied.has(f);
      });

      if (missing.length && schema === 'tenant_template') {
        // The template is derived, not authoritative: the API rebuilds it from
        // the reference schema on boot when it detects the template is behind.
        // Reported, never a reason to block a pull request.
        console.log(`INFO tenant_template: ${missing.length} migrations not in the template yet - rebuilt when the API boots`);
        continue;
      }

      if (missing.length) {
        failures += 1;
        console.log(`❌ ${schema}: ${missing.length} ترحيل غير مطبَّق على الإنتاج`);
        for (const file of missing) console.log(`     - ${file}`);
        for (const file of missing) {
          console.log(`::error::الترحيل ${file} غير مطبَّق على مخطط ${schema} في الإنتاج — طبّقه قبل الدمج: DATABASE_URL=… node tools/pg/migrate-all-tenants.js`);
        }
      } else {
        console.log(`✅ ${schema}: كل الترحيلات مطبَّقة (${files.length})`);
      }
    }

    if (failures) {
      console.log('');
      console.log('الترتيب الصحيح: ترحيل إضافي على الإنتاج أولاً (الكود القديم يظل شغالاً)، ثم دمج الكود الذي يحتاجه.');
      process.exit(1);
    }
    console.log('');
    console.log('كل الترحيلات في هذا الفرع مطبَّقة على الإنتاج — الدمج آمن من ناحية المخطط.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`::error::فشل فحص الترحيلات: ${error.message}`);
  process.exit(1);
});
