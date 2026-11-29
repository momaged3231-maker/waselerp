/**
 * Batch 2 / B2.1 — TD-71 (2108 → 1112 asset) + TD-72 (advance cash_account_id).
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4098/api';
const PORT = Number(process.env.PGPORT ?? 5692);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // B2.1-01/02 — 2108 gone, 1112 is an asset, mapping follows the unchanged account_id.
  const old = (await db.query("SELECT account_id FROM gl_accounts WHERE code='2108'")).rows;
  const nw = (await db.query("SELECT account_id, code, name, account_type AS type FROM gl_accounts WHERE code='1112'")).rows[0];
  const mapped = (await db.query("SELECT a.code FROM gl_mappings m JOIN gl_accounts a ON a.account_id=m.account_id WHERE m.mapping_key='SUPPLIER_CLAIM_RECEIVABLE'")).rows[0];
  check('B2.1-01/02 2108→1112 type=1, mapping intact', old.length === 0 && Number(nw?.type) === 1 && mapped?.code === '1112',
    JSON.stringify({ old, nw, mapped }));

  // B2.1-03 — column + full backfill, old rows keep GL 1101.
  const col = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='customer_advances' AND column_name='cash_account_id'")).rows;
  const miss = (await db.query('SELECT COUNT(*)::int AS n FROM customer_advances WHERE cash_account_id IS NULL')).rows[0].n;
  const oldOnes = (await db.query(`SELECT ca.advance_id, a.code FROM customer_advances ca
     JOIN cash_accounts cs ON cs.cash_account_id=ca.cash_account_id
     JOIN gl_accounts a ON a.account_id=cs.gl_account_id ORDER BY ca.advance_id LIMIT 3`)).rows;
  check('B2.1-03 column + backfill', col.length === 1 && miss === 0 && oldOnes.length > 0 && oldOnes.every(r => r.code === '1101'),
    JSON.stringify({ col: col.length, missing: miss, oldOnes }));

  // B2.1-04 — mandatory cash account + bank GL on the journal.
  const partyId = (await api('POST', '/parties', { name: `B21 ${Date.now()}`, partyType: 1, branchId })).body.partyId;
  const bankGl = (await db.query("SELECT account_id FROM gl_accounts WHERE code='1102'")).rows[0].account_id;
  const bankId = (await db.query(
    `INSERT INTO cash_accounts (branch_id,name,type,gl_account_id,is_active)
     VALUES ($1::int,$2,2,$3::int,true) RETURNING cash_account_id`,
    [branchId, `B21 bank ${Date.now()}`, bankGl])).rows[0].cash_account_id;
  noCash: {
    const r = await api('POST', '/sales/customer-advances', { partyId, amount: 100, clientRequestId: `b21-none-${Date.now()}` });
    check('B2.1-04 cash_account_id required', r.status === 400, `status=${r.status} ${JSON.stringify(r.body)}`);
  }
  const recv = await api('POST', '/sales/customer-advances', {
    partyId, amount: 300, cashAccountId: bankId, clientRequestId: `b21-bank-${Date.now()}`,
  });
  const jid = recv.body.journalId;
  const lines = jid ? (await db.query(
    `SELECT a.code, e.debit, e.credit FROM gl_entries e JOIN gl_accounts a ON a.account_id=e.account_id
      WHERE e.journal_id=$1 ORDER BY e.entry_id`, [jid])).rows : [];
  const stored = (await db.query('SELECT cash_account_id FROM customer_advances WHERE advance_id=$1', [recv.body.advanceId])).rows[0];
  check('B2.1-04 bank account → Dr 1102 / Cr 2111', recv.status === 201 && Number(stored?.cash_account_id) === Number(bankId)
    && lines.length === 2 && lines[0].code === '1102' && Number(lines[0].debit) === 300
    && lines[1].code === '2111' && Number(lines[1].credit) === 300,
    JSON.stringify({ recv: recv.body, lines, stored }));

  // B2.1-05/06 verified outside (git diff posting.ts + smoke).
  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
