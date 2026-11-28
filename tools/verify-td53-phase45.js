/**
 * TD-53/54 Phase 4+5 — settlement + AP→advance (6 criteria), inline.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4078/api';
const PORT = Number(process.env.PGPORT ?? 5678);
let token = '', branchId = 1;
const results = [];
const check = (id, ok, detail) => { results.push({id, ok}); console.log(`${ok?'PASS':'FAIL'} | ${id} | ${detail}`); };
async function api(method, p, body) {
  const r = await fetch(BASE+p, { method, headers: {'Content-Type':'application/json', Authorization:'Bearer '+token, 'x-branch-id':String(branchId)}, body: body?JSON.stringify(body):undefined });
  const t = await r.text(); let j; try{j=JSON.parse(t)}catch{j=t} return {status:r.status, body:j};
}
async function main() {
  const db = new Client({host:'127.0.0.1',port:PORT,user:'postgres',password:'postgres',database:'postgres'});
  await db.connect();
  const login = await api('POST','/auth/login',{userName:'admin',password:'admin123'});
  token = login.body.accessToken; branchId = login.body.activeBranchId||1;
  const party = (await api('POST','/parties',{name:'P45 supplier',partyType:2,branchId})).body.partyId;

  // P4-01 schema
  const cols = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='supplier_claims'");
  check('P4-01 schema', ['settlement_mode','settled_at','settlement_journal_id','settlement_ref'].every(n=>cols.rows.map(r=>r.column_name).includes(n)), `cols=${cols.rows.length}`);

  // P4-02 validation
  const badMode = await api('POST','/purchases/claims/1/settle',{mode:'bogus'});
  check('P4-02 bad mode 400', badMode.status===400, `status=${badMode.status}`);
  const c1 = (await api('POST','/purchases/claims',{partyId:party,claimAmount:100,claimType:2})).body;
  const cashNoAcc = await api('POST',`/purchases/claims/${c1.claimId}/settle`,{mode:'cash'});
  check('P4-02 cash without account 400', cashNoAcc.status===400, `status=${cashNoAcc.status}`);

  // helper to inspect a settlement journal
  async function journal(id, jid) {
    const r = await db.query(`SELECT j.source_type, COALESCE(SUM(l.debit),0) d, COALESCE(SUM(l.credit),0) c
      FROM gl_journals j JOIN gl_entries l ON l.journal_id=j.journal_id WHERE j.journal_id=$1 GROUP BY j.source_type`,[jid]);
    const lines = await db.query(`SELECT a.code,l.debit,l.credit FROM gl_entries l JOIN gl_accounts a ON a.account_id=l.account_id WHERE l.journal_id=$1 ORDER BY a.code`,[jid]);
    return {r:r.rows[0], lines:lines.rows};
  }

  // P4-03 replacement
  const cr = (await api('POST','/purchases/claims',{partyId:party,claimAmount:50,claimType:2})).body;
  const rep = await api('POST',`/purchases/claims/${cr.claimId}/settle`,{mode:'replacement'});
  const jrep = await journal(cr.claimId, rep.body.journalId);
  check('P4-03 replacement Dr1104/Cr2108', rep.status===201 && rep.body.status===5 && jrep.r?.source_type==='supplier_claim_replacement'
    && jrep.lines.some(x=>x.code==='1104'&&Number(x.debit)===50)&&jrep.lines.some(x=>x.code==='2108'&&Number(x.credit)===50),
    JSON.stringify(rep.body)+' '+JSON.stringify(jrep));

  // P4-03 cn + P4-05 double settle + audit
  const cc = (await api('POST','/purchases/claims',{partyId:party,claimAmount:200,claimType:1})).body;
  const cn = await api('POST',`/purchases/claims/${cc.claimId}/settle`,{mode:'cn'});
  const jcn = await journal(cc.claimId, cn.body.journalId);
  const double = await api('POST',`/purchases/claims/${cc.claimId}/settle`,{mode:'cn'});
  const audit = await db.query("SELECT ip_address, details FROM activity_log WHERE action='supplier.claim.settle' AND entity_id=$1",[String(cc.claimId)]);
  check('P4-03 cn Dr2101/Cr2108', cn.status===201 && cn.body.status===5 && jcn.lines.some(x=>x.code==='2101'&&Number(x.debit)===200)&&jcn.lines.some(x=>x.code==='2108'&&Number(x.credit)===200), JSON.stringify(jcn));
  check('P4-05 double settle 400 + audit', double.status===400 && audit.rows.length===1 && !!audit.rows[0].ip_address && String(audit.rows[0].details).includes('mode=cn'), JSON.stringify({dbl:double.status,audit:audit.rows}));

  // P4-04 AP→advance — after cn settles 200 against AP, AP should be negative (AP debited 200 with no source invoice)
  const adv = await db.query(`SELECT j.source_type, COALESCE(SUM(l.debit),0) d FROM gl_journals j JOIN gl_entries l ON l.journal_id=j.journal_id WHERE j.source_type='supplier_advance_from_ap' GROUP BY j.source_type`);
  check('P4-04 AP->advance journal', adv.rows.length===1 && Number(adv.rows[0].d)>0, JSON.stringify(adv.rows));

  // P4-03 cash
  const cacct = (await db.query("SELECT cash_account_id FROM cash_accounts LIMIT 1")).rows[0].cash_account_id;
  const cs = (await api('POST','/purchases/claims',{partyId:party,claimAmount:75,claimType:3})).body;
  const cash = await api('POST',`/purchases/claims/${cs.claimId}/settle`,{mode:'cash',cashAccountId:cacct});
  const jcash = await journal(cs.claimId, cash.body.journalId);
  check('P4-03 cash journal', cash.status===201 && jcash.lines.some(x=>x.code==='2108'&&Number(x.credit)===75), JSON.stringify(jcash));

  // P4-06 posting.ts diff + smoke checked outside
  console.log(`\nRESULT ${results.filter(r=>r.ok).length}/${results.length}`);
  await db.end();
  process.exit(results.every(r=>r.ok)?0:1);
}
main().catch(e=>{console.error(e.stack);process.exit(2)});
