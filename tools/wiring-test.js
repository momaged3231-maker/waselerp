/*
 * F3 — front-end wiring regression test.
 *
 * The audit found six calls from the web app that hit routes the API does not
 * serve (404 at runtime, invisible in a type-check). Each one is pinned here by
 * the exact request the screen must make, so a later edit that reintroduces the
 * dead path fails this test instead of failing silently in the browser.
 *
 * Static on purpose: it needs no database and no running API, so it runs in CI
 * before anything is provisioned.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}
function has(file, needle) {
  return read(file).includes(needle);
}

const documents = 'apps/web/app/documents/page.tsx';
check('shipment convert/release call /orders, not /shipments',
  has(documents, 'apiFetch(`/orders/${id}/${action}`') && !has(documents, 'apiFetch(`/shipments/${id}/${action}`'));
check('release-expired-reservations calls the admin job route',
  has(documents, "apiFetch('/admin/jobs/release-expired-reservations'") &&
  !has(documents, "apiFetch('/shipments/release-expired-reservations'"));

const stocktakes = 'apps/web/app/inventory/stocktakes/page.tsx';
check('stocktakes load warehouses from /catalog/warehouses',
  has(stocktakes, "apiFetch<any>('/catalog/warehouses')") && !has(stocktakes, "apiFetch<any>('/warehouses')"));

const creditNotes = 'apps/web/app/purchases/credit-notes/page.tsx';
check('credit notes read purchase invoices from /purchases/invoices',
  has(creditNotes, '`/purchases/invoices?partyId=${pid}') && !has(creditNotes, '`/invoices?partyId='));
check('credit notes read the camelCase invoice fields',
  has(creditNotes, 'i.invoiceId') && has(creditNotes, 'i.totalAmount') && !has(creditNotes, 'i.invoice_id'));

const advances = 'apps/web/app/sales/customer-advances/page.tsx';
check('customer advances read sales invoices from /sales/invoices',
  has(advances, '`/sales/invoices?partyId=${d.partyId}') && !has(advances, '`/invoices?partyId='));
check('customer advances read the camelCase invoice fields',
  has(advances, 'x.paidAmount') && has(advances, 'x.totalAmount') &&
  !has(advances, 'x.paid_amount') && !has(advances, 'i.invoice_id'));

const restaurant = 'apps/web/app/restaurant/page.tsx';
check('restaurant setup is gated on items.manage (the API permission for it)',
  has(restaurant, "const canManage = can('items.manage')") && has(restaurant, "{canManage && <button className={tab === 'setup'"));

// Phase 2 — the screens that were built on top of existing endpoints.
check('accounting reports screen exposes the reconciliation tab',
  has('apps/web/app/accounting/reports/page.tsx', "setTab('recon')") &&
  has('apps/web/app/accounting/reports/page.tsx', '/accounting/reports/reconciliation'));
check('sales returns and credit-note reports have a tab',
  has('apps/web/app/reports/page.tsx', '/sales/reports/returns') &&
  has('apps/web/app/reports/page.tsx', '/sales/reports/credit-notes'));
check('three-way match is reachable from the invoice detail',
  has('apps/web/app/invoices/page.tsx', '/purchases/invoices/${id}/match'));
check('GRNI aging report has a tab',
  has('apps/web/app/reports/page.tsx', '/purchases/reports/grni-aging'));
check('party form sets the payment terms the invoice due date reads',
  has('apps/web/components/screens/PartiesScreen.tsx', 'paymentTermsDays'));

// No screen may reach for the two paths that never existed on the API.
const webApp = path.join(root, 'apps/web/app');
const offenders = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.tsx?$/.test(entry.name)) {
      const src = fs.readFileSync(full, 'utf8');
      if (/apiFetch(<[^>]*>)?\(\s*['"`]\/warehouses['"`?]/.test(src)) offenders.push(`${path.relative(root, full)}: /warehouses`);
      if (/apiFetch(<[^>]*>)?\(\s*['"`]\/invoices\?/.test(src)) offenders.push(`${path.relative(root, full)}: /invoices?`);
    }
  }
}
walk(webApp);
check('no screen calls the non-existent /warehouses or /invoices paths', offenders.length === 0, offenders.join(', '));

// The boot seed must not invent a company. A company is registered when an
// operator seeds its schema, or when someone registers through the app — never
// on startup, otherwise a deleted company reappears at the next restart.
const registry = read('apps/api/src/common/tenant/tenant.registry.ts');
check('the API does not register a default company on boot',
  !registry.includes('INSERT INTO platform.tenants') && !registry.includes('ensureMainTenant'));
check('seeding a company schema registers that company explicitly',
  read('apps/api/src/cli/seed.ts').includes('INSERT INTO platform.tenants'));

// F4 — a money document issued in a foreign currency must carry its currency
// and rate from the screen that creates it, or the API stores an EGP document
// with foreign numbers. Static, like the rest of this file: it pins the field
// in the request body of every creation screen.
const pos = 'apps/web/app/pos/page.tsx';
const purchaseModal = 'apps/web/components/purchases/NewPurchaseInvoiceModal.tsx';
const currencyLib = 'apps/web/lib/currency.ts';
check('POS sends currencyCode + exchangeRate on a foreign sale',
  has(pos, '...(isForeign ? { currencyCode: currencyCode.toUpperCase(), exchangeRate } : {})'));
check('purchase invoice form sends currencyCode + exchangeRate too',
  has(purchaseModal, '...(isForeign ? { currencyCode: currencyCode.toUpperCase(), exchangeRate } : {})'));
check('both screens take the currency list and the dated rate from the API helpers',
  has(pos, "loadCurrencyOptions") && has(pos, "rateForDate") &&
  has(purchaseModal, "loadCurrencyOptions") && has(purchaseModal, "rateForDate"));
check('the rate resolution lives in one place, mirroring the API rule',
  has(currencyLib, '/accounting/currency-rates') && has(currencyLib, 'export function rateForDate'));
check('a base-currency document sends neither field (nothing changes for an EGP shop)',
  has(pos, 'const isForeign = !!currencyCode && currencyCode.toUpperCase() !== baseCurrency.toUpperCase();'));

// F10 — logo and signature on the printed invoice. Both are optional, and the
// images must never change the paper when they are not set: every <img> sits
// behind a truthy check, so an unset image renders nothing at all.
const companyScreen = 'apps/web/components/screens/CompanyScreen.tsx';
const printProfilesScreen = 'apps/web/components/screens/PrintProfilesScreen.tsx';
const invoicePage = 'apps/web/app/invoices/page.tsx';
const salesSlice = 'apps/api/src/modules/sales/sales.slice.ts';
const printProfilesApi = 'apps/api/src/modules/settings/print-profiles.slice.ts';
check('the company screen uploads a logo and a signature',
  has(companyScreen, 'CompanyLogoUrl') && has(companyScreen, 'CompanySignatureUrl') && has(companyScreen, 'readAsDataURL'));
check('a print profile can override both images',
  has(printProfilesScreen, 'logoUrl') && has(printProfilesScreen, 'signatureUrl') && has(printProfilesScreen, 'readProfileImage'));
check('the print context carries the company images and lets the profile override them',
  has(salesSlice, "value('CompanyLogoUrl')") && has(salesSlice, 'if (profile.logo_url) ctx.logoUrl')
  && has(salesSlice, 'if (profile.signature_url) ctx.signatureUrl'));
check('the profile stores the two image columns',
  has(printProfilesApi, 'logo_url') && has(printProfilesApi, 'signature_url'));
check('the invoice print renders each image only when it is set',
  has(invoicePage, '{printCtx?.logoUrl && (') && has(invoicePage, '{printCtx?.signatureUrl && ('));
check('the POS receipt renders each image only when it is set',
  has(pos, '{printContext?.logoUrl && (') && has(pos, '{printContext?.signatureUrl && ('));
check('the images are constrained so a wrong shape cannot break the page',
  has(invoicePage, "objectFit: 'contain'") && has(companyScreen, '300 * 1024'));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} wiring checks passed`);
if (failed.length) {
  console.error('FAILED:\n' + failed.map((f) => ' - ' + f.name).join('\n'));
  process.exit(1);
}
