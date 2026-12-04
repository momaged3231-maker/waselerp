import { test, expect } from '@playwright/test';
import { signIn, failRoute } from '../helpers';

const statement = {
  supplier: { party_id: 1, name: 'مورد اختبار' },
  period: { from: '2026-12-01', to: '2026-12-04' },
  ap_aging: { current: 100, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_90_plus: 0, total: 100 },
  ap_items: [{ invoice_no: 'P-2026-000001', date: '2026-12-01', due_date: '2026-12-31', amount: 100, paid: 0, remaining: 100, days_past_due: 3 }],
  grni_memo: { total: 0, items: [] },
  advances: { available: 0, applied: 0, total: 0, items: [] },
  net_position: 100,
};

test.beforeEach(async ({ page }) => { await signIn(page); });

test('positive: supplier statement renders real rows', async ({ page }) => {
  await page.route('**/api/parties?type=2**', (r) => r.fulfill({ json: [{ partyId: 1, name: 'مورد اختبار' }] }));
  await page.route('**/api/purchases/suppliers/1/statement**', (r) => r.fulfill({ json: statement }));
  await page.goto('/purchases/supplier-statement');
  await page.locator('select').first().selectOption('1');
  await page.getByRole('button', { name: 'عرض الكشف' }).click();
  await expect(page.getByTestId('selected-supplier-name')).toContainText('مورد اختبار');
  await expect(page.locator('.print-header')).toContainText('مورد اختبار');
  await expect(page.getByText('أعمار الذمم والفواتير المفتوحة')).toBeVisible();
  await expect(page.getByText('P-2026-000001')).toBeVisible();
  await expect(page.getByRole('heading', { name: /مذكرة GRNI/ })).toBeVisible();
});

test('negative: API failure is visible, not a silent empty page', async ({ page }) => {
  await page.route('**/api/parties?type=2**', (r) => r.fulfill({ json: [{ partyId: 1, name: 'مورد اختبار' }] }));
  await failRoute(page, '**/api/purchases/suppliers/1/statement**');
  await page.goto('/purchases/supplier-statement');
  await page.locator('select').first().selectOption('1');
  await page.getByRole('button', { name: 'عرض الكشف' }).click();
  await expect(page.getByText(/فشل متعمّد|تعذّر تحميل الكشف/)).toBeVisible();
});
