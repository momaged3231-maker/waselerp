import { test, expect } from '@playwright/test';
import { signIn } from '../helpers';

const suppliers = [{ partyId: 7, name: 'مورد الاختبار' }];
const items = [{ itemId: 11, name: 'شاشة اختبار', code: 'ITM-11', baseUnitId: 1, costPrice: 300 }];
const warehouses = [{ warehouseId: 1, name: 'المخزن الرئيسي' }];
const order = { orderId: 101, orderNo: 'PO-2026-000101', status: 2, partyId: 7, partyName: 'مورد الاختبار', warehouseId: 1, totalAmount: 3420 };
const orderDetail = {
  header: order,
  lines: [{ lineId: 501, itemId: 11, itemName: 'شاشة اختبار', quantity: 10, deliveredQty: 0, unitPrice: 300 }],
};
const receipt = { receiptId: 201, receiptNo: 'GRN-2026-000201', partyId: 7, partyName: 'مورد الاختبار', warehouseId: 1, lineCount: 1 };
const receiptDetail = {
  receiptId: 201,
  lines: [{ lineId: 601, itemId: 11, itemName: 'شاشة اختبار', acceptedQty: 10, unitCost: 300 }],
};

function mockCommon(page: any, captured: any) {
  page.route('**/api/parties?type=2**', (r: any) => r.fulfill({ json: suppliers }));
  page.route('**/api/items?pageSize=500**', (r: any) => r.fulfill({ json: items }));
  page.route('**/api/catalog/warehouses**', (r: any) => r.fulfill({ json: warehouses }));
  page.route('**/api/treasury/accounts**', (r: any) => r.fulfill({ json: [{ cashAccountId: 5, name: 'الصندوق' }] }));
  page.route('**/api/tax-categories**', (r: any) => r.fulfill({ json: [{ code: 'standard', rate: 14, isDefault: true }] }));
  page.route('**/api/purchases/receipts?limit=200**', (r: any) => r.fulfill({ json: [receipt] }));
  page.route('**/api/purchases/receipts/201**', (r: any) => r.fulfill({ json: receiptDetail }));
  page.route('**/api/orders?type=2**', (r: any) => r.fulfill({ json: captured.orderCreated ? [order] : [] }));
  page.route('**/api/orders/101**', (r: any) => r.fulfill({ json: orderDetail }));
  page.route('**/api/sales/invoices?type=2**', (r: any) => r.fulfill({
    json: { items: captured.invoiceCreated ? [{ invoiceId: 301, invoiceNo: 'P-2026-000301', invoiceType: 2, totalAmount: 3420, paidAmount: 0, partyName: 'مورد الاختبار', branchName: 'الفرع الرئيسي' }] : [], totals: null },
  }));
}

test.beforeEach(async ({ page }) => { await signIn(page); });

test('positive: purchase order -> GRN -> purchase invoice with receipt link', async ({ page }) => {
  const captured: any = {};
  await mockCommon(page, captured);
  page.route('**/api/orders', (r: any) => {
    captured.orderBody = r.request().postDataJSON();
    captured.orderCreated = true;
    return r.fulfill({ json: { orderId: 101 } });
  });
  page.route('**/api/purchases/receipts', (r: any) => {
    captured.receiptBody = r.request().postDataJSON();
    return r.fulfill({ json: { receiptId: 201 } });
  });
  page.route('**/api/sales/invoices', (r: any) => {
    captured.invoiceBody = r.request().postDataJSON();
    captured.invoiceCreated = true;
    return r.fulfill({ json: { invoiceId: 301 } });
  });

  await page.goto('/purchases/purchase-orders');
  await expect(page.getByTestId('new-po')).toBeVisible();
  await page.getByTestId('new-po').click();
  await page.getByTestId('po-supplier-input').fill('مورد');
  await page.getByTestId('po-supplier-option-7').click();
  await page.getByTestId('po-item-0-input').fill('شاشة');
  await page.getByTestId('po-item-0-option-11').click();
  await page.getByTestId('po-save').click();
  await expect(page.getByText('تم إنشاء أمر الشراء')).toBeVisible();
  expect(captured.orderBody.orderType).toBe(2);
  expect(captured.orderBody.lines[0]).toMatchObject({ itemId: 11, quantity: 1, unitPrice: 300 });

  await page.getByTestId('grn-open-101').click();
  await expect(page.getByTestId('grn-save')).toBeVisible();
  await page.getByTestId('grn-save').click();
  await expect(page.getByText('تم تسجيل الاستلام')).toBeVisible();
  expect(captured.receiptBody.orderId).toBe(101);
  expect(captured.receiptBody.lines[0]).toMatchObject({ orderLineId: 501, acceptedQty: 10, unitCost: 300 });

  await page.goto('/invoices');
  await expect(page.getByTestId('new-purchase-invoice')).toBeVisible();
  await page.getByTestId('new-purchase-invoice').click();
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-supplier-option-7').click();
  await page.getByTestId('pi-receipt').selectOption('201');
  await expect(page.getByTestId('pi-item-input-0')).toHaveValue('شاشة اختبار');
  await page.getByTestId('pi-save').click();
  await expect(page.getByText('P-2026-000301')).toBeVisible();
  expect(captured.invoiceBody.invoiceType).toBe(2);
  expect(captured.invoiceBody.receiptLinks).toEqual([{ receiptLineId: 601, qty: 10 }]);
});

test('negative: API 400 is visible in both purchase forms (no silent failure)', async ({ page }) => {
  const captured: any = {};
  await mockCommon(page, captured);
  page.route('**/api/orders', (r: any) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'المورد مطلوب', statusCode: 400 }) }));
  await page.goto('/purchases/purchase-orders');
  await page.getByTestId('new-po').click();
  await page.getByTestId('po-supplier-input').fill('مورد');
  await page.getByTestId('po-supplier-option-7').click();
  await page.getByTestId('po-item-0-input').fill('شاشة');
  await page.getByTestId('po-item-0-option-11').click();
  await page.getByTestId('po-save').click();
  await expect(page.getByTestId('po-error')).toContainText('المورد مطلوب');

  await page.goto('/invoices');
  page.route('**/api/sales/invoices', (r: any) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'الكمية يجب أن تكون أكبر من صفر', statusCode: 400 }) }));
  await page.getByTestId('new-purchase-invoice').click();
  await page.getByTestId('pi-supplier-input').fill('مورد');
  await page.getByTestId('pi-supplier-option-7').click();
  await page.getByTestId('pi-item-input-0').fill('شاشة');
  await page.getByTestId('pi-item-option-0-11').click();
  await page.getByTestId('pi-save').click();
  await expect(page.getByTestId('pi-error')).toContainText('الكمية يجب أن تكون أكبر من صفر');
});

