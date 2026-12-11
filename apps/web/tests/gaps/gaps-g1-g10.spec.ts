import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const captured: Record<string, any> = {};

function mockAll(page: Page) {
  // Default: every GET returns an empty list; specific routes override below.
  page.route('**/api/**', (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: [] });
    return r.continue();
  });
  page.route('**/api/parties?type=1**', (r) => r.fulfill({ json: [{ partyId: 3, name: 'عميل اختبار' }] }));
  page.route('**/api/parties?type=2**', (r) => r.fulfill({ json: [{ partyId: 7, name: 'مورد اختبار' }] }));
  page.route('**/api/items?pageSize=500**', (r) => r.fulfill({ json: [{ itemId: 11, name: 'صنف اختبار', code: 'ITM-11', sellPrice: 100, costPrice: 80, baseUnitId: 1 }] }));
  page.route('**/api/catalog/warehouses**', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'المخزن' }] }));
  page.route('**/api/treasury/accounts**', (r) => r.fulfill({ json: [{ cashAccountId: 1, name: 'صندوق' }, { cashAccountId: 2, name: 'بنك' }] }));
  page.route('**/api/shipping/methods**', (r) => r.fulfill({ json: [{ shippingMethodId: 1, name: 'عادي' }] }));
  page.route('**/api/shipping/cities**', (r) => r.fulfill({ json: [{ cityId: 1, name: 'القاهرة' }, { cityId: 2, name: 'الإسكندرية' }] }));
  page.route('**/api/shipping/rates**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/hr/employees**', (r) => r.fulfill({ json: [{ employeeId: 5, fullName: 'موظف اختبار' }] }));
  page.route('**/api/pricing/lists**', (r) => r.fulfill({ json: [{ priceListId: 2, name: 'القائمة الرئيسية' }] }));
  page.route('**/api/pricing/versions**', (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: [{ versionId: 8, effectiveFrom: '2026-12-06', status: 1 }] });
    if (r.request().url().includes('/approve')) captured.versionApprove = r.request().postDataJSON() ?? { ok: true };
    else captured.version = r.request().postDataJSON();
    return r.fulfill({ json: { ok: true, versionId: 8 } });
  });
  page.route('**/api/sales/invoices?type=2**', (r) => r.fulfill({ json: { items: [{ invoiceId: 9, invoiceNo: 'P-1', invoiceType: 2, totalAmount: 100, paidAmount: 0, partyName: 'مورد', branchName: 'الفرع' }], totals: null } }));
  page.route('**/api/sales/invoices/9**', (r) => r.fulfill({ json: { header: { invoiceId: 9, invoiceNo: 'P-1', invoiceType: 2, partyId: 7, warehouseId: 1 }, lines: [{ itemId: 11, unitId: 1, quantity: 2, unitPrice: 50, taxPct: 14 }] } }));
  page.route('**/api/reminders**', (r) => r.fulfill({ json: [{ reminderId: 4, title: 'تذكير اختبار', remindAt: '2026-12-10T10:00', isDone: false }] }));

  for (const [name, url, verb] of [
    ['quotations', '**/api/quotations', 'POST'],
    ['orders', '**/api/orders', 'POST'],
    ['shipmentConvert', '**/api/shipments/1/convert', 'POST'],
    ['creditNote', '**/api/sales/credit-notes', 'POST'],
    ['exception', '**/api/purchases/invoices/9/exception**', 'POST'],
    ['version', '**/api/pricing/versions', 'POST'],
    ['versionApprove', '**/api/pricing/versions/8/approve', 'POST'],
    ['voucherImport', '**/api/stock-vouchers/import-csv', 'POST'],
    ['method', '**/api/shipping/methods**', 'POST'],
    ['rate', '**/api/shipping/rates', 'POST'],
    ['transfer', '**/api/treasury/transfer', 'POST'],
    ['reminderUpdate', '**/api/reminders/4', 'PUT'],
    ['salary', '**/api/hr/salary', 'POST'],
  ] as [string, string, string][]) {
    page.route(url, (r) => {
      if (r.request().method() === verb) {
        captured[name] = r.request().postDataJSON();
        return r.fulfill({ json: { ok: true, versionId: 8 } });
      }
      return r.continue();
    });
  }
}

test.beforeEach(async ({ page }) => { await signIn(page); await mockAll(page); });

test('G1: create quotation from /documents', async ({ page }) => {
  await page.goto('/documents');
  await page.getByTestId('new-document').click();
  await page.getByTestId('dc-party-input').fill('عميل');
  await page.getByTestId('dc-party-option-3').click();
  await page.getByTestId('dc-item-input-0').fill('صنف');
  await page.getByTestId('dc-item-option-0-11').click();
  await page.getByTestId('dc-save').click();
  await expect(page.getByText('تم حفظ المستند')).toBeVisible();
  expect(captured.quotations).toBeTruthy();
  expect(captured.quotations.lines[0].itemId).toBe(11);
});

test('G6: shipment convert action', async ({ page }) => {
  await page.route('**/api/shipments?**', (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: [{ shipmentId: 1, shipmentNo: 'SH-1', status: 1 }] });
    captured.shipmentConvert = r.request().postDataJSON();
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/documents');
  await page.getByRole('button', { name: 'الشحن والتوصيل' }).click();
  await expect(page.getByTestId('ship-convert-1')).toBeVisible();
  const reqPromise = page.waitForRequest((r) => r.url().includes('/api/shipments/1/convert') && r.method() === 'POST');
  await page.getByTestId('ship-convert-1').click();
  const req = await reqPromise;
  expect(req.method()).toBe('POST');
  expect(req.url()).toContain('/api/shipments/1/convert');
});

test('G2: sales credit note from invoice detail', async ({ page }) => {
  await page.goto('/invoices');
  await page.locator('select').first().selectOption('2');
  await page.getByText('عرض').first().click();
  await page.getByTestId('new-credit-note').click();
  await page.getByTestId('cn-save').click();
  expect(captured.creditNote).toBeTruthy();
});

test('G7: purchase match exception', async ({ page }) => {
  await page.goto('/invoices');
  await page.locator('select').first().selectOption('2');
  await page.getByText('عرض').first().click();
  await page.getByTestId('new-exception').click();
  await page.getByTestId('ex-reason').fill('فرق سعر');
  await page.getByTestId('ex-save').click();
  await expect.poll(() => captured.exception).toBeTruthy();
  expect(captured.exception.reason).toBe('فرق سعر');
});

test('G3: pricing version create + approve', async ({ page }) => {
  await page.route('**/api/pricing/versions/8/approve', (r) => {
    captured.versionApprove = r.request().postDataJSON() ?? { ok: true };
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/tools');
  await page.getByRole('button', { name: 'إدارة قوائم الأسعار' }).click();
  await page.getByTestId('pv-list').selectOption('2');
  await page.getByTestId('pv-item').selectOption('11');
  await page.getByTestId('pv-create').click();
  expect(captured.version.priceListId).toBe(2);
  await expect(page.getByTestId('pv-approve-8')).toBeVisible();
  await page.getByTestId('pv-approve-8').click();
  expect(captured.versionApprove).toBeTruthy();
});

test('G4: stock voucher CSV import', async ({ page }) => {
  await page.goto('/warehouses');
  await page.getByTestId('import-warehouse').selectOption('1');
  await page.getByTestId('import-file-voucher').setInputFiles({ name: 'stock.csv', mimeType: 'text/csv', buffer: Buffer.from('item_code,quantity,unit_cost\nITM-11,10,80\n') });
  await page.getByTestId('import-run-voucher').click();
  await expect(page.getByTestId('import-msg-voucher')).toContainText('نجاح');
  expect(captured.voucherImport.csv).toContain('ITM-11');
});

test('G5: shipping method + rate', async ({ page }) => {
  await page.goto('/definitions');
  await page.getByRole('button', { name: 'طرق وأسعار الشحن' }).click();
  await page.getByPlaceholder('الاسم').fill('سريع');
  await page.getByTestId('ship-method-save').click();
  await expect.poll(() => captured.method).toBeTruthy();
  expect(captured.method.name).toBe('سريع');
  await page.getByTestId('ship-rate-save').click();
  await expect.poll(() => captured.rate).toBeTruthy();
});

test('G8: treasury transfer', async ({ page }) => {
  await page.goto('/treasury');
  await page.getByTestId('treasury-transfer').click();
  await page.getByTestId('tr-from').selectOption('1');
  await page.getByTestId('tr-to').selectOption('2');
  await page.getByTestId('tr-amount').fill('500');
  await page.getByTestId('tr-save').click();
  await expect.poll(() => captured.transfer).toBeTruthy();
  expect(captured.transfer).toMatchObject({ fromAccountId: 1, toAccountId: 2, amount: 500 });
});

test('G9: reminder edit uses PUT', async ({ page }) => {
  await page.goto('/reminders');
  await page.getByTestId('reminder-edit-4').click();
  await page.getByTestId('re-title').fill('عنوان معدّل');
  const req = page.waitForRequest((r) => r.url().includes('/api/reminders/4') && r.method() === 'PUT');
  await page.getByTestId('re-save').click();
  const sent = await req;
  expect(sent.postDataJSON().title).toBe('عنوان معدّل');
});

test('G10: single salary uses POST /hr/salary', async ({ page }) => {
  await page.goto('/hr');
  await page.getByRole('button', { name: 'المرتبات' }).click();
  await page.getByTestId('single-salary').click();
  await page.getByTestId('sal-employee').selectOption('5');
  await page.getByTestId('sal-save').click();
  expect(captured.salary.employeeId).toBe(5);
});
