import { test, expect } from '@playwright/test';
import { signIn } from '../helpers';

const alert = { itemId: 1, name: 'شاشة اختبار', warehouseName: 'المخزن', onHand: 2, reorderPoint: 10, unitName: 'قطعة' };

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.route('**/api/reports/dashboard', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/reports/top-items', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/reports/sales-by-hour', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/inventory/balances**', (r) => r.fulfill({ json: [] }));
});

test('reorder alert shows a top-bar badge and opens the report', async ({ page }) => {
  await page.route('**/api/inventory/reorder-alerts', (r) =>
    r.fulfill({ json: [alert, { ...alert, itemId: 2, name: 'ماوس' }] }));
  await page.goto('/');
  await expect(page.getByTestId('low-stock-badge')).toContainText('2 تحت حد الطلب');
  await page.getByTestId('low-stock-badge').click();
  await expect(page).toHaveURL(/warehouses\?tab=reorder$/);
  await expect(page.getByRole('button', { name: 'تقرير الأصناف تحت حد الطلب' })).toBeVisible();
  await expect(page.getByText(/الأصناف تحت حد الطلب \(2\)/)).toBeVisible();
});

test('no low stock means no badge and a calm dashboard', async ({ page }) => {
  await page.route('**/api/inventory/reorder-alerts', (r) => r.fulfill({ json: [] }));
  await page.goto('/');
  await expect(page.getByTestId('low-stock-badge')).toHaveCount(0);
  await expect(page.getByText('كل الأصناف فوق الحد')).toBeVisible();
});

test('failed alert lookup never breaks the dashboard', async ({ page }) => {
  await page.route('**/api/inventory/reorder-alerts', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }));
  await page.goto('/');
  await expect(page.getByTestId('low-stock-badge')).toHaveCount(0);
  await expect(page.getByText('مبيعات اليوم')).toBeVisible();
});
