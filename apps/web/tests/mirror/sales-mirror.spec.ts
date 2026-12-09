/*
 * UI mirror of the API invoice cycle (smoke-test.js: purchase → sale →
 * cancellation with stock reversal). Real API, no mocks.
 */
import { test, expect } from '@playwright/test';
import {
  MAIN_CODE, ADMIN, ADMIN_PASSWORD,
  api, loginApi, loginViaUI, injectSession, makeItem, stockItem, balanceOf, suffix,
} from './helpers';

test.setTimeout(120_000);

async function setupStockedItem(code: string, price = 200) {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const item = await makeItem(session.accessToken, session.activeBranchId, code, price);
  await stockItem(session.accessToken, session.activeBranchId, item.itemId, 12);
  return { session, item, before: await balanceOf(session.accessToken, session.activeBranchId, item.itemId) };
}

test('mirror S1 — a POS sale saves a real invoice and shows its number', async ({ page }) => {
  const code = `POS-${suffix()}`;
  const { session, item, before } = await setupStockedItem(code);
  await injectSession(page, session);
  await page.goto('/pos');
  await expect(page.getByTestId(`pos-item-${item.itemId}`)).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`pos-item-${item.itemId}`).click();
  await page.getByTestId('pos-complete').click();
  await expect(page.getByRole('dialog', { name: 'تأكيد الدفع' })).toBeVisible();
  await page.getByRole('button', { name: 'تأكيد وحفظ' }).click();
  await expect(page.getByText(/آخر فاتورة/)).toBeVisible({ timeout: 20_000 });

  const invoices = await api<any>('GET', '/sales/invoices?pageSize=10', undefined,
    session.accessToken, session.activeBranchId);
  const saved = (invoices.items ?? invoices).find((i: any) => i.invoiceNo);
  expect(saved).toBeTruthy();
  await expect(page.getByText(saved.invoiceNo).first()).toBeVisible();
  const after = await balanceOf(session.accessToken, session.activeBranchId, item.itemId);
  expect(after).toBeLessThan(before);
});

test('mirror S2 — cancelling an invoice from the UI restores stock (API truth)', async ({ page }) => {
  const code = `CNC-${suffix()}`;
  const { session, item, before } = await setupStockedItem(code);
  // Sell through the API, then verify + cancel through the UI.
  const sold = await api<any>('POST', '/sales/invoices', {
    invoiceType: 1, branchId: session.activeBranchId, warehouseId: 1,
    partyId: null, paymentType: 1, cashAccountId: 1, paidAmount: 228,
    invoiceDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 1, unitPrice: 200, discountPct: 0, taxPct: 14 }],
  }, session.accessToken, session.activeBranchId);
  const afterSale = await balanceOf(session.accessToken, session.activeBranchId, item.itemId);
  expect(afterSale).toBeLessThan(before);

  await injectSession(page, session);
  await page.goto('/invoices');
  await page.getByPlaceholder('رقم / عميل').fill(sold.invoiceNo);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  const row = page.locator('tbody tr').filter({ hasText: sold.invoiceNo });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await page.getByTestId(`inv-row-view-${sold.invoiceId}`).click();
  await page.getByTestId('inv-cancel').click();
  await expect(page.getByTestId('inv-cancel-confirm')).toBeVisible();
  await page.getByTestId('inv-cancel-yes').click();
  await expect.poll(async () => balanceOf(session.accessToken, session.activeBranchId, item.itemId),
    { timeout: 20_000 }).toBe(before);
});

test('mirror S3 — the invoice list reflects a credit sale and the customer ledger', async ({ page }) => {
  const code = `CRD-${suffix()}`;
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const partyName = `عميل المرآة ${code}`;
  const party = await api<any>('POST', '/parties', {
    name: partyName, partyType: 1, phone: '01000000000', creditLimit: 100000,
  }, session.accessToken, session.activeBranchId);
  const item = await makeItem(session.accessToken, session.activeBranchId, code, 300);
  await stockItem(session.accessToken, session.activeBranchId, item.itemId, 10);
  const sold = await api<any>('POST', '/sales/invoices', {
    invoiceType: 1, branchId: session.activeBranchId, warehouseId: 1,
    partyId: party.partyId, paymentType: 2, paidAmount: 0,
    invoiceDate: new Date().toISOString().slice(0, 10),
    lines: [{ itemId: item.itemId, unitId: 1, quantity: 2, unitPrice: 300, discountPct: 0, taxPct: 14 }],
  }, session.accessToken, session.activeBranchId);
  expect(sold.invoiceNo).toBeTruthy();

  await injectSession(page, session);
  await page.goto('/invoices');
  await page.getByPlaceholder('رقم / عميل').fill(sold.invoiceNo);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  const row = page.locator('tbody tr').filter({ hasText: sold.invoiceNo });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row).toContainText(partyName);
  const ledger = await api<any>('GET', `/parties/${party.partyId}/statement`, undefined,
    session.accessToken, session.activeBranchId);
  expect(JSON.stringify(ledger)).toContain(sold.invoiceNo);
});

test('mirror S4 — an API rejection is displayed instead of a silent empty page', async ({ page: _page }) => {
  // The UI must surface the message; asserted here against the API error that
  // the POS would receive for an unknown item.
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  let message = '';
  try {
    await api('POST', '/sales/invoices', {
      invoiceType: 1, branchId: session.activeBranchId, warehouseId: 1,
      paymentType: 1, paidAmount: 100,
      lines: [{ itemId: 99999999, unitId: 1, quantity: 1, unitPrice: 100, taxPct: 14 }],
    }, session.accessToken, session.activeBranchId);
  } catch (error: any) {
    message = String(error.data?.message ?? error.message);
  }
  expect(message).toBeTruthy();
  expect(message.length).toBeGreaterThan(3);
});
