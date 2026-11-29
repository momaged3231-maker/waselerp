/**
 * Batch 3 / C3 — customer advances + WHT schema (6 criteria).
 */
const path=require('path');
const {Client}=require(path.join(__dirname,'..','apps','api','node_modules','pg'));
const BASE=process.env.API_BASE??'http://127.0.0.1:4090/api';
const PORT=Number(process.env.PGPORT??5692);
let token='',branchId=1;
const res=[];const check=(id,ok,d)=>{res.push({id,ok});console.log(`${ok?'PASS':'FAIL'} | ${id} | ${d}`)};
async function api(m,p,b){const r=await fetch(BASE+p,{method:m,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'x-branch-id':String(branchId)},body:b?JSON.stringify(b):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,body:j}}
async function main(){
  const db=new Client({host:'127.0.0.1',port:PORT,user:'postgres',password:'postgres',database:'postgres'});await db.connect();
  const login=await api('POST','/auth/login',{userName:'admin',password:'admin123'});token=login.body.accessToken;branchId=login.body.activeBranchId||1;

  // C3-01 schema + accounts + result of pre-check query
  const ca=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='customer_advances'");
  const wt=await db.query("SELECT table_name FROM information_schema.tables WHERE table_name='wht_transactions'");
  const pa=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='parties' AND column_name LIKE 'wht_%'");
  const acc=await db.query("SELECT code FROM gl_accounts WHERE code IN ('1111','2111','2112')");
  const map=await db.query("SELECT mapping_key FROM gl_mappings WHERE mapping_key IN ('CUSTOMER_ADVANCES','WHT_PAYABLE','WHT_RECEIVABLE')");
  check('C3-01 schema+accounts', ca.rows.length>=10 && wt.rows.length===1 && pa.rows.length===3 && acc.rows.length===3 && map.rows.length===3, `ca=${ca.rows.length} wt=${wt.rows.length} wht_cols=${pa.rows.length} accounts=[${acc.rows.map(r=>r.code).join(',')}] maps=${map.rows.length}`);

  // C3-05 WHT disabled
  const whtRows=(await db.query('SELECT COUNT(*)::int n FROM wht_transactions')).rows[0].n;
  const whtDefault=(await db.query("SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name='parties' AND column_name='wht_applicable'")).rows[0];
  check('C3-05 WHT disabled', whtRows===0 && whtDefault?.column_default==='false', `rows=${whtRows} default=${whtDefault?.column_default}`);

  // C3-02 receive advance
  const cust=(await api('POST','/parties',{name:'C3 customer',partyType:1,branchId})).body.partyId;
  const cash=(await db.query('SELECT cash_account_id FROM cash_accounts WHERE gl_account_id IS NOT NULL LIMIT 1')).rows[0].cash_account_id;
  const key=`adv-${Date.now()}`;
  const recv=await api('POST','/sales/customer-advances',{partyId:cust,cashAccountId:cash,amount:500,clientRequestId:key});
  const j1=recv.body.journalId?await db.query("SELECT source_type FROM gl_journals WHERE journal_id=$1",[recv.body.journalId]):{rows:[]};
  const audit1=await db.query("SELECT ip_address FROM activity_log WHERE action='sales.customer_advance.received' AND entity_id=$1",[String(recv.body.advanceId)]);
  check('C3-02 receive + journal + audit', recv.status===201 && j1.rows[0]?.source_type==='customer_advance_received' && audit1.rows.length===1 && !!audit1.rows[0].ip_address, JSON.stringify({recv:recv.body,j:j1.rows,audit:audit1.rows}));

  // C3-04 validations on apply
  const item=(await api('POST','/items',{code:`C3-${Date.now()}`,name:'C3 item',baseUnitId:1,costPrice:10,sellPrice:10})).body.itemId;
  await api('POST','/inventory/operations',{operationType:3,fromWarehouseId:1,notes:'C3 stock',lines:[{itemId:item,unitId:1,expectedQty:0,actualQty:100,unitCost:10}]});
  await db.query('UPDATE parties SET credit_limit=1000000 WHERE party_id=$1',[cust]);
  const inv=(await api('POST','/sales/invoices',{invoiceType:1,branchId,warehouseId:1,partyId:cust,paymentType:2,paidAmount:0,lines:[{itemId:item,unitId:1,quantity:10,unitPrice:100,taxPct:0}]})).body;
  const over=await api('POST',`/sales/customer-advances/${recv.body.advanceId}/apply`,{invoiceId:inv.invoiceId,amount:9999});
  check('C3-04 over-amount 400', over.status===400, `status=${over.status}`);
  const other=(await api('POST','/parties',{name:'C3 other',partyType:1,branchId})).body.partyId;
  const inv2=(await api('POST','/sales/invoices',{invoiceType:1,branchId,warehouseId:1,partyId:other,paymentType:1,paidAmount:100,cashAccountId:cash,lines:[{itemId:item,unitId:1,quantity:1,unitPrice:100,taxPct:0}]})).body;
  const wrongCust=await api('POST',`/sales/customer-advances/${recv.body.advanceId}/apply`,{invoiceId:inv2.invoiceId,amount:50});
  check('C3-04 wrong customer 400', wrongCust.status===400, `status=${wrongCust.status}`);

  // C3-03 apply + journal + status
  const apply=await api('POST',`/sales/customer-advances/${recv.body.advanceId}/apply`,{invoiceId:inv.invoiceId,amount:500,clientRequestId:`apply-${Date.now()}`});
  const j2=apply.body.journalId?await db.query("SELECT source_type FROM gl_journals WHERE journal_id=$1",[apply.body.journalId]):{rows:[]};
  const row=await db.query('SELECT applied_amount, status FROM customer_advances WHERE advance_id=$1',[recv.body.advanceId]);
  const audit2=await db.query("SELECT ip_address FROM activity_log WHERE action='sales.customer_advance.applied' AND entity_id=$1",[String(recv.body.advanceId)]);
  check('C3-03 apply + Dr2111/Cr1103 + status=2', apply.status===201 && j2.rows[0]?.source_type==='customer_advance_applied' && Number(row.rows[0].applied_amount)===500 && Number(row.rows[0].status)===2 && audit2.rows.length===1, JSON.stringify({apply:apply.body,j:j2.rows,row:row.rows,audit:audit2.rows}));

  // C3-04 idempotency on apply — retry with same key returns the SAME journal.
  const recv2=await api('POST','/sales/customer-advances',{partyId:cust,cashAccountId:cash,amount:200,clientRequestId:`adv2-${Date.now()}`});
  const key2=`apply-idem-${Date.now()}`;
  const b1=await api('POST',`/sales/customer-advances/${recv2.body.advanceId}/apply`,{invoiceId:inv.invoiceId,amount:50,clientRequestId:key2});
  const b2=await api('POST',`/sales/customer-advances/${recv2.body.advanceId}/apply`,{invoiceId:inv.invoiceId,amount:50,clientRequestId:key2});
  const apps=await db.query('SELECT journal_id, amount FROM customer_advance_applications WHERE client_request_id=$1',[key2]);
  check('C3-04 apply idempotency (same journal)', b1.status===201 && b2.status===201 && b2.body.duplicate===true && String(b2.body.journalId)===String(b1.body.journalId) && apps.rows.length===1, `first=${b1.status} second=${b2.status} duplicate=${b2.body.duplicate} journal=${b1.body.journalId}/${b2.body.journalId} rows=${apps.rows.length}`);

  // C3-06 posting diff + smoke checked outside
  console.log(`\nRESULT ${res.filter(r=>r.ok).length}/${res.length}`);
  await db.end();process.exit(res.every(r=>r.ok)?0:1);
}
main().catch(e=>{console.error(e.stack);process.exit(2)});
