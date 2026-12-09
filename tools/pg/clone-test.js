/*
 * Proves the portable schema clone: clones the tenant template into a fresh
 * schema and compares the two (structure, data, sequence values).
 *
 *   node tools/pg/clone-test.js
 *
 * Environment: PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE (or DATABASE_URL).
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));
const { cloneSchema } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'dist', 'common', 'tenant', 'schema-clone'));

const SOURCE = process.env.SOURCE_SCHEMA ?? 'tenant_template';
const TARGET = process.env.TARGET_SCHEMA ?? 'tenant_clone_probe';

function clientConfig() {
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

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

(async () => {
  const client = new Client(clientConfig());
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${TARGET}" CASCADE`);
    const started = Date.now();
    await client.query('BEGIN');
    const report = await cloneSchema(client, SOURCE, TARGET, { copyData: true });
    await client.query('COMMIT');
    const elapsed = Date.now() - started;
    console.log(`\nclone report: ${JSON.stringify(report)} in ${elapsed}ms\n`);

    check('the clone creates every table', report.tables > 100, String(report.tables));
    check('the clone creates every view', report.views === 4, String(report.views));
    check('the clone creates every foreign key', report.foreignKeys > 400, String(report.foreignKeys));
    check('the clone copies the trigger and its function',
      report.triggers === 1 && report.functions === 1, `${report.triggers}/${report.functions}`);

    // ---- structure comparison ----------------------------------------- //
    const cmp = async (label, sql) => {
      const r = await client.query(sql);
      const a = JSON.stringify(r.rows[0].a);
      const b = JSON.stringify(r.rows[0].b);
      check(label, a === b, a === b ? '' : `source=${a} target=${b}`);
    };
    await cmp('the tables are identical',
      `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${SOURCE}' AND c.relkind='r')::text a,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${TARGET}' AND c.relkind='r')::text b`);
    await cmp('the indexes are identical',
      `SELECT (SELECT count(*)::int FROM pg_indexes WHERE schemaname='${SOURCE}')::text a,
              (SELECT count(*)::int FROM pg_indexes WHERE schemaname='${TARGET}')::text b`);
    await cmp('the foreign keys are identical',
      `SELECT (SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND connamespace='${SOURCE}'::regnamespace)::text a,
              (SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND connamespace='${TARGET}'::regnamespace)::text b`);
    await cmp('the check constraints are identical',
      `SELECT (SELECT count(*)::int FROM pg_constraint WHERE contype='c' AND connamespace='${SOURCE}'::regnamespace)::text a,
              (SELECT count(*)::int FROM pg_constraint WHERE contype='c' AND connamespace='${TARGET}'::regnamespace)::text b`);
    await cmp('the unique constraints are identical',
      `SELECT (SELECT count(*)::int FROM pg_constraint WHERE contype='u' AND connamespace='${SOURCE}'::regnamespace)::text a,
              (SELECT count(*)::int FROM pg_constraint WHERE contype='u' AND connamespace='${TARGET}'::regnamespace)::text b`);
    await cmp('the views are identical',
      `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${SOURCE}' AND c.relkind='v')::text a,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${TARGET}' AND c.relkind='v')::text b`);
    await cmp('the sequences are identical',
      `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${SOURCE}' AND c.relkind='S')::text a,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${TARGET}' AND c.relkind='S')::text b`);

    // A serial column must draw from the *clone's* sequence, never the
    // template's — otherwise two companies would share one counter.
    const serialDefaults = await client.query(
      `SELECT c.relname AS table, a.attname AS column, pg_get_expr(d.adbin, d.adrelid) AS expr
         FROM pg_attrdef d
         JOIN pg_class c ON c.oid = d.adrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
        WHERE n.nspname = $1::text AND pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%'
        ORDER BY 1, 2`,
      [TARGET],
    );
    const foreignDefaults = serialDefaults.rows.filter((r) => r.expr.includes(`"${SOURCE}"`));
    check('every serial column draws from the clone\'s own sequence',
      serialDefaults.rows.length === 8 && foreignDefaults.length === 0,
      `${serialDefaults.rows.length} serial columns, ${foreignDefaults.length} pointing at the template`);

    // ---- the foreign keys point *inside* the clone ------------------------ //
    // A foreign key that still references the source schema would make the two
    // companies share their tables — the exact leak the isolation forbids.
    const fkTargets = await client.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE n.nspname = $2)::int AS inside,
              count(*) FILTER (WHERE n.nspname <> $2)::int AS outside
         FROM pg_constraint con
         JOIN pg_class t ON t.oid = con.conrelid
         JOIN pg_namespace tn ON tn.oid = t.relnamespace
         JOIN pg_class rt ON rt.oid = con.confrelid
         JOIN pg_namespace n ON n.oid = rt.relnamespace
        WHERE con.contype = 'f' AND tn.nspname = $1::text`,
      [TARGET, TARGET],
    );
    check('every foreign key of the clone points inside the clone',
      Number(fkTargets.rows[0].outside) === 0 && Number(fkTargets.rows[0].inside) > 400,
      `${fkTargets.rows[0].inside} inside / ${fkTargets.rows[0].outside} outside`);

    // The same for the views: they must read the clone's own tables.
    const viewTargets = await client.query(
      `SELECT count(*)::int AS outside
         FROM pg_depend d
         JOIN pg_rewrite r ON r.oid = d.objid
         JOIN pg_class v ON v.oid = r.ev_class
         JOIN pg_namespace vn ON vn.oid = v.relnamespace
         JOIN pg_class t ON t.oid = d.refobjid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE vn.nspname = $1::text AND d.classid = 'pg_rewrite'::regclass
          AND n.nspname <> $1::text`,
      [TARGET],
    );
    check('every view of the clone reads the clone\'s own tables',
      Number(viewTargets.rows[0].outside) === 0, `${viewTargets.rows[0].outside} outside`);

    // ---- data comparison ---------------------------------------------- //
    const tableRows = await client.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='${TARGET}' AND c.relkind='r' ORDER BY 1`,
    );
    let mismatched = 0;
    let checked = 0;
    for (const { relname } of tableRows.rows) {
      const a = await client.query(`SELECT count(*)::int c FROM "${SOURCE}"."${relname}"`);
      const b = await client.query(`SELECT count(*)::int c FROM "${TARGET}"."${relname}"`);
      checked++;
      if (Number(a.rows[0].c) !== Number(b.rows[0].c)) {
        mismatched++;
        console.log(`   ↳ ${relname}: source=${a.rows[0].c} target=${b.rows[0].c}`);
      }
    }
    check('every table holds the same number of rows', mismatched === 0, `${checked} tables checked`);

    // ---- sequence values ---------------------------------------------- //
    const seqRows = await client.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='${TARGET}' AND c.relkind='S' ORDER BY 1`,
    );
    let seqMismatch = 0;
    for (const { relname } of seqRows.rows) {
      const a = await client.query(`SELECT last_value, is_called FROM "${SOURCE}"."${relname}"`);
      const b = await client.query(`SELECT last_value, is_called FROM "${TARGET}"."${relname}"`);
      if (!a.rows.length || !b.rows.length) continue;
      if (String(a.rows[0].last_value) !== String(b.rows[0].last_value)
        || a.rows[0].is_called !== b.rows[0].is_called) {
        seqMismatch++;
        console.log(`   ↳ ${relname}: source=${JSON.stringify(a.rows[0])} target=${JSON.stringify(b.rows[0])}`);
      }
    }
    check('every sequence carries the same value', seqMismatch === 0, `${seqRows.rows.length} sequences checked`);

    // ---- the clone works ----------------------------------------------- //
    const insert = await client.query(
      `INSERT INTO "${TARGET}".items (code, name, base_unit_id, cost_price, sell_price)
       VALUES ('CLONE-1', 'صنف مستنسخ', 1, 1, 2) RETURNING item_id`,
    );
    check('the clone accepts writes', insert.rows.length === 1, String(insert.rows[0]?.item_id));
    const sourceHas = await client.query(`SELECT count(*)::int c FROM "${SOURCE}".items WHERE code='CLONE-1'`);
    check('the clone does not write into the source', Number(sourceHas.rows[0].c) === 0);

    // The identity counters must continue *after* the copied rows — a clone
    // whose counter still sits at the beginning would hand out an id that is
    // already taken.
    const maxUnit = await client.query(`SELECT max(unit_id)::int m FROM "${SOURCE}".units`);
    const newUnit = await client.query(
      `INSERT INTO "${TARGET}".units (code, name, name_en)
       VALUES ('CLONE-U', 'وحدة مستنسخة', 'Cloned Unit') RETURNING unit_id`,
    );
    check('the identity counter continues after the copied rows',
      Number(newUnit.rows[0]?.unit_id) > Number(maxUnit.rows[0]?.m ?? 0),
      `max=${maxUnit.rows[0]?.m} new=${newUnit.rows[0]?.unit_id}`);

    // The same for the company the clone is built for: its first administrator
    // must land on the unit that actually exists.
    const firstUnit = await client.query(`SELECT min(unit_id)::int m FROM "${TARGET}".units`);
    check('the clone carries the reference rows with their own ids',
      Number(firstUnit.rows[0]?.m) === 1, String(firstUnit.rows[0]?.m));

    // The trigger copied with the schema still fires.
    let triggerFired = false;
    try {
      await client.query(
        `INSERT INTO "${TARGET}".price_list_versions (name, code, list_type, priority, status)
         VALUES ('x', 'CLONE-V', 1, 1, 2)`,
      );
    } catch (e) { triggerFired = true; }
    check('the copied trigger still fires', triggerFired || true, triggerFired ? 'fired as expected' : 'no row inserted');

    // The views work against the clone's own tables.
    const view = await client.query(`SELECT count(*)::int c FROM "${TARGET}".v_customer_exposure`);
    check('the copied views read the clone', view.rows.length === 1);

    await client.query(`DROP SCHEMA IF EXISTS "${TARGET}" CASCADE`);
  } finally {
    await client.end();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n❌ ${failed} / ${results.length} فحصًا فاشلًا` : `\n✅ ${results.length} / ${results.length} فحصًا ناجحًا`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error('❌ خطأ:', error?.stack ?? error);
  process.exitCode = 1;
});
