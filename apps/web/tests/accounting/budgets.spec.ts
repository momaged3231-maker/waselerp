import { test, expect } from '@playwright/test';
import { signIn, failRoute } from '../helpers';

const budget = {
  budgetId: 1, year: 2027, name: 'موازنة اختبار', status: 1,
  branchId: 1, createdByName: 'مدير النظام', lines: [],
};
const detail = { ...budget, lines: [{ accountCode: '4101', periodMonth: 1, plannedAmount: 100 }] };

test.beforeEach(async ({ page }) => { await signIn(page); });

test('positive: budgets list + detail + create line editor', async ({ page }) => {
  await page.route('**/api/accounting/accounts**', (r) => r.fulfill({ json: [{ accountId: 1, code: '4101', name: 'المبيعات', accountType: 4, isGroup: false }] }));
  await page.route('**/api/accounting/cost-centers**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/accounting/budgets/1**', (r) => r.fulfill({ json: detail }));
  await page.route('**/api/accounting/budgets**', (r) => r.fulfill({ json: [budget] }));
  await page.goto('/accounting/budgets');
  await expect(page.getByText('موازنة اختبار')).toBeVisible();
  await page.getByText('موازنة اختبار').click();
  await expect(page.getByRole('button', { name: 'عرض Budget vs Actual' })).toBeVisible();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: 'موازنة جديدة' }).click();
  await expect(page.getByRole('button', { name: '+ سطر' })).toBeVisible();
});

test('negative: API failure shows error', async ({ page }) => {
  await page.route('**/api/accounting/accounts**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/accounting/cost-centers**', (r) => r.fulfill({ json: [] }));
  await failRoute(page, '**/api/accounting/budgets**');
  await page.goto('/accounting/budgets');
  await expect(page.getByText(/فشل متعمّد|تعذّر تحميل الموازنات/)).toBeVisible();
});
