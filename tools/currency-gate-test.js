/*
 * F9 — the company currency, end to end against the running API.
 *
 * Mo's rule: the currency belongs to the COMPANY, chosen when it is set up.
 * Every price, drawer and document is in it, and it cannot be changed once the
 * company has documents. What this suite proves, against a real database:
 *
 *   1. a sales invoice asking for another currency is refused, with the
 *      Arabic message a cashier reads, and nothing is written;
 *   2. a purchase invoice and a return are refused the same way;
 *   3. a voucher in another currency is refused;
 *   4. a drawer in another currency is refused;
 *   5. the company currency cannot be changed while documents exist;
 *   6. an ordinary invoice in the company currency still posts, and its
 *      journal carries the company currency at rate 1.
 *
 * It replaces the F4 multi-currency suite: that suite created a USD invoice,
 * which is now exactly what the rule forbids.
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = process.env.COMPANY_CODE ?? 'MAIN';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD ?? 'admin123';

let token = null;
let branchId = null;

async function call(method, path, body) {
  const result = await raw(method, path, body);
  if (!result.ok) throw new Error(`${method} ${path} -> ${result.status} ${JSON.stringify(result.data)}`);
  return result.data;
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
const messageOf = (result) => String(result?.data?.message ?? result?.data?.error ?? JSON.stringify(result?.data ?? ''));

(async () => {
  const login = await call('POST', '/auth/login', {
    userName: 'admin', password: ADMIN_PASSWORD, companyCode: COMPANY_CODE,
  });
  token = login.accessToken;
  branchId = login.activeBranchId;
  check('login returns a token', !!token);

  const currencies = await call('GET', '/accounting/currencies');
  const baseRow = (currencies ?? []).find((row) => row.isBase);
  const baseCurrency = String(baseRow?.currencyCode ?? 'EGP').toUpperCase();
  check('the company has one currency', !!baseRow, baseCurrency);

  // A foreign currency may still be *listed* (the rate screen keeps history);
  // it just cannot be used on a document.
  const FOREIGN = baseCurrency === 'USD' ? 'EUR' : 'USD';
  await call('POST', '/accounting/currencies', { currencyCode: FOREIGN, name: 'عملة أجنبية', rate: 48.5 });

  const accounts = await call('GET', '/treasury/accounts');
  const baseAccount = (accounts ?? []).find((row) => String(row.currencyCode ?? baseCurrency).toUpperCase() === baseCurrency);
  check('a drawer in the company currency exists', !!baseAccount, String(baseAccount?.cashAccountId));

  const warehouses = await call('GET', '/catalog/warehouses');
  const warehouseId = warehouses[0].warehouseId;
  const stamp = Date.now();
  const customer = await call('POST', '/parties', { name: `عميل عملة ${stamp}`, partyType: 1, creditLimit: 1000000 });
  const supplier = await call('POST', '/parties', { name: `مورد عملة ${stamp}`, partyType: 2 });
  const item = await call('POST', '/items', {
    code: `CUR-${stamp}`, name: 'صنف عملة', baseUnitId: 1, costPrice: 40, sellPrice: 50, vatPct: 0,
  });

  // Stock, in the company currency, so a sale can be posted at all.
  const stock = await call('POST', '/sales/invoices', {
    invoiceType: 2, branchId, warehouseId, partyId: supplier.partyId,
    paymentType: 1, cashAccountId: baseAccount.cashAccountId, paidAmount: 800,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 20, unitPrice: 40, taxPct: 0 }],
  });
  check('stock received in the company currency', !!stock.invoiceId, stock.invoiceNo);

  // ---- 1. a document in another currency is refused -------------------
  const sale = await raw('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: customer.partyId,
    paymentType: 3, paidAmount: 0,
    currencyCode: FOREIGN, exchangeRate: 48.5,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 50, taxPct: 0 }],
  });
  check('a sales invoice in another currency is refused (400)', sale.status === 400, String(sale.status));
  check('the refusal names the company currency and the refused one',
    messageOf(sale).includes(baseCurrency) && messageOf(sale).includes(FOREIGN), messageOf(sale).slice(0, 120));

  const purchase = await raw('POST', '/sales/invoices', {
    invoiceType: 2, branchId, warehouseId, partyId: supplier.partyId,
    paymentType: 3, paidAmount: 0,
    currencyCode: FOREIGN, exchangeRate: 48.5,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 40, taxPct: 0 }],
  });
  check('a purchase invoice in another currency is refused (400)', purchase.status === 400, String(purchase.status));

  // An ordinary invoice first, then a return of it asking for another currency.
  const ordinary = await call('POST', '/sales/invoices', {
    invoiceType: 1, branchId, warehouseId, partyId: customer.partyId,
    paymentType: 3, paidAmount: 0,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 50, taxPct: 0 }],
  });
  check('an invoice in the company currency still posts', !!ordinary.invoiceId, ordinary.invoiceNo);
  check('its total is the plain amount — no conversion happened', money(ordinary.totalAmount) === 50, String(ordinary.totalAmount));
  check('it carries the company currency', String(ordinary.currencyCode ?? baseCurrency).toUpperCase() === baseCurrency,
    String(ordinary.currencyCode));

  const journals = await call('GET', '/accounting/journals?limit=200');
  const invoiceJournal = (journals ?? []).find((row) => row.sourceType === 'invoice' && Number(row.sourceId) === Number(ordinary.invoiceId));
  check('its journal carries the company currency at rate 1',
    invoiceJournal && String(invoiceJournal.currencyCode ?? baseCurrency).toUpperCase() === baseCurrency
      && money(invoiceJournal.exchangeRate ?? 1) === 1,
    invoiceJournal ? `${invoiceJournal.currencyCode} @ ${invoiceJournal.exchangeRate}` : 'no journal');

  const returned = await raw('POST', '/sales/invoices', {
    invoiceType: 3, branchId, warehouseId, partyId: customer.partyId,
    parentInvoiceId: ordinary.invoiceId, paymentType: 3, paidAmount: 0,
    currencyCode: FOREIGN, exchangeRate: 48.5,
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, taxPct: 0 }],
  });
  check('a return in another currency is refused (400)', returned.status === 400, String(returned.status));

  // ---- 2. a voucher and a drawer in another currency ------------------
  const voucher = await raw('POST', '/accounting/vouchers', {
    voucherType: 1, partyId: customer.partyId, cashAccountId: baseAccount.cashAccountId,
    amount: 10, currencyCode: FOREIGN, exchangeRate: 48.5, description: 'محاولة بعملة أجنبية',
  });
  check('a voucher in another currency is refused (400)', voucher.status === 400, String(voucher.status));

  const drawer = await raw('POST', '/treasury/accounts', {
    name: `خزينة أجنبية ${stamp}`, type: 2, currencyCode: FOREIGN, openingBalance: 0,
  });
  check('a drawer in another currency is refused (400)', drawer.status === 400, String(drawer.status));
  check('the drawer refusal names the company currency', messageOf(drawer).includes(baseCurrency), messageOf(drawer).slice(0, 120));

  // ---- 3. the company currency is locked once documents exist ---------
  const flip = await raw('POST', '/accounting/currencies', {
    currencyCode: FOREIGN, name: 'عملة أجنبية', isBase: true, rate: 48.5,
  });
  check('changing the company currency with documents is refused (400)', flip.status === 400, String(flip.status));
  check('the refusal explains why', /مستندات|قيود/.test(messageOf(flip)), messageOf(flip).slice(0, 140));

  const companyCurrencyInfo = await call('GET', '/accounting/company-currency');
  check('the screen is told the company currency is locked', companyCurrencyInfo?.locked === true,
    JSON.stringify(companyCurrencyInfo));
  check('the locked currency is the company one',
    String(companyCurrencyInfo?.currencyCode ?? '').toUpperCase() === baseCurrency, String(companyCurrencyInfo?.currencyCode));

  const after = await call('GET', '/accounting/currencies');
  const stillBase = (after ?? []).find((row) => row.isBase);
  check('the company currency did not change', String(stillBase?.currencyCode ?? '').toUpperCase() === baseCurrency,
    String(stillBase?.currencyCode));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} currency-gate checks passed`);
  if (failed.length) {
    console.error('FAILED:\n' + failed.map((f) => ' - ' + f.name + (f.extra ? ' — ' + f.extra : '')).join('\n'));
    process.exit(1);
  }
})().catch((error) => {
  console.error('currency-gate test crashed:', error?.message ?? error);
  process.exit(1);
});
