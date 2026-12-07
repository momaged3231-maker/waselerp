import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

test.setTimeout(60_000);
const captured: Record<string, any> = {};
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function mockForm(page: Page) {
  page.route('**/api/parties?type=2**', (r) => r.fulfill({ json: [{ partyId: 7, code: 'SUP-7', name: 'مورد اختبار' }] }));
  page.route('**/api/items?pageSize=500**', (r) => r.fulfill({ json: [{ itemId: 11, code: 'ITM-11', name: 'شاشة اختبار', costPrice: 100, sellPrice: 120, baseUnitId: 1 }] }));
  page.route('**/api/catalog/warehouses**', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'المخزن' }] }));
  page.route('**/api/treasury/accounts**', (r) => r.fulfill({ json: [{ cashAccountId: 5, name: 'الصندوق' }] }));
  page.route('**/api/purchases/receipts?limit=200**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/purchases/receipts/201**', (r) => r.fulfill({ json: {
    receiptId: 201, partyId: 7, warehouseId: 1,
    lines: [{ lineId: 601, itemId: 11, itemName: 'شاشة اختبار', acceptedQty: 10, unitCost: 100 }],
  } }));
  page.route('**/api/tax-categories**', (r) => r.fulfill({ json: [{ code: 'standard', name: 'ضريبة', rate: 14, isDefault: true }] }));
  page.route('**/api/parties', (r) => {
    if (r.request().method() === 'POST') {
      captured.newParty = r.request().postDataJSON();
      return r.fulfill({ json: { partyId: 8 } });
    }
    return r.fulfill({ json: [] });
  });
  page.route('**/api/items', (r) => {
    if (r.request().method() === 'POST') {
      (captured.newItems ??= []).push(r.request().postDataJSON());
      return r.fulfill({ json: { itemId: 12 } });
    }
    return r.fulfill({ json: { items: [] } });
  });
  page.route('**/api/sales/invoices', (r) => {
    if (r.request().method() === 'POST') {
      captured.invoice = r.request().postDataJSON();
      return r.fulfill({ json: { invoiceId: 301 } });
    }
    return r.fulfill({ json: { items: [], totals: null } });
  });
  page.route('**/api/sales/invoices/301', (r) => r.fulfill({ json: { header: { invoiceId: 301, invoiceNo: 'P-2026-000301' }, lines: [] } }));
}

test.beforeEach(async ({ page }) => {
  delete captured.invoice; delete captured.newParty; delete captured.newItems;
  await signIn(page);
  await mockForm(page);
  await page.goto('/invoices');
  await page.getByTestId('new-purchase-invoice').click();
});

test('date defaults to today, supplier autocomplete, cash account, VAT and supplier invoice no reach the API', async ({ page }) => {
  await expect(page.getByTestId('pi-date')).toHaveValue(todayISO());
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-supplier-option-7').click();
  await page.getByTestId('pi-item-input-0').fill('شاشة');
  await page.getByTestId('pi-item-option-0-11').click();
  await page.getByTestId('pi-payment-type').selectOption('1');
  await expect(page.getByTestId('pi-cash-account')).toBeVisible();
  await page.getByTestId('pi-cash-account').selectOption('5');
  await page.getByTestId('pi-supplier-invoice-no').fill('INV-77');
  await expect(page.getByTestId('pi-vat')).toBeChecked();
  await page.getByTestId('pi-save').click();
  await expect.poll(() => captured.invoice, { timeout: 10_000 }).toBeTruthy();
  expect(captured.invoice.paymentType).toBe(1);
  expect(captured.invoice.cashAccountId).toBe(5);
  expect(captured.invoice.invoiceDate).toBe(todayISO());
  expect(captured.invoice.notes).toContain('INV-77');
  expect(captured.invoice.lines[0]).toMatchObject({ itemId: 11, quantity: 1, unitPrice: 100, taxPct: 14 });
});

test('VAT checkbox off means no tax on any line or total', async ({ page }) => {
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-supplier-option-7').click();
  await page.getByTestId('pi-item-input-0').fill('شاشة');
  await page.getByTestId('pi-item-option-0-11').click();
  await page.getByTestId('pi-vat').uncheck();
  await expect(page.getByTestId('pi-tax-0')).toBeDisabled();
  await expect(page.getByTestId('pi-tax-0')).toHaveValue('0');
  await page.getByTestId('pi-save').click();
  await expect.poll(() => captured.invoice, { timeout: 10_000 }).toBeTruthy();
  expect(captured.invoice.lines[0].taxPct).toBe(0);
});

test('typing a new supplier asks to create it and saves it in suppliers', async ({ page }) => {
  await page.getByTestId('pi-supplier-input').fill('مورد جديد');
  await page.getByTestId('pi-item-input-0').fill('شاشة');
  await page.getByTestId('pi-item-option-0-11').click();
  await page.getByTestId('pi-save').click();
  await expect(page.getByTestId('pi-new-supplier-confirm')).toBeVisible();
  await page.getByTestId('pi-new-supplier-yes').click();
  await expect.poll(() => captured.newParty, { timeout: 10_000 }).toBeTruthy();
  expect(captured.newParty).toMatchObject({ name: 'مورد جديد', partyType: 2 });
  await expect.poll(() => captured.invoice, { timeout: 10_000 }).toBeTruthy();
  expect(captured.invoice.partyId).toBe(8);
});

test('typing a new item asks to create it via POST /items', async ({ page }) => {
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-supplier-option-7').click();
  await page.getByTestId('pi-item-input-0').fill('صنف جديد');
  await page.getByTestId('pi-save').click();
  await expect(page.getByTestId('pi-new-items-confirm')).toBeVisible();
  await page.getByTestId('pi-new-items-yes').click();
  await expect.poll(() => captured.newItems?.length, { timeout: 10_000 }).toBe(1);
  expect(captured.newItems[0]).toMatchObject({ name: 'صنف جديد', baseUnitId: 1 });
  await expect.poll(() => captured.invoice, { timeout: 10_000 }).toBeTruthy();
  expect(captured.invoice.lines[0].itemId).toBe(12);
});

test('quantity and price steppers accept integers while inputs allow decimals', async ({ page }) => {
  await page.getByTestId('pi-qty-inc-0').click();
  await expect(page.getByTestId('pi-qty-0')).toHaveValue('2');
  await page.getByTestId('pi-price-inc-0').click();
  await expect(page.getByTestId('pi-price-0')).toHaveValue('1');
  await page.getByTestId('pi-qty-dec-0').click();
  await expect(page.getByTestId('pi-qty-0')).toHaveValue('1');
  await page.getByTestId('pi-qty-0').fill('2.5');
  await expect(page.getByTestId('pi-qty-0')).toHaveValue('2.5');
});

test('optional GRN link explanation + park draft is stored locally', async ({ page }) => {
  await expect(page.getByTestId('purchase-invoice-modal')).toContainText('GRNI (2107)');
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-park').click();
  await expect(page.getByTestId('pi-toast')).toContainText('تم تأجيل الفاتورة');
  const draft = await page.evaluate(() => localStorage.getItem('wasel-purchase-draft'));
  expect(draft).toContain('مورد');
});

