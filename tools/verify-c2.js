/**
 * Batch 3 / C2 — SALES-026 tax categories (6 criteria), inline.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4088/api';
const PORT = Number(process.env.PGPORT ?? 5690);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({id,ok}); console.log(`${ok?'PASS':'FAIL'} | ${id} | ${d}`); };
async function api(m,p,b){const r=await fetch(BASE+p,{method:m,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'x-branch-id':String(branchId)},body:b?JSON.stringify(b):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j=t}return{status:r.status,body:j};}
async function main(){
  const db=new Client({host:'127.0.0.1',port:PORT,user:'postgres',password:'postgres',database:'postgres'});await db.connect();
  const login=await api('POST','/auth/login',{userName:'admin',password:'admin123'});token=login.body.accessToken;branchId=login.body.activeBranchId||1;

  // C2-01 schema + seed
  const cats=await db.query('SELECT code, rate::numeric AS rate, is_default FROM tax_categories ORDER BY tax_category_id');
  const cols=await db.query("SELECT column_name FROM information_schema.columns WHERE table_name IN ('items','parties','invoice_lines') AND column_name='tax_category_id'");
  check('C2-01 schema+seed', cats.rows.length===3 && cats.rows.find(r=>r.code==='standard')?.rate==='15.00' && cats.rows.find(r=>r.code==='standard')?.is_default===true && cols.rows.length===3, JSON.stringify(cats.rows)+' cols='+cols.rows.length);

  // C2-02 fallback resolution via direct helper
  const { resolveTaxCategory } = require(path.join(__dirname,'..','apps','api','dist','common','tax'));
  const ids = {}; for(const r of cats.rows) ids[r.code]=Number((await db.query('SELECT tax_category_id FROM tax_categories WHERE code=$1',[r.code])).rows[0].tax_category_id);
  await db.query('BEGIN');
  const r1=await resolveTaxCategory(db,{lineCategoryId:ids.zero});
  const r2=await resolveTaxCategory(db,{itemCategoryId:ids.exempt});
  const r3=await resolveTaxCategory(db,{partyCategoryId:ids.zero});
  const r4=await resolveTaxCategory(db,{});
  await db.query('ROLLBACK');
  check('C2-02 fallback line→item→party→default', r1.rate===0&&r2.rate===0&&r3.rate===0&&r4.rate===15, JSON.stringify([r1,r2,r3,r4]));

  // C2-04 GET + invalid FK on POST
  const list=await api('GET','/tax-categories');
  check('C2-04 GET tax-categories', list.status===200 && list.body.length===3, `status=${list.status} n=${list.body?.length}`);
  const item=(await api('POST','/items',{code:`C2-${Date.now()}`,name:'C2 item',baseUnitId:1,costPrice:10,sellPrice:10})).body.itemId;
  const badCat=await api('POST','/sales/invoices',{invoiceType:1,branchId,warehouseId:1,paymentType:1,paidAmount:0,lines:[{itemId:item,unitId:1,quantity:1,unitPrice:10,taxCategoryId:99999}]});
  check('C2-04 invalid FK 400', badCat.status===400, `status=${badCat.status}`);

  // C2-03 mixed invoice: standard 15% + exempt 0%
  await db.query('UPDATE items SET tax_category_id=$1 WHERE item_id=$2',[ids.standard,item]);
  await api('POST','/inventory/operations',{operationType:3,fromWarehouseId:1,notes:'C2 stock',lines:[{itemId:item,unitId:1,expectedQty:0,actualQty:100,unitCost:10}]});
  const mixed=await api('POST','/sales/invoices',{invoiceType:1,branchId,warehouseId:1,paymentType:1,paidAmount:0,lines:[
    {itemId:item,unitId:1,quantity:1,unitPrice:100,taxCategoryId:ids.standard},
    {itemId:item,unitId:1,quantity:1,unitPrice:100,taxCategoryId:ids.exempt},
  ]});
  const lines=await db.query('SELECT tax_pct, tax_amount, tax_category_id FROM invoice_lines WHERE invoice_id=$1 ORDER BY line_number',[mixed.body.invoiceId]);
  const vat=Number((await db.query('SELECT tax_amount FROM invoices WHERE invoice_id=$1',[mixed.body.invoiceId])).rows[0].tax_amount);
  check('C2-03 mixed invoice VAT=15 not 30', mixed.status===201 && lines.rows.length===2 && Number(lines.rows[0].tax_pct)===15 && Number(lines.rows[1].tax_pct)===0 && vat===15, JSON.stringify({lines:lines.rows,vat}));

  // C2-05 posting.ts diff checked outside; C2-06 smoke outside
  console.log(`\nRESULT ${res.filter(r=>r.ok).length}/${res.length}`);
  await db.end();process.exit(res.every(r=>r.ok)?0:1);
}
main().catch(e=>{console.error(e.stack);process.exit(2)});
