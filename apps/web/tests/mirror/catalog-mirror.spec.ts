/*
 * UI mirror of the API catalogue / stock checks (smoke-test.js:
 * items, units, balances). Real API, no mocks.
 */
import { test, expect } from '@playwright/test';
import {
  MAIN_CODE, ADMIN, ADMIN_PASSWORD,
  loginApi, loginViaUI, makeItem, stockItem, balanceOf, suffix,
} from './helpers';

test.setTimeout(90_000);

async function openItems(page: any) {
  await page.goto('/definitions');
  await page.getByRole('button', { name: 'تعريف صنف' }).click();
}

test('mirror C1 — an item created through the API is visible in the UI list', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const code = `MIR-${suffix()}`;
  await makeItem(session.accessToken, session.activeBranchId, code, 175);
  await loginViaUI(page);
  await openItems(page);

  await page.getByPlaceholder('بحث').fill(code);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  const row = page.locator('tbody tr').filter({ hasText: code });
  await expect(row).toBeVisible({ timeout: 15_000 });
  // Money is rendered with Arabic-Indic digits — normalise before comparing.
  const shown = await row.innerText();
  const latin = shown.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  expect(latin).toContain('175');
});

test('mirror C2 — a GRN stock movement is reflected in the item balance on screen', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const code = `STK-${suffix()}`;
  const item = await makeItem(session.accessToken, session.activeBranchId, code, 120);
  await stockItem(session.accessToken, session.activeBranchId, item.itemId, 17);
  const balance = await balanceOf(session.accessToken, session.activeBranchId, item.itemId);
  expect(balance).toBeGreaterThanOrEqual(17);

  await loginViaUI(page);
  await openItems(page);
  await page.getByPlaceholder('بحث').fill(code);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  const row = page.locator('tbody tr').filter({ hasText: code });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText(String(balance));
});

test('mirror C3 — a duplicate item code is refused by the API and the Arabic error is shown', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const code = `DUP-${suffix()}`;
  await makeItem(session.accessToken, session.activeBranchId, code);
  await loginViaUI(page);
  await openItems(page);

  const form = page.locator('form.card');
  await form.locator('input').nth(0).fill(code); // الكود
  await form.locator('input').nth(2).fill('صنف مكرر'); // الاسم
  // Wait for the list to render the item first — otherwise the "before"
  // count races the async load and the assertion compares 0 to 1.
  const row = page.locator('tbody tr').filter({ hasText: code });
  await expect(row).toBeVisible({ timeout: 15_000 });
  const before = await row.count();
  await form.getByRole('button', { name: 'حفظ' }).click();
  // ItemsScreen renders its own inline error (not the definitions hub's one).
  await expect(form.locator('.text-rose-600').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('tbody tr').filter({ hasText: code })).toHaveCount(before);
});

test('mirror C4 — searching for a missing item shows the explicit empty state', async ({ page }) => {
  await loginViaUI(page);
  await openItems(page);
  await page.getByPlaceholder('بحث').fill(`NO-SUCH-ITEM-${suffix()}`);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  await expect(page.getByText('لا توجد أصناف')).toBeVisible({ timeout: 15_000 });
});

test('mirror C5 — another company cannot see this company’s item', async ({ page }) => {
  const other = process.env.E2E_OTHER_COMPANY_CODE;
  test.skip(!other, 'set E2E_OTHER_COMPANY_CODE to enable the cross-tenant check');
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  const code = `ISO-${suffix()}`;
  await makeItem(session.accessToken, session.activeBranchId, code);

  await loginViaUI(page, { code: other! });
  await openItems(page);
  await page.getByPlaceholder('بحث').fill(code);
  await page.getByRole('button', { name: 'بحث', exact: true }).click();
  await expect(page.getByText('لا توجد أصناف')).toBeVisible({ timeout: 15_000 });
});
