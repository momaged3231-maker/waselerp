const B = 'http://localhost:4000/api';
(async () => {
  const l = await fetch(B + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userName: 'admin', password: 'admin123', companyCode: 'MAIN' }),
  }).then(r => r.json());
  const h = { Authorization: 'Bearer ' + l.accessToken, 'x-branch-id': '1' };
  
  // Get GRN detail
  const grnDetail = await fetch(B + '/purchases/receipts/15', { headers: h }).then(r => r.json());
  console.log('grn detail', JSON.stringify(grnDetail, null, 1));
})();
