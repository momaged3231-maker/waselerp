import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const captured: Record<string, any> = {};
const listRow = { invoiceId: 9, invoiceNo: 'S-2026-000009', invoiceType: 1, totalAmount: 228, paidAmount: 228, partyName: 'عميل اختبار', branchName: 'الفرع الرئيسي' };
const detail = {
  header: { invoiceId: 9, invoiceNo: 'S-2026-000009', invoiceType: 1, partyId: 3, partyName: 'عميل اختبار', branchId: 1, branchName: 'الفرع الرئيسي', warehouseId: 1, paymentType: 1, paidAmount: 228, subTotal: 200, discountAmount: 0, taxAmount: 28, totalAmount: 228 },
  lines: [{ invoiceLineId: 1, itemId: 11, itemName: 'صنف اختبار', itemCode: 'ITM-11', unitName: 'قطعة', quantity: 2, unitPrice: 100, discountPct: 0, taxPct: 14, taxAmount: 28, lineTotal: 228 }],
  payments: [],
};

function mockList(page: Page, status = 200) {
  page.route('**/api/sales/invoices?type=1**', (r) => status === 200
    ? r.fulfill({ json: { items: [listRow], totals: { total: 228, paid: 228 } } })
    : r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ message: 'فشل الخادم', statusCode: status }) }));
}

test.beforeEach(async ({ page }) => {
  delete captured.print;
  await signIn(page);
  await mockList(page);
  page.route('**/api/sales/invoices/9', (r) => {
    if (r.request().method() === 'PUT') {
      captured.edit = r.request().postDataJSON();
      return r.fulfill({ json: { ok: true } });
    }
    return r.fulfill({ json: detail });
  });
  page.route('**/api/sales/invoices/9/cancel', (r) => {
    captured.cancel = r.request().postDataJSON() ?? {};
    return r.fulfill({ json: { ok: true } });
  });
});

test('edit invoice: PUT carries updated line quantities', async ({ page }) => {
  await page.goto('/invoices');
  await page.getByRole('button', { name: 'عرض' }).click();
  await page.getByTestId('inv-edit').click();
  await page.getByTestId('inv-qty-0').fill('3');
  await page.getByTestId('inv-edit-save').click();
  await expect(page.getByTestId('inv-edit-error')).toHaveCount(0);
  expect(captured.edit.lines[0].quantity).toBe(3);
  expect(captured.edit.invoiceType).toBe(1);
});

test('cancel invoice: POST to cancel endpoint with confirmation', async ({ page }) => {
  await page.goto('/invoices');
  await page.getByRole('button', { name: 'عرض' }).click();
  await page.getByTestId('inv-cancel').click();
  await expect(page.getByTestId('inv-cancel-confirm')).toBeVisible();
  await expect(page.getByTestId('inv-cancel-confirm')).toContainText('قيد عكسي كامل');
  await page.getByTestId('inv-cancel-yes').click();
  await expect.poll(() => captured.cancel).toBeTruthy();
  expect(captured.cancel).toEqual({});
  await expect(page.getByTestId('inv-cancel-confirm')).toHaveCount(0);
});

test('negative: edit API 400 shows the Arabic message', async ({ page }) => {
  await page.route('**/api/sales/invoices/9', (r) => {
    if (r.request().method() === 'PUT') return r.fulfill({
      status: 400, contentType: 'application/json',
      body: JSON.stringify({ message: 'الكمية يجب أن تكون أكبر من صفر', statusCode: 400 }),
    });
    return r.fulfill({ json: detail });
  });
  await page.goto('/invoices');
  await page.getByRole('button', { name: 'عرض' }).click();
  await page.getByTestId('inv-edit').click();
  await page.getByTestId('inv-edit-save').click();
  await expect(page.getByTestId('inv-edit-error')).toContainText('الكمية يجب أن تكون أكبر من صفر');
});

test('row edit button opens the detail directly in edit mode', async ({ page }) => {
  await page.goto('/invoices');
  await page.getByTestId('inv-row-edit-9').click();
  await expect(page.getByTestId('inv-edit-save')).toBeVisible();
});

test('row print button sends the receipt to the print agent', async ({ page }) => {
  page.route('**/health', (r) => r.fulfill({ json: { ok: true } }));
  page.route('**/print', (r) => {
    captured.print = r.request().postDataJSON();
    return r.fulfill({ json: { ok: true } });
  });
  page.route('**/api/sales/print-context**', (r) =>
    r.fulfill({ json: { receiptPaperSize: 'thermal80', companyName: 'واصل ERP' } }));
  await page.goto('/invoices');
  await page.getByTestId('inv-row-print-9').click();
  await expect.poll(() => captured.print, { timeout: 10_000 }).toBeTruthy();
  expect(captured.print.receipt.header.invoiceNo).toBe('S-2026-000009');
  await expect(page.getByTestId('inv-print-note')).toContainText('تم إرسال الفاتورة');
});

test('negative: list load failure shows visible error, not empty silence', async ({ page }) => {
  await mockList(page, 500);
  await page.goto('/invoices');
  await expect(page.getByTestId('inv-load-error')).toContainText('فشل الخادم');
});
