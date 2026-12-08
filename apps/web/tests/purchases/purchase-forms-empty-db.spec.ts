import { test, expect, type Page } from '@playwright/test';
import { signIn, failRoute } from '../helpers';

test.setTimeout(60_000);
const captured: Record<string, any> = {};
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function mockPo(page: Page, empty: boolean) {
  page.route('**/api/parties?type=2**', (r) =>
    r.fulfill({ json: empty ? [] : [{ partyId: 7, code: 'SUP-7', name: 'مورد اختبار' }] }));
  page.route('**/api/items?pageSize=500**', (r) =>
    r.fulfill({ json: empty ? [] : [{ itemId: 11, code: 'ITM-11', name: 'شاشة اختبار', costPrice: 100, baseUnitId: 1 }] }));
  page.route('**/api/catalog/warehouses**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/orders?type=2**', (r) => r.fulfill({ json: [] }));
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
    return r.fulfill({ json: [] });
  });
  page.route('**/api/orders', (r) => {
    if (r.request().method() === 'POST') {
      captured.order = r.request().postDataJSON();
      return r.fulfill({ json: { orderId: 301 } });
    }
    return r.fulfill({ json: [] });
  });
}

test.beforeEach(async ({ page }) => {
  delete captured.order; delete captured.newParty; delete captured.newItems;
  await signIn(page);
});

test('purchase order: existing supplier/item picked by type-ahead, date=today, steppers, payload reaches API', async ({ page }) => {
  await mockPo(page, false);
  await page.goto('/purchases/purchase-orders');
  await page.getByTestId('new-po').click();
  await expect(page.getByTestId('po-date')).toHaveValue(todayISO());

  await page.getByTestId('po-supplier-input').fill('مورد');
  await page.getByTestId('po-supplier-option-7').click();
  await page.getByTestId('po-item-0-input').fill('شاشة');
  await page.getByTestId('po-item-0-option-11').click();
  await expect(page.getByTestId('po-price-0')).toHaveValue('100');

  await page.getByTestId('po-qty-inc-0').click();
  await expect(page.getByTestId('po-qty-0')).toHaveValue('2');
  await page.getByTestId('po-price-inc-0').click();
  await expect(page.getByTestId('po-price-0')).toHaveValue('101');

  await page.getByTestId('po-save').click();
  await expect.poll(() => captured.order, { timeout: 10_000 }).toBeTruthy();
  expect(captured.order).toMatchObject({ orderType: 2, partyId: 7, orderDate: todayISO() });
  expect(captured.order.lines[0]).toMatchObject({ itemId: 11, quantity: 2, unitPrice: 101, unitId: 1 });
});

test('purchase order on empty DB: create supplier and item explicitly, save with returned ids', async ({ page }) => {
  await mockPo(page, true);
  await page.goto('/purchases/purchase-orders');
  await page.getByTestId('new-po').click();

  await page.getByTestId('po-supplier-input').fill('مورد جديد');
  await page.getByTestId('po-supplier-create').click();
  await expect(page.getByTestId('po-supplier-created')).toContainText('مورد جديد');

  await page.getByTestId('po-item-0-input').fill('صنف جديد');
  await page.getByTestId('po-item-0-create').click();
  await expect(page.getByTestId('po-item-0-created')).toContainText('صنف جديد');

  await page.getByTestId('po-qty-0').fill('3');
  await page.getByTestId('po-save').click();
  await expect.poll(() => captured.order, { timeout: 10_000 }).toBeTruthy();
  expect(captured.newParty).toMatchObject({ name: 'مورد جديد', partyType: 2 });
  expect(captured.newItems[0]).toMatchObject({ name: 'صنف جديد', baseUnitId: 1 });
  expect(captured.order.partyId).toBe(8);
  expect(captured.order.lines[0]).toMatchObject({ itemId: 12, quantity: 3 });
});

test('purchase order: empty supplier/item shows visible error, no silent save', async ({ page }) => {
  await mockPo(page, true);
  await page.goto('/purchases/purchase-orders');
  await page.getByTestId('new-po').click();
  await page.getByTestId('po-save').click();
  await expect(page.getByTestId('po-error')).toContainText('اكتب اسم المورد');
  expect(captured.order).toBeUndefined();
});

test('purchase order: failed reference lookup shows visible message and manual entry still works', async ({ page }) => {
  await mockPo(page, true);
  await failRoute(page, '**/api/parties?type=2**', 'فشل تحميل الموردين');
  await page.goto('/purchases/purchase-orders');
  await page.getByTestId('new-po').click();
  await expect(page.getByText(/تعذّر تحميل: الموردين/)).toBeVisible();
  await page.getByTestId('po-supplier-input').fill('مورد يدوي');
  await page.getByTestId('po-supplier-create').click();
  await expect.poll(() => captured.newParty, { timeout: 10_000 }).toBeTruthy();
  expect(captured.newParty.name).toBe('مورد يدوي');
});

test('claim on empty DB: create supplier explicitly and save with returned id', async ({ page }) => {
  page.route('**/api/parties?type=2**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/purchases/claims?**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/parties', (r) => {
    if (r.request().method() === 'POST') {
      captured.claimParty = r.request().postDataJSON();
      return r.fulfill({ json: { partyId: 18 } });
    }
    return r.fulfill({ json: [] });
  });
  page.route('**/api/purchases/claims', (r) => {
    if (r.request().method() === 'POST') {
      captured.claim = r.request().postDataJSON();
      return r.fulfill({ json: { claim_id: 9 } });
    }
    return r.fulfill({ json: [] });
  });
  await page.goto('/purchases/claims');
  await page.getByRole('button', { name: 'مطالبة جديدة' }).click();
  await page.getByTestId('cl-supplier-input').fill('مورد مطالبة');
  await page.getByTestId('cl-supplier-create').click();
  await expect(page.getByTestId('cl-supplier-created')).toContainText('مورد مطالبة');
  await page.getByTestId('cl-amount').fill('750');
  await page.getByTestId('cl-save').click();
  await expect.poll(() => captured.claim, { timeout: 10_000 }).toBeTruthy();
  expect(captured.claimParty).toMatchObject({ name: 'مورد مطالبة', partyType: 2 });
  expect(captured.claim).toMatchObject({ partyId: 18, claimAmount: 750 });
});
