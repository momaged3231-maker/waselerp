/*
 * Backfills the supplier subledger for documents posted before F4 (3269e03):
 * supplier credit notes and supplier claims wrote their GL journal and never
 * wrote the matching ledger_entries row, so AP moved and the supplier ledger
 * did not.
 *
 *   node tools/backfill-supplier-subledger.js --schema=tenant_79dytd            # dry run (default)
 *   node tools/backfill-supplier-subledger.js --schema=tenant_79dytd --apply    # writes
 *
 * Dry run prints every document that is missing a subledger row, the exact row
 * that would be inserted, and the payables reconciliation as it stands. --apply
 * runs db/backfill/2026-12-28-supplier-subledger.sql in one transaction and
 * prints the reconciliation again, so the operator sees the difference go to
 * zero. Idempotent: a second --apply inserts nothing.
 *
 * Connection comes from DATABASE_URL, or PGHOST/PGPORT/PGUSER/PGPASSWORD.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));

const BACKFILL_SQL = path.join(__dirname, '..', 'db', 'backfill', '2026-12-28-supplier-subledger.sql');

function safeSchema(name) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) {
    throw new Error(`--schema must be a valid identifier (got "${name}")`);
  }
  return name;
}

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

/** Same rows the SQL file inserts, selected without writing anything. */
const PREVIEW = `
  SELECT 'credit_note' AS document, cn.credit_note_no AS reference, cn.party_id, cn.branch_id,
         cn.cn_date AS entry_date, 1 AS direction, 3 AS entry_type,
         round(cn.subtotal + cn.tax_amount, 2) AS amount, cn.reason AS notes
    FROM supplier_credit_notes cn
   WHERE cn.gl_journal_id IS NOT NULL AND cn.status = 2
     AND NOT EXISTS (SELECT 1 FROM ledger_entries l
                      WHERE l.reference_no = cn.credit_note_no AND l.direction = 1 AND l.entry_type = 3)
  UNION ALL
  SELECT 'credit_note_cancel', cn.credit_note_no, cn.party_id, cn.branch_id,
         COALESCE(cn.cancelled_at::date, cn.cn_date), 2, 3,
         round(cn.subtotal + cn.tax_amount, 2), 'إلغاء: ' || COALESCE(cn.cancel_reason, '')
    FROM supplier_credit_notes cn
   WHERE cn.status = 3 AND cn.cancel_journal_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM ledger_entries l
                  WHERE l.reference_no = cn.credit_note_no AND l.direction = 1 AND l.entry_type = 3)
     AND NOT EXISTS (SELECT 1 FROM ledger_entries m
                      WHERE m.reference_no = cn.credit_note_no AND m.direction = 2 AND m.entry_type = 3)
  UNION ALL
  SELECT 'claim_settled_from_ap', c.claim_no, c.party_id, c.branch_id,
         COALESCE(c.settled_at::date, c.created_at::date), 1, 3,
         round(c.claim_amount, 2), 'سداد مطالبة من الذمم — ' || c.claim_no
    FROM supplier_claims c
   WHERE c.status = 5 AND c.settlement_mode = 2 AND c.settlement_journal_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM ledger_entries l
                      WHERE l.reference_no = c.claim_no AND l.direction = 1 AND l.entry_type = 3)
  UNION ALL
  SELECT 'claim_cancel', c.claim_no, c.party_id, c.branch_id,
         COALESCE(c.cancelled_at::date, c.created_at::date), 2, 3,
         round(c.claim_amount, 2), 'إلغاء: ' || COALESCE(c.cancel_reason, '')
    FROM supplier_claims c
   WHERE c.status = 4 AND c.cancel_journal_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM ledger_entries l
                  WHERE l.reference_no = c.claim_no AND l.direction = 1 AND l.entry_type = 3)
     AND NOT EXISTS (SELECT 1 FROM ledger_entries m
                      WHERE m.reference_no = c.claim_no AND m.direction = 2 AND m.entry_type = 3)
   ORDER BY 1, 2`;

/** Supplier subledger vs the AP control account (2101), the same comparison
 *  /accounting/reports/reconciliation makes, for the branch(es) it covers. */
const RECONCILIATION = `
  SELECT
    (SELECT COALESCE(SUM(CASE WHEN l.direction = 1 THEN l.amount ELSE -l.amount END), 0)
       FROM parties p JOIN ledger_entries l ON l.party_id = p.party_id
      WHERE p.party_type IN (2, 3)) AS supplier_ledger,
    (SELECT COALESCE(SUM(e.debit - e.credit), 0)
       FROM gl_entries e JOIN gl_accounts a ON a.account_id = e.account_id
      WHERE a.code = '2101') AS ap_control`;

(async () => {
  const schemaArg = process.argv.find((arg) => arg.startsWith('--schema='));
  if (!schemaArg) {
    console.error('usage: node tools/backfill-supplier-subledger.js --schema=<company schema> [--apply]');
    process.exit(1);
  }
  const schema = safeSchema(schemaArg.slice('--schema='.length));
  const apply = process.argv.includes('--apply');

  const client = new Client(clientConfig());
  await client.connect();
  try {
    await client.query(`SET search_path TO ${schema}`);
    const before = (await client.query(RECONCILIATION)).rows[0];
    const preview = (await client.query(PREVIEW)).rows;
    console.log(`[backfill] schema ${schema} — ${apply ? 'APPLY' : 'dry run'}`);
    console.log(`[backfill] reconciliation before: supplier ledger ${before.supplier_ledger} vs AP 2101 ${before.ap_control}`);
    console.log(`[backfill] rows that ${apply ? 'will be' : 'would be'} inserted: ${preview.length}`);
    for (const row of preview) console.log('  ', JSON.stringify(row));

    if (!apply) {
      console.log('[backfill] dry run only — re-run with --apply to write');
      return;
    }
    if (!preview.length) {
      console.log('[backfill] nothing to do: the subledger already has every row');
      return;
    }

    const sql = fs.readFileSync(BACKFILL_SQL, 'utf8');
    await client.query(sql);
    const after = (await client.query(RECONCILIATION)).rows[0];
    const left = (await client.query(PREVIEW)).rows;
    console.log(`[backfill] reconciliation after:  supplier ledger ${after.supplier_ledger} vs AP 2101 ${after.ap_control}`);
    console.log(`[backfill] rows still missing after the run: ${left.length}`);
  } finally {
    await client.end();
  }
})().catch((error) => {
  console.error('[backfill] error:', error.message);
  process.exit(1);
});
