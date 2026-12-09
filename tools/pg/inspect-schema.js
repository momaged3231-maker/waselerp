/* Inspects the structure of a schema so the portable tenant clone can be designed. */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', '..', 'apps', 'api', 'node_modules', 'pg'));

const SCHEMA = process.argv[2] ?? 'public';

(async () => {
  const client = new Client({
    host: process.env.PGHOST ?? 'localhost',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'postgres',
    password: process.env.PGPASSWORD ?? 'postgres',
    database: process.env.PGDATABASE ?? 'wasel',
  });
  await client.connect();

  const q = async (label, sql) => {
    const r = await client.query(sql);
    console.log(`\n=== ${label} (${r.rows.length}) ===`);
    console.log(JSON.stringify(r.rows, null, 1));
  };

  await q('views', `select table_name from information_schema.views where table_schema='${SCHEMA}' order by 1`);
  await q('sequences', `select sequencename, start_value, min_value, max_value, increment_by, cycle, cache_size from pg_sequences where schemaname='${SCHEMA}' order by 1`);
  await q('identity columns', `select table_name, column_name, identity_generation from information_schema.columns where table_schema='${SCHEMA}' and is_identity='YES' order by 1,2`);
  await q('serial-ish defaults (nextval)', `select table_name, column_name, column_default from information_schema.columns where table_schema='${SCHEMA}' and column_default like '%nextval%' order by 1,2`);
  await q('functions', `select p.proname, pg_get_function_identity_arguments(p.oid) args, l.lanname, p.prosrc, p.provolatile, p.prokind from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang where n.nspname='${SCHEMA}' order by 1`);
  await q('triggers', `select c.relname tbl, t.tgname, t.tgtype, pg_get_triggerdef(t.oid) def from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='${SCHEMA}' and not t.tgisinternal order by 1,2`);
  await q('fk sample', `select conname, conrelid::regclass::text tbl, pg_get_constraintdef(oid) def from pg_constraint where contype='f' and connamespace='${SCHEMA}'::regnamespace order by 2,1 limit 8`);
  await q('fk count', `select count(*)::int c from pg_constraint where contype='f' and connamespace='${SCHEMA}'::regnamespace`);
  await q('check constraints', `select count(*)::int c from pg_constraint where contype='c' and connamespace='${SCHEMA}'::regnamespace`);
  await q('index count', `select count(*)::int c from pg_indexes where schemaname='${SCHEMA}'`);
  await q('unique constraints count', `select count(*)::int c from pg_constraint where contype='u' and connamespace='${SCHEMA}'::regnamespace`);
  await q('materialized views', `select matviewname from pg_matviews where schemaname='${SCHEMA}'`);
  await q('row counts (non-empty tables)', `select c.relname, c.reltuples::bigint est from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='${SCHEMA}' and c.relkind='r' and c.reltuples > 0 order by c.reltuples desc`);
  await q('domains/enums/types', `select t.typname, t.typtype from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='${SCHEMA}' and t.typtype in ('e','d') `);
  await q('comments', `select count(*)::int c from pg_description d join pg_class c on c.oid=d.objoid join pg_namespace n on n.oid=c.relnamespace where n.nspname='${SCHEMA}'`);
  await q('rls', `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='${SCHEMA}' and c.relrowsecurity`);
  await q('view defs', `select c.relname, pg_get_viewdef(c.oid) def from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='${SCHEMA}' and c.relkind='v' order by 1`);
  await q('view columns', `select table_name, string_agg(column_name, ', ' order by ordinal_position) cols from information_schema.columns where table_schema='${SCHEMA}' and table_name in (select table_name from information_schema.views where table_schema='${SCHEMA}') group by table_name order by 1`);
  await q('exact row counts', `select 'permissions' t, count(*)::int c from "${SCHEMA}".permissions union all select 'roles', count(*)::int from "${SCHEMA}".roles union all select 'role_permissions', count(*)::int from "${SCHEMA}".role_permissions union all select 'gl_accounts', count(*)::int from "${SCHEMA}".gl_accounts union all select 'gl_mappings', count(*)::int from "${SCHEMA}".gl_mappings union all select 'app_settings', count(*)::int from "${SCHEMA}".app_settings union all select 'users', count(*)::int from "${SCHEMA}".users union all select 'branches', count(*)::int from "${SCHEMA}".branches union all select 'units', count(*)::int from "${SCHEMA}".units`);

  await client.end();
})().catch((e) => { console.error(e); process.exit(1); });
