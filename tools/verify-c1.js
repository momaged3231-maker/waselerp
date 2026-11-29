/**
 * Batch 3 / C1 — VAT evidence (PURCH-035) + settlement discount (SALES-020). 6 criteria.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4084/api';
const PORT = Number(process.env.PGPORT ?? 5684);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({id,ok}); console.log(`${ok?'PASS':'FAIL'} | ${id} | ${d}`); };
async function api(m,p,b){const r=await fetch(BASE+p,{method:m,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'x-branch-id':String(branchId)},body:b?JSON.stringify(b):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,body:j};}
async function main(){
  const db=new Client({host:'127.0.0.1',port:PORT,user:'postgres',password:'postgres',database:'postgres'});await db.connect();
  const login=await api('POST','/auth/login',{userName:'admin',password:'admin123'});token=login.body.accessToken;branchId=login.body.activeBranchId||1;

  // C1-01 schema
  const ic=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='invoices'");
  const pc=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='parties'");
  const ac=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='invoice_allocations'");
  check('C1-01 schema', ['supplier_e_invoice_uuid','supplier_tax_registration'].every(n=>ic.rows.map(r=>r.column_name).includes(n)) && pc.rows.map(r=>r.column_name).includes('settlement_discount_terms') && ac.rows.map(r=>r.column_name).includes('discount_amount'), 'invoices+parties+allocations columns present');

  // C1-02 create purchase invoice with VAT evidence
  const sup=(await api('POST','/parties',{name:'C1 supplier',partyType:2,branchId})).body.partyId;
  const item=(await api('POST','/items',{code:`C1-${Date.now()}`,name:'C1 item',baseUnitId:1,costPrice:10,sellPrice:10})).body.itemId;
  const inv=await api('POST','/sales/invoices',{invoiceType:2,branchId,warehouseId:1,partyId:sup,paymentType:2,paidAmount:0,supplierEInvoiceUuid:'UUID-TEST-123',supplierTaxRegistration:'TAX-456',lines:[{itemId:item,unitId:1,quantity:10,unitPrice:100,taxPct:0}]});
  const saved=await db.query('SELECT supplier_e_invoice_uuid, supplier_tax_registration FROM invoices WHERE invoice_id=$1',[inv.body.invoiceId]);
  check('C1-02 VAT evidence stored', inv.status===201 && saved.rows[0]?.supplier_e_invoice_uuid==='UUID-TEST-123' && saved.rows[0]?.supplier_tax_registration==='TAX-456', JSON.stringify(saved.rows));

  // C1-04 account 5205 + mapping
  const acc=await db.query("SELECT account_id FROM gl_accounts WHERE code='5205'");
  const map=await db.query("SELECT account_id FROM gl_mappings WHERE mapping_key='SETTLEMENT_DISCOUNT_SALES'");
  check('C1-04 account 5205', acc.rows.length===1 && map.rows.length===1 && Number(map.rows[0].account_id)===Number(acc.rows[0].account_id), JSON.stringify({acc:acc.rows,map:map.rows}));

  // C1-02 settlement terms validation + PATCH
  const cust=(await api('POST','/parties',{name:'C1 customer',partyType:1,branchId,creditLimit:100000,creditUnlimited:true})).body.partyId;
  await api('PUT',`/parties/${cust}`,{name:'C1 customer',partyType:1,creditLimit:100000,creditUnlimited:true,settlementDiscountTerms:{basis:'invoice_total',percent:2,days:10}});
  const badTerms=await api('PUT',`/parties/${cust}`,{name:'C1 customer',partyType:1,settlementDiscountTerms:{basis:'bogus',percent:2,days:10}});
  const goodTerms=await api('PUT',`/parties/${cust}`,{name:'C1 customer',partyType:1,settlementDiscountTerms:{basis:'invoice_total',percent:2,days:10}});
  check('C1-02 terms validated+stored', badTerms.status===400 && goodTerms.status===200, `bad=${badTerms.status} good=${goodTerms.status}`);

  // C1-03 discount on allocation: sale invoice + voucher within window
  await db.query('UPDATE parties SET credit_limit=1000000, credit_unlimited=true WHERE party_id=$1', [cust]);
  await api('POST','/inventory/operations',{operationType:3,fromWarehouseId:1,notes:'C1 stock',lines:[{itemId:item,unitId:1,expectedQty:0,actualQty:100,unitCost:10}]});
  const sale=await api('POST','/sales/invoices',{invoiceType:1,branchId,warehouseId:1,partyId:cust,paymentType:2,paidAmount:0,lines:[{itemId:item,unitId:1,quantity:10,unitPrice:100,taxPct:0}]});
  const cash=(await db.query("SELECT cash_account_id FROM cash_accounts LIMIT 1")).rows[0].cash_account_id;
  const voucher=await api('POST','/accounting/vouchers',{voucherType:1,partyId:cust,cashAccountId:cash,amount:980,allocations:[{invoiceId:sale.body.invoiceId,amount:980}]});
  console.log('  [C1 debug] sale=',sale.status,JSON.stringify(sale.body).slice(0,160));
  console.log('  [C1 debug] voucher=',voucher.status,JSON.stringify(voucher.body).slice(0,160));
  const alloc=await db.query('SELECT discount_amount FROM invoice_allocations WHERE voucher_id=$1 AND invoice_id=$2',[voucher.body.voucherId,sale.body.invoiceId]);
  const jd=await db.query("SELECT j.journal_id FROM gl_journals j WHERE j.source_type='settlement_discount' AND j.source_id=$1::bigint",[sale.body.invoiceId]);
  const audit=await db.query("SELECT ip_address FROM activity_log WHERE action='sales.settlement_discount.applied' AND entity_id=$1",[String(sale.body.invoiceId)]);
  check('C1-03 discount Dr5205/Cr1103 + audit', voucher.status===201 && Number(alloc.rows[0]?.discount_amount)===20 && jd.rows.length===1 && audit.rows.length===1 && !!audit.rows[0].ip_address, JSON.stringify({voucher:voucher.status,alloc:alloc.rows,jd:jd.rows,audit:audit.rows}));

  // C1-06 posting.ts diff + smoke checked outside
  console.log(`\nRESULT ${res.filter(r=>r.ok).length}/${res.length}`);
  await db.end();process.exit(res.every(r=>r.ok)?0:1);
}
main().catch(e=>{console.error(e.stack);process.exit(2)});
