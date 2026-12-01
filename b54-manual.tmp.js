const BASE='http://127.0.0.1:4168/api';
(async()=>{const l=await fetch(BASE+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userName:'admin',password:'admin123'})});const j=await l.json();
const r=await fetch(BASE+'/inventory/operations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+j.accessToken,'x-branch-id':'1'},body:JSON.stringify({operationType:3,fromWarehouseId:1,notes:'manual expiry',lines:[{itemId:2,unitId:1,expectedQty:0,actualQty:1,unitCost:5,expiryDate:'2026-12-30'}]})});
console.log('status',r.status);console.log(await r.text());
})().catch(e=>console.error(e));
