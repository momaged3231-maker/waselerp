import { test, expect } from '@playwright/test';
import { signIn, failRoute } from '../helpers';

const count = {
  stockCountId: 1, countNo: 'SC-1-2026-000001', countDate: '2026-12-02',
  warehouseId: 1, warehouseName: 'مخزن اختبار', status: 1, lineCount: 1, totalDifference: 0,
};
const detail = {
  header: { ...count, blindCount: true, employeeName: 'عدّاد اختبار' },
  lines: [{ lineId: 1, itemId: 1, itemName: 'صنف اختبار', unitName: 'قطعة', expectedQty: null, countedQty: 10, differenceQty: null, differenceValue: null }],
};

test.beforeEach(async ({ page }) => { await signIn(page); });

test('positive: stocktake list + blind detail + create modal', async ({ page }) => {
  await page.route('**/api/warehouses**', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'مخزن اختبار' }] }));
  await page.route('**/api/hr/employees**', (r) => r.fulfill({ json: [{ employeeId: 1, name: 'عدّاد اختبار' }] }));
  await page.route('**/api/stock-counts**', (r) => r.fulfill({ json: [count] }));
  await page.route('**/api/stock-counts/1**', (r) => r.fulfill({ json: detail }));
  await page.goto('/inventory/stocktakes');
  await expect(page.getByText('SC-1-2026-000001')).toBeVisible();
  await page.getByText('SC-1-2026-000001').click();
  await expect(page.getByText('صنف اختبار')).toBeVisible();
  await expect(page.getByText('أعمى: نعم')).toBeVisible();
  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: 'جرد جديد' }).click();
  await expect(page.getByText('جرد أعمى (إخفاء الرصيد الدفتري)')).toBeVisible();
});

test('negative: API failure shows error', async ({ page }) => {
  await page.route('**/api/warehouses**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/hr/employees**', (r) => r.fulfill({ json: [] }));
  await failRoute(page, '**/api/stock-counts**');
  await page.goto('/inventory/stocktakes');
  await expect(page.getByText(/فشل متعمّد|تعذّر تحميل الجرد/)).toBeVisible();
});
