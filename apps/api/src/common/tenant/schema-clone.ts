import { PoolClient } from 'pg';
import { assertSafeSchemaName } from './tenant-context';

/**
 * Portable schema clone.
 *
 * A new company's schema is a byte-for-byte copy of the tenant template: the
 * same tables, indexes, constraints, views, triggers and sequences, plus the
 * reference data (permissions, chart of accounts, settings, …).
 *
 * `CREATE SCHEMA … TEMPLATE …` would be a one-liner, but it is not portable —
 * PostgreSQL-in-WASM (PGlite, the local development database) does not
 * implement it, so the local and the production behaviour would diverge. This
 * module therefore builds the clone from the catalog, which works identically
 * on every PostgreSQL the project runs on.
 *
 * The whole clone is one transaction: a failure leaves no half-built schema.
 */

export interface CloneReport {
  tables: number;
  views: number;
  sequences: number;
  functions: number;
  triggers: number;
  foreignKeys: number;
  rows: number;
  /** Set when the source schema had no tables (nothing to clone). */
  empty: boolean;
}

interface TableInfo {
  name: string;
}

interface SequenceInfo {
  name: string;
  /**
   * `pg_depend.deptype`:
   *   `a` = auto (a `serial` column — the sequence must be created by hand),
   *   `i` = internal (an `identity` column — `LIKE … INCLUDING IDENTITY`
   *   creates its sequence).
   */
  ownership: string | null;
  table: string | null;
  column: string | null;
  // Read as text: a bigint sequence's MAXVALUE (2^63−1) loses precision as a
  // JS number and would be written back rounded, out of range for bigint.
  start: string;
  increment: string;
  min: string;
  max: string;
  cycle: boolean;
  cache: string;
}

/** Quotes an identifier for SQL. The names come from the catalog, but they are
 *  still escaped so a hostile name can never break out of the statement. */
function quote(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Rewrites every reference to the source schema so it points at the target.
 *
 * `pg_get_constraintdef` / `pg_get_viewdef` / `pg_get_functiondef` print the
 * schema explicitly whenever the relation is not visible in the current
 * `search_path` — which is exactly our case, so the printed text has to be
 * patched. The replacement only fires on an identifier boundary, so a longer
 * name that merely starts with the schema name is left alone.
 *
 * (The schema names are built by this application, and the catalog never
 * stores a schema name inside a string literal, so nothing else can match.)
 */
function retarget(sql: string, source: string, target: string): string {
  const pattern = new RegExp(`(^|[^A-Za-z0-9_$])(${source})\\.`, 'g');
  return sql.replace(pattern, (_match, boundary: string) => `${boundary}${target}.`);
}

async function rows<T = any>(client: PoolClient, sql: string, params: any[] = []): Promise<T[]> {
  const result = await client.query(sql, params);
  return result.rows as T[];
}

/**
 * Clones `sourceSchema` into `targetSchema`.
 *
 * @param copyData when false only the structure is created (used to build the
 *                 tenant template from the default installation).
 */
export async function cloneSchema(
  client: PoolClient,
  sourceSchema: string,
  targetSchema: string,
  options: { copyData?: boolean } = {},
): Promise<CloneReport> {
  const copyData = options.copyData !== false;
  assertSafeSchemaName(sourceSchema);
  assertSafeSchemaName(targetSchema);
  if (sourceSchema === targetSchema) {
    throw new Error('مخطط المصدر والمخطط الهدف متطابقان');
  }

  const report: CloneReport = {
    tables: 0, views: 0, sequences: 0, functions: 0,
    triggers: 0, foreignKeys: 0, rows: 0, empty: false,
  };

  // Opt-in timing — `WASEL_CLONE_TIMING=1` prints how long every phase of the
  // clone took. Useful when a registration feels slow on a managed database.
  const timing = { last: Date.now() };
  const mark = (label: string) => {
    if (!process.env.WASEL_CLONE_TIMING) return;
    const now = Date.now();
    // eslint-disable-next-line no-console
    console.log(`[clone] ${label}: ${now - timing.last}ms`);
    timing.last = now;
  };

  // The catalog prints a relation *unqualified* whenever it is visible in the
  // current `search_path` — and the default path contains `public`, the
  // default company. That would silently point every cloned foreign key at
  // the wrong schema. An empty search_path forces fully qualified names,
  // which `retarget()` then rewrites to the target schema.
  //
  // `SET LOCAL` only works inside a transaction, so the clone must run in
  // one — that is also what makes it atomic.
  const previousPath = await client.query<{ search_path: string }>('SHOW search_path');
  await client.query(`SET LOCAL search_path TO ''`);
  const afterPath = await client.query<{ search_path: string }>('SHOW search_path');
  // PostgreSQL reports an empty path as `""` (an empty identifier).
  const path = (afterPath.rows[0]?.search_path ?? '').trim();
  if (path !== '' && path !== '""') {
    throw new Error('نسخ المخطط يجب أن يتم داخل معاملة (transaction) واحدة');
  }
  const restorePath = previousPath.rows[0]?.search_path ?? '"$user", public';
  try {
    return await runClone(client, sourceSchema, targetSchema, copyData, report, mark);
  } finally {
    // `set_config(..., true)` is the parameterised form of `SET LOCAL` — the
    // value comes straight from `SHOW`, so it is never interpolated into SQL.
    await client
      .query(`SELECT set_config('search_path', $1::text, true)`, [restorePath])
      .catch(() => undefined);
  }
}

async function runClone(
  client: PoolClient,
  sourceSchema: string,
  targetSchema: string,
  copyData: boolean,
  report: CloneReport,
  mark: (label: string) => void,
): Promise<CloneReport> {

  // ------------------------------------------------------------------ //
  // 1. Read the source structure
  // ------------------------------------------------------------------ //
  const tables: TableInfo[] = await rows<TableInfo>(
    client,
    `SELECT c.relname AS name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1::text AND c.relkind = 'r' AND c.relpersistence = 'p'
      ORDER BY c.relname`,
    [sourceSchema],
  );

  if (tables.length === 0) {
    report.empty = true;
    return report;
  }

  const views = await rows<{ name: string; def: string }>(
    client,
    `SELECT c.relname AS name, pg_get_viewdef(c.oid) AS def
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1::text AND c.relkind = 'v'
      ORDER BY c.relname`,
    [sourceSchema],
  );

  const viewColumns = await rows<{ view: string; cols: string }>(
    client,
    `SELECT c.relname AS view,
            string_agg('"' || replace(a.attname, '"', '""') || '"', ', ' ORDER BY a.attnum) AS cols
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = $1::text AND c.relkind = 'v'
      GROUP BY c.relname`,
    [sourceSchema],
  );

  const sequences = await rows<SequenceInfo>(
    client,
    `SELECT c.relname AS name,
            d.deptype AS ownership,
            t.relname AS table,
            a.attname AS column,
            s.seqstart::text AS "start", s.seqincrement::text AS "increment",
            s.seqmin::text AS "min", s.seqmax::text AS "max",
            s.seqcycle AS cycle, s.seqcache::text AS cache
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_depend d
              ON d.objid = c.oid AND d.classid = 'pg_class'::regclass
             AND d.refclassid = 'pg_class'::regclass
       LEFT JOIN pg_class t ON t.oid = d.refobjid
       LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
       LEFT JOIN pg_sequence s ON s.seqrelid = c.oid
      WHERE n.nspname = $1::text AND c.relkind = 'S'
      ORDER BY c.relname`,
    [sourceSchema],
  );

  const functions = await rows<{ def: string }>(
    client,
    `SELECT pg_get_functiondef(p.oid) AS def
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1::text
      ORDER BY p.proname`,
    [sourceSchema],
  );

  const triggers = await rows<{ def: string }>(
    client,
    `SELECT pg_get_triggerdef(t.oid) AS def
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1::text AND NOT t.tgisinternal
      ORDER BY t.tgname`,
    [sourceSchema],
  );

  const foreignKeys = await rows<{ name: string; table: string; def: string }>(
    client,
    `SELECT con.conname AS name, t.relname AS table, pg_get_constraintdef(con.oid) AS def
       FROM pg_constraint con
       JOIN pg_class t ON t.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = con.connamespace
      WHERE n.nspname = $1::text AND con.contype = 'f'
      ORDER BY t.relname, con.conname`,
    [sourceSchema],
  );

  // Serial columns point at a sequence with a `nextval` default; the copy of
  // the table inherits that literal, so it is repointed at the target's own
  // sequence once it exists.
  const serialColumns = await rows<{ table: string; column: string; default: string }>(
    client,
    `SELECT c.relname AS table, a.attname AS column, pg_get_expr(d.adbin, d.adrelid) AS default
       FROM pg_attrdef d
       JOIN pg_class c ON c.oid = d.adrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE n.nspname = $1::text AND pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%'
      ORDER BY c.relname, a.attname`,
    [sourceSchema],
  );

  mark('read the source structure');

  // ------------------------------------------------------------------ //
  // 2. Build the DDL script
  // ------------------------------------------------------------------ //
  const script: string[] = [];
  script.push(`CREATE SCHEMA IF NOT EXISTS ${quote(targetSchema)};`);

  for (const table of tables) {
    script.push(
      `CREATE TABLE ${quote(targetSchema)}.${quote(table.name)} (LIKE ${quote(sourceSchema)}.${quote(table.name)} INCLUDING ALL);`,
    );
  }
  report.tables = tables.length;

  // Standalone (serial) sequences are not copied by `LIKE` — only the default
  // expression that points at them. Identity sequences *are* created by
  // `INCLUDING IDENTITY`, so they are skipped here.
  // `pg_depend.deptype`: `a` = auto (serial column), `i` = internal (identity).
  const serialSequences = sequences.filter((s) => s.ownership === 'a');
  for (const seq of serialSequences) {
    script.push(
      `CREATE SEQUENCE ${quote(targetSchema)}.${quote(seq.name)}` +
        ` INCREMENT BY ${seq.increment} MINVALUE ${seq.min} MAXVALUE ${seq.max}` +
        ` START WITH ${seq.start} CACHE ${seq.cache}${seq.cycle ? ' CYCLE' : ''};`,
    );
    if (seq.table && seq.column) {
      script.push(
        `ALTER SEQUENCE ${quote(targetSchema)}.${quote(seq.name)} OWNED BY ${quote(targetSchema)}.${quote(seq.table)}.${quote(seq.column)};`,
      );
    }
  }
  report.sequences = serialSequences.length;

  for (const column of serialColumns) {
    const owner = sequences.find((s) => s.ownership === 'a' && s.table === column.table && s.column === column.column);
    if (!owner) continue;
    script.push(
      `ALTER TABLE ${quote(targetSchema)}.${quote(column.table)}` +
        ` ALTER COLUMN ${quote(column.column)} SET DEFAULT nextval('${quote(targetSchema)}.${quote(owner.name)}'::regclass);`,
    );
  }

  for (const fn of functions) {
    script.push(`${retarget(fn.def, sourceSchema, targetSchema)};`);
  }
  report.functions = functions.length;

  for (const trigger of triggers) {
    script.push(`${retarget(trigger.def, sourceSchema, targetSchema)};`);
  }
  report.triggers = triggers.length;

  for (const view of views) {
    const columns = viewColumns.find((v) => v.view === view.name)?.cols;
    const columnList = columns ? ` (${columns})` : '';
    script.push(
      `CREATE VIEW ${quote(targetSchema)}.${quote(view.name)}${columnList} AS ${retarget(view.def, sourceSchema, targetSchema)};`,
    );
  }
  report.views = views.length;

  await client.query(script.join('\n'));
  mark('create the structure');

  // ------------------------------------------------------------------ //
  // 3. Copy the data
  // ------------------------------------------------------------------ //
  if (copyData) {
    // Generated columns (`GENERATED ALWAYS AS … STORED`) are computed by the
    // database — writing them is an error, so they are left out of the copy.
    const columns = await rows<{ table: string; cols: string }>(
      client,
      `SELECT c.relname AS table,
              string_agg('"' || replace(a.attname, '"', '""') || '"', ', ' ORDER BY a.attnum) AS cols
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0
                            AND NOT a.attisdropped AND a.attgenerated = ''
        WHERE n.nspname = $1::text AND c.relkind = 'r'
        GROUP BY c.relname`,
      [sourceSchema],
    );
    // Every table is copied in one round trip: behind a managed pooler
    // (Supabase transaction mode) a round trip costs real latency, and 146
    // of them turned a registration into half a minute.
    const statements: string[] = [];
    for (const table of tables) {
      const list = columns.find((c) => c.table === table.name)?.cols;
      if (!list) continue;
      statements.push(
        `INSERT INTO ${quote(targetSchema)}.${quote(table.name)} (${list})` +
          ` SELECT ${list} FROM ${quote(sourceSchema)}.${quote(table.name)};`,
      );
    }
    if (statements.length) {
      await client.query(statements.join('\n'));
      report.rows = await countRows(client, targetSchema, tables);
    }
    mark('copy the data');
  }

  // ------------------------------------------------------------------ //
  // 4. Put the foreign keys in place
  // ------------------------------------------------------------------ //
  // The constraints come *after* the data: the copy may insert a row before
  // the table it points at has been filled, and adding the key afterwards
  // validates the copied rows in one go.
  if (foreignKeys.length) {
    await client.query(
      foreignKeys
        .map((fk) =>
          `ALTER TABLE ${quote(targetSchema)}.${quote(fk.table)} ADD CONSTRAINT ${quote(fk.name)} ${retarget(fk.def, sourceSchema, targetSchema)};`,
        )
        .join('\n'),
    );
  }
  report.foreignKeys = foreignKeys.length;
  mark('add the foreign keys');

  // ------------------------------------------------------------------ //
  // 5. Put the sequences where the data left them
  // ------------------------------------------------------------------ //
  // Only a clone *with* data has to move the counters: the copied rows
  // already consumed the source's numbers, so the target must continue after
  // them. A structure-only clone starts with fresh counters — copying the
  // source's `last_value` there would hand out ids that the new rows are
  // about to use (the template's first unit would get id 7, not id 1).
  if (copyData) {
    // Every identity sequence of the target is resolved in **one** query:
    // asking the catalog once per sequence meant 133 round trips, and behind
    // a managed pooler (Supabase transaction mode) that alone cost ten
    // seconds of the registration.
    const identities = await resolveIdentitySequences(client, targetSchema);
    const sync: string[] = [];
    for (const seq of sequences) {
      if (!seq.table || !seq.column) continue;
      const source = `${quote(sourceSchema)}.${quote(seq.name)}`;
      const target = seq.ownership === 'a'
        ? `${quote(targetSchema)}.${quote(seq.name)}`
        : identities.get(`${seq.table}.${seq.column}`);
      if (!target) continue;
      sync.push(
        `SELECT setval('${target}'::regclass, (SELECT last_value FROM ${source}), (SELECT is_called FROM ${source}));`,
      );
    }
    if (sync.length) await client.query(sync.join('\n'));
  }
  mark('sync the sequences');

  return report;
}

/**
 * Counts the rows a schema holds — one round trip for the whole schema.
 */
async function countRows(
  client: PoolClient,
  schema: string,
  tables: { name: string }[],
): Promise<number> {
  if (!tables.length) return 0;
  const sum = tables
    .map((t) => `(SELECT count(*) FROM ${quote(schema)}.${quote(t.name)})`)
    .join(' + ');
  const result = await rows<{ total: string }>(client, `SELECT (${sum})::bigint AS total`);
  return Number(result[0]?.total ?? 0);
}

/**
 * Finds the sequence every identity column owns in the target schema.
 *
 * `LIKE … INCLUDING IDENTITY` creates a *new* sequence whose name follows the
 * new table, so the source name cannot be reused — the catalog is asked
 * instead. The whole schema is resolved in one query: the map is keyed by
 * `table.column` and holds the quoted sequence name.
 */
async function resolveIdentitySequences(
  client: PoolClient,
  schema: string,
): Promise<Map<string, string>> {
  const result = await rows<{ table: string; column: string; name: string }>(
    client,
    `SELECT t.relname AS table, a.attname AS column, s.relname AS name
       FROM pg_class s
       JOIN pg_namespace sn ON sn.oid = s.relnamespace
       JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass
                       AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'i'
       JOIN pg_class t ON t.oid = d.refobjid
       JOIN pg_namespace tn ON tn.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE sn.nspname = $1::text AND tn.nspname = $1::text`,
    [schema],
  );
  const map = new Map<string, string>();
  for (const row of result) {
    map.set(`${row.table}.${row.column}`, `${quote(schema)}.${quote(row.name)}`);
  }
  return map;
}

/** True when the schema exists in the database. */
export async function schemaExists(client: PoolClient, schema: string): Promise<boolean> {
  const result = await rows<{ c: number }>(
    client,
    `SELECT count(*)::int AS c FROM pg_namespace WHERE nspname = $1::text`,
    [schema],
  );
  return Number(result[0]?.c ?? 0) > 0;
}
