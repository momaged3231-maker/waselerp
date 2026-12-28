/*
 * F4 — multi-currency, end to end against the running API.
 *
 * What this suite proves, with numbers:
 *   1. a document issued in USD posts its accounting effect in the base
 *      currency at the rate of ITS date (100 USD × 48.5 = 4,850 EGP);
 *   2. the document keeps its own 100 USD for the customer and for print;
 *   3. settling it at a moved rate (50) clears the receivable at the invoice
 *      rate and books the 150 EGP difference to FX gain — it is not absorbed
 *      into the customer balance;
 *   4. the subledger and the control accounts still reconcile to zero;
 *   5. a return mirrors the parent's currency and rate.
 *
 * The suite is additive: it creates its own currency rate, cash account,
 * customer and item, and never edits a document another suite relies on.
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = process.env.COMPANY_CODE ?? 'MAIN';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD ?? 'admin123';

let token = null;
let branchId = null;

async function call(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function raw(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, data };
}

const results = [];
function check(name, condition, extra = '') {
  results.push({ name, ok: !!condition, extra });
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}
const money = (value) => Math.round(Number(value ?? 0) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

(async () => {
  const login = await call('POST', '/auth/login', {
    userName: 'admin', password: ADMIN_PASSWORD, companyCode: COMPANY_CODE,
  });
  token = login.accessToken;
  branchId = login.activeBranchId;
  check('login returns a token', !!token);

  // The reconciliation is a whole-company figure and the smoke suite leaves
  // its own documents behind, so this suite measures the CHANGE it causes and
  // not an absolute zero it does not own.
  const arDifference = async () => {
    const recon = await call('GET', `/accounting/reports/reconciliation?asOf=${today()}`);
    const line = (recon.lines ?? []).find((row) => String(row.label).includes('العملاء'));
    return { difference: money(line?.difference ?? 0), ok: recon.ok === true, lines: recon.lines ?? [] };
  };
  const arBaseline = await arDifference();

  // ---- 1. a dated rate for USD ---------------------------------------
  const RATE = 48.5;
  const MOVED = 50;
  await call('POST', '/accounting/currencies', { currencyCode: 'USD', name: 'الدولار الأمريكي', symbol: '$', rate: RATE });
  const savedRate = await call('POST', '/accounting/currency-rates', {
    currencyCode: 'USD', rateDate: today(), rate: RATE,
  });
  check('F4: a USD rate is stored for a date', money(savedRate.rate) === RATE, String(savedRate.rate));
  const rateHistory = await call('GET', '/accounting/currency-rates?currencyCode=USD');
  const baseCurrency = rateHistory.baseCurrency;
  check('F4: the rate history returns the company base currency', !!baseCurrency, String(baseCurrency));
  check('F4: the rate history keeps the stored row',
    (rateHistory.rates ?? []).some((row) => money(row.rate) === RATE && row.rateDate === today()),
    JSON.stringify((rateHistory.rates ?? []).slice(0, 2)));

  const currencies = await call('GET', '/accounting/currencies');
  const usd = (currencies ?? []).find((row) => row.currencyCode === 'USD');
  check('F4: USD is a foreign currency against the base', usd && !usd.isBase, baseCurrency);

  // ---- 2. fixtures: a USD drawer, a customer, stock --------------------
  const usdAccount = await call('POST', '/treasury/accounts', {
    name: `خزينة دولار ${Date.now()}`, type: 2, currencyCode: 'USD', openingBalance: 0,
  });
  check('F4: a USD cash account exists', !!usdAccount.cashAccountId, String(usdAccount.cashAccountId));

  const egpAccounts = await call('GET', '/treasury/accounts');
  const egpAccount = (egpAccounts ?? []).find((row) => String(row.currencyCode ?? 'EGP') === baseCurrency);
  check('F4: a base-currency cash account exists', !!egpAccount, String(egpAccount?.cashAccountId));

  const warehouses = await call('GET', '/catalog/warehouses');
  const warehouseId = warehouses[0].warehouseId;

  const stamp = Date.now();
  const party = await call('POST', '/parties', {
    name: `عميل عملات ${stamp}`, partyType: 1, creditLimit: 1000000,
  });
  const item = await call('POST', '/items', {
    code: `FX-${stamp}`, name: 'صنف عملات', baseUnitId: 1, costPrice: 40, sellPrice: 50, vatPct: 0,
  });

  // Stock in, in the base currency, paid from a base-currency drawer.
  const stock = await call('POST', '/sales/invoices', {
    invoiceType: 2, branchId, warehouseId, partyId: (await call('POST', '/parties', { name: `مورد عملات ${stamp}`, partyType: 2 })).partyId,
    paymentType: 1, cashAccountId: egpAccount.cashAccountId, paidAmount: 800,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 20, unitPrice: 40, taxPct: 0 }],
  });
  check('F4: stock received for the sale', !!stock.invoiceId, stock.invoiceNo);

  // ---- 3. a USD invoice: books in base, document in USD ---------------
  const USD_QTY = 2;
  const USD_PRICE = 50;          // 100 USD
  const EXPECTED_BASE = 4850;    // 100 × 48.5
  const sale = await call('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: party.partyId,
    paymentType: 3, paidAmount: 0,
    currencyCode: 'USD', exchangeRate: RATE,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: USD_QTY, unitPrice: USD_PRICE, taxPct: 0 }],
  });
  check('F4: the invoice is issued in USD', String(sale.currencyCode).toUpperCase() === 'USD', String(sale.currencyCode));
  check('F4: the invoice keeps its own USD total', money(sale.foreignTotalAmount) === 100, String(sale.foreignTotalAmount));
  check('F4: the books carry the base value at the document rate',
    money(sale.totalAmount) === EXPECTED_BASE, `${sale.totalAmount} (rate ${sale.exchangeRate})`);
  check('F4: the invoice records the rate it was converted at', money(sale.exchangeRate) === RATE, String(sale.exchangeRate));

  const detail = await call('GET', `/sales/invoices/${sale.invoiceId}`);
  check('F4: the line keeps both amounts',
    money(detail.lines[0].foreignLineTotal) === 100 && money(detail.lines[0].lineTotal) === EXPECTED_BASE,
    `${detail.lines[0].foreignLineTotal} USD / ${detail.lines[0].lineTotal} base`);

  const journals = await call('GET', `/accounting/journals?limit=200`);
  const invoiceJournal = (journals ?? []).find((row) => row.sourceType === 'invoice' && Number(row.sourceId) === Number(sale.invoiceId));
  check('F4: the journal records the document currency and rate',
    invoiceJournal && String(invoiceJournal.currencyCode ?? '').toUpperCase() === 'USD'
      && money(invoiceJournal.exchangeRate) === RATE,
    invoiceJournal ? `${invoiceJournal.currencyCode} @ ${invoiceJournal.exchangeRate}` : 'no journal');
  // The invoice journal also carries cost of sales, so the receivable is the
  // line to prove: the party line must be the base value of 100 USD.
  const journalDetail = invoiceJournal ? await call('GET', `/accounting/journals/${invoiceJournal.journalId}`) : null;
  const receivableLine = (journalDetail?.lines ?? []).find((row) => Number(row.partyId) === Number(party.partyId));
  check('F4: the receivable is posted in the base currency at the document rate',
    receivableLine && money(receivableLine.debit) === EXPECTED_BASE,
    receivableLine ? `${receivableLine.debit} on ${receivableLine.accountCode}` : 'no party line');
  check('F4: the invoice journal is balanced',
    journalDetail && money(journalDetail.header.totalDebit) === money(journalDetail.header.totalCredit),
    journalDetail ? `${journalDetail.header.totalDebit} / ${journalDetail.header.totalCredit}` : '');

  // A USD invoice cannot be collected into a base-currency drawer at creation.
  const wrongDrawer = await raw('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: party.partyId,
    paymentType: 1, cashAccountId: egpAccount.cashAccountId, paidAmount: 100,
    currencyCode: 'USD', exchangeRate: RATE,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 100, taxPct: 0 }],
  });
  check('F4: a USD invoice is refused on a base-currency drawer (400)', wrongDrawer.status === 400, String(wrongDrawer.status));

  // ---- 4. settlement at a moved rate: FX gain ------------------------
  const voucher = await call('POST', '/accounting/vouchers', {
    voucherType: 1, partyId: party.partyId, cashAccountId: usdAccount.cashAccountId,
    amount: 100, currencyCode: 'USD', exchangeRate: MOVED,
    description: `تحصيل فاتورة ${sale.invoiceNo}`,
    allocations: [{ invoiceId: sale.invoiceId, amount: 100 }],
  });
  const settled = (voucher.allocated ?? [])[0];
  check('F4: the allocation reports the FX difference',
    settled && money(settled.fxDifference) === 150, settled ? String(settled.fxDifference) : 'no allocation');
  check('F4: the invoice closes at zero after settlement',
    settled && money(settled.remaining) === 0, settled ? String(settled.remaining) : '');

  const afterSettle = await call('GET', `/sales/invoices/${sale.invoiceId}`);
  check('F4: the receivable is relieved at the invoice rate',
    money(afterSettle.header.paidAmount) === EXPECTED_BASE, String(afterSettle.header.paidAmount));
  check('F4: the document still shows 100 USD paid',
    money(afterSettle.header.foreignPaidAmount) === 100, String(afterSettle.header.foreignPaidAmount));
  check('F4: the FX difference is kept on the invoice',
    money(afterSettle.header.fxDifference) === 150, String(afterSettle.header.fxDifference));

  const journalsAfter = await call('GET', `/accounting/journals?limit=200`);
  const fxJournal = (journalsAfter ?? []).find((row) => row.sourceType === 'fx_difference' && Number(row.sourceId) === Number(voucher.voucherId));
  check('F4: the FX difference is posted explicitly, not absorbed',
    fxJournal && money(fxJournal.totalCredit) === 150, fxJournal ? String(fxJournal.totalCredit) : 'no FX journal');

  const arAfterSettlement = await arDifference();
  check('F4: settling a foreign invoice leaves the AR subledger where it was',
    money(arAfterSettlement.difference - arBaseline.difference) === 0,
    `${arBaseline.difference} -> ${arAfterSettlement.difference}`);

  // ---- 5. a return mirrors the parent's currency and rate ------------
  const second = await call('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: party.partyId,
    paymentType: 3, paidAmount: 0, currencyCode: 'USD', exchangeRate: RATE,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 50, taxPct: 0 }],
  });
  const returned = await call('POST', '/sales/invoices', {
    invoiceType: 3, branchId, warehouseId, partyId: party.partyId,
    parentInvoiceId: second.invoiceId, paymentType: 3, paidAmount: 0,
    // No currency is sent on purpose: the return must take the parent's.
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, parentLineId: undefined, taxPct: 0 }],
  });
  check('F4: the return inherits the parent currency',
    String(returned.currencyCode).toUpperCase() === 'USD', String(returned.currencyCode));
  check('F4: the return reverses at the parent rate',
    money(returned.totalAmount) === 2425 && money(returned.foreignTotalAmount) === 50,
    `${returned.totalAmount} base / ${returned.foreignTotalAmount} USD`);

  const arAfterReturn = await arDifference();
  check('F4: the return does not move the AR agreement either',
    money(arAfterReturn.difference - arBaseline.difference) === 0,
    `${arBaseline.difference} -> ${arAfterReturn.difference}`);
  console.log('   reconciliation baseline (whole company, before this suite):',
    (arBaseline.lines ?? []).map((row) => `${row.label}: ${row.difference}`).join(' | '));

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.error('FAILED:', failed.map((row) => row.name).join(' | '));
    process.exit(1);
  }
})().catch((error) => {
  console.error('fx-test crashed:', error?.message ?? error);
  process.exit(1);
});
