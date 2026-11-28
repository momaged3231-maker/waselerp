/**
 * TD-53/54 Phase 3 — supplier claims (6 criteria), inline verification.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4076/api';
const PORT = Number(process.env.PGPORT ?? 5676);
let token = '', branchId = 1;
const results = [];
const check = (id, ok, detail) => { results.push({id, ok, detail}); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };
async function api(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // P3-01 schema
  const cols = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='supplier_claims'");
  const cn = cols.rows.map(r => r.column_name);
  const rcols = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='purchase_rejections'");
  check('P3-01 schema', ['journal_id','cancelled_at','cancel_reason','cancel_journal_id','client_request_id'].every(n=>cn.includes(n))
    && rcols.rows.map(r=>r.column_name).includes('claim_id'), `supplier_claims cols=${cn.length} rejection.claim_id=${rcols.rows.some(r=>r.column_name==='claim_id')}`);

  // clean seed has no parties — create a throwaway supplier
  const partyRes = await api('POST', '/parties', { name: 'P3 test supplier', partyType: 2, branchId });
  const partyId = partyRes.body.partyId;

  // P3-02 validation
  const badType = await api('POST', '/purchases/claims', { partyId, claimAmount: 10, claimType: 9 });
  check('P3-02 bad claim_type 400', badType.status === 400, `status=${badType.status}`);
  const noParty = await api('POST', '/purchases/claims', { claimAmount: 10 });
  check('P3-02 no party 400', noParty.status === 400, `status=${noParty.status}`);

  // P3-03 create + journal
  const key = `claim-${Date.now()}`;
  const first = await api('POST', '/purchases/claims', { partyId, claimAmount: 100, claimType: 2, notes: 'P3 test', clientRequestId: key });
  const jr = first.body.journalId ? await db.query(`SELECT j.source_type, COALESCE(SUM(l.debit),0) d, COALESCE(SUM(l.credit),0) c
      FROM gl_journals j JOIN gl_entries l ON l.journal_id=j.journal_id WHERE j.journal_id=$1 GROUP BY j.source_type`, [first.body.journalId]) : {rows:[]};
  const lines = first.body.journalId ? await db.query(`SELECT a.code, l.debit, l.credit FROM gl_entries l JOIN gl_accounts a ON a.account_id=l.account_id WHERE l.journal_id=$1 ORDER BY a.code`, [first.body.journalId]) : {rows:[]};
  check('P3-03 journal Dr 2108 / Cr 1104',
    first.status === 201 && jr.rows[0]?.source_type === 'supplier_claim' && Number(jr.rows[0]?.d) === 100 && Number(jr.rows[0]?.c) === 100
      && lines.rows.some(x=>x.code==='2108' && Number(x.debit)===100) && lines.rows.some(x=>x.code==='1104' && Number(x.credit)===100),
    JSON.stringify({status:first.status, journal:jr.rows[0], lines:lines.rows}));

  // P3-04 audit + idempotency + cancel
  const second = await api('POST', '/purchases/claims', { partyId, claimAmount: 100, claimType: 2, notes: 'P3 test', clientRequestId: key });
  const cnt = await db.query('SELECT COUNT(*)::int n FROM supplier_claims WHERE client_request_id=$1', [key]);
  check('P3-04 idempotency', first.status === 201 && second.status === 200 && String(first.body.claimId) === String(second.body.claimId) && cnt.rows[0].n === 1,
    `first=${first.status} second=${second.status} rows=${cnt.rows[0].n}`);
  const audit = await db.query("SELECT ip_address FROM activity_log WHERE action='supplier.claim.create' AND entity_id=$1", [String(first.body.claimId)]);
  check('P3-04 audit create ip', audit.rows.length === 1 && !!audit.rows[0].ip_address && audit.rows[0].ip_address !== 'unknown', JSON.stringify(audit.rows));
  const cancelled = await api('POST', `/purchases/claims/${first.body.claimId}/cancel`, { cancelReason: 'P3 cancel test' });
  const ca = await db.query("SELECT ip_address FROM activity_log WHERE action='supplier.claim.cancel' AND entity_id=$1", [String(first.body.claimId)]);
  check('P3-04 cancel + mirror + audit',
    cancelled.status === 201 && cancelled.body.status === 4 && !!cancelled.body.reverseJournalId && ca.rows.length === 1 && !!ca.rows[0].ip_address,
    JSON.stringify({cancel:cancelled.body, audit:ca.rows}));

  // P3-05 posting.ts diff checked outside; P3-06 smoke outside
  console.log(`\nRESULT ${results.filter(r=>r.ok).length}/${results.length}`);
  await db.end();
  process.exit(results.every(r=>r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
