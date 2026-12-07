import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const captured: Record<string, any> = {};

function mockPOS(page: Page) {
  // SSE stays open silently (no events) so the page doesn't retry-loop
  page.route('**/api/events/inventory**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 30000\n\n' }));
  page.route('**/api/pos/held', (r) => r.fulfill({ json: [] }));
  page.route('**/api/catalog/warehouses', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'المخزن الرئيسي', isDefault: true }] }));
  page.route('**/api/catalog/units**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/treasury/accounts', (r) => r.fulfill({ json: [{ cashAccountId: 1, name: 'الصندوق' }] }));
  page.route('**/api/treasury/shifts/current', (r) => r.fulfill({ json: null }));
  page.route('**/api/treasury/shifts/policy', (r) => r.fulfill({ json: { requireShift: false } }));
  page.route('**/api/sales/reps', (r) => r.fulfill({ json: [] }));
  page.route('**/api/settings/print-profiles', (r) => r.fulfill({ json: [] }));
  page.route('**/api/sales/print-context**', (r) =>
    r.fulfill({ json: { autoPrintReceipt: false, defaultPaymentType: 1, defaultOrderType: 1, restaurantsEnabled: false } }));
  page.route('**/api/items**', (r) => r.fulfill({
    json: { items: [{ itemId: 11, name: 'صنف اختبار', code: 'ITM-11', baseUnitName: 'قطعة', sellPrice: 100, onHandQty: 5, units: [], categoryId: 1 }] },
  }));
  page.route('**/api/parties**', (r) => r.fulfill({ json: { items: [] } }));
  page.route('**/api/sales/invoices/301', (r) =>
    r.fulfill({ json: { header: { invoiceId: 301, invoiceNo: 'S-2026-000301' }, lines: [] } }));
  page.route('**/api/pricing/resolve**', (r) => r.fulfill({ json: {} }));
}

test.beforeEach(async ({ page }) => { await signIn(page); await mockPOS(page); });

test('POS positive: add item, confirm cash payment, sale saved', async ({ page }) => {
  await page.route('**/api/sales/invoices', (r) => {
    if (r.request().method() === 'POST') {
      captured.invoice = r.request().postDataJSON();
      return r.fulfill({ json: { invoiceId: 301 } });
    }
    return r.fulfill({ json: { items: [], totals: null } });
  });
  await page.goto('/pos');
  await expect(page.getByTestId('pos-item-11')).toBeVisible();
  await page.getByTestId('pos-item-11').click();
  await expect(page.getByTestId('pos-complete')).toBeEnabled();
  await page.getByTestId('pos-complete').click();
  await expect(page.getByRole('dialog', { name: 'تأكيد الدفع' })).toBeVisible();
  await page.getByRole('button', { name: 'تأكيد وحفظ' }).click();
  await expect(page.getByText('S-2026-000301').first()).toBeVisible();
  expect(captured.invoice.invoiceType).toBe(1);
  expect(captured.invoice.lines[0]).toMatchObject({ itemId: 11, quantity: 1, unitPrice: 100 });
  expect(captured.invoice.paymentType).toBe(1);
});

test('POS negative: insufficient stock 400 shows the Arabic message', async ({ page }) => {
  await page.route('**/api/sales/invoices', (r) => {
    if (r.request().method() === 'POST') return r.fulfill({
      status: 400, contentType: 'application/json',
      body: JSON.stringify({ message: 'الرصيد غير كافٍ للصنف صنف اختبار في هذا المخزن (المتوفر 3)', statusCode: 400 }),
    });
    return r.fulfill({ json: { items: [], totals: null } });
  });
  await page.goto('/pos');
  await page.getByTestId('pos-item-11').click();
  await page.getByTestId('pos-complete').click();
  await page.getByRole('button', { name: 'تأكيد وحفظ' }).click();
  await expect(page.getByTestId('pos-message')).toContainText('الرصيد غير كافٍ');
});

test('POS background loads surface visible warnings, never silent', async ({ page }) => {
  await page.route('**/api/items**', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom', statusCode: 500 }) }));
  await page.goto('/pos');
  await expect(page.getByTestId('pos-error')).toContainText('تعذر تحميل الأصناف');
});
