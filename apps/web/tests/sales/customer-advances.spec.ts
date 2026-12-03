import { test, expect } from '@playwright/test';
import { signIn, failRoute } from '../helpers';

const advance = {
  advanceId: 1, advanceNo: 'CA-1-000001', advanceDate: '2026-12-02',
  amount: 114, appliedAmount: 0, remainingAmount: 114, status: 1,
  partyId: 1, partyName: 'عميل اختبار', cashAccountId: 1, cashAccountName: 'الخزينة الرئيسية',
  applications: [], logs: [],
};

test.beforeEach(async ({ page }) => { await signIn(page); });

test('positive: advances list + detail modal + create modal', async ({ page }) => {
  await page.route('**/api/parties?type=1**', (r) => r.fulfill({ json: [{ partyId: 1, name: 'عميل اختبار' }] }));
  await page.route('**/api/treasury/accounts**', (r) => r.fulfill({ json: [{ cashAccountId: 1, name: 'الخزينة الرئيسية', type: 1 }] }));
  await page.route('**/api/sales/customer-advances/1**', (r) => r.fulfill({ json: advance }));
  await page.route('**/api/sales/customer-advances**', (r) => r.fulfill({ json: [advance] }));
  await page.goto('/sales/customer-advances');
  await expect(page.getByText('CA-1-000001')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'عميل اختبار' })).toBeVisible();
  await page.getByRole('button', { name: 'عرض' }).click();
  await expect(page.getByText('التطبيقات')).toBeVisible();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: 'دفعة جديدة' }).click();
  await expect(page.getByText('دفعة مقدمة جديدة')).toBeVisible();
});

test('negative: API failure shows error', async ({ page }) => {
  await page.route('**/api/parties?type=1**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/treasury/accounts**', (r) => r.fulfill({ json: [] }));
  await failRoute(page, '**/api/sales/customer-advances**');
  await page.goto('/sales/customer-advances');
  await expect(page.getByText(/فشل متعمّد|تعذّر تحميل الدفعات/)).toBeVisible();
});
