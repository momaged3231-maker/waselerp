import { test, expect, type Page } from '@playwright/test';
import { SESSION } from '../helpers';

/**
 * Deep links that name a tab used to be applied in an effect. The effect runs
 * after the first render, so the default tab had already started loading: its
 * response could land after the deep-linked one and overwrite it (the reports
 * bug fixed in #7), or at best it cost a second request and a double mount.
 *
 * These specs drive each screen with a deep link and a deliberately slow
 * response for the default tab's endpoint. Two things must hold:
 *   - the default tab's data is never requested at all;
 *   - the rows on screen belong to the tab the link named, even after the
 *     slow response would have arrived.
 */

type Handler = { match: string; body?: any; delayMs?: number };

type Recorder = { requests: string[] };

async function openScreen(page: Page, path: string, handlers: Handler[] = []): Promise<Recorder> {
  const recorder: Recorder = { requests: [] };
  await page.addInitScript((session) => {
    window.localStorage.setItem('wasel.session', JSON.stringify(session));
  }, SESSION);
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const pathAndQuery = url.pathname.replace(/^\/api/, '') + url.search;
    recorder.requests.push(pathAndQuery);
    const handler = handlers.find((entry) => pathAndQuery.startsWith(entry.match));
    if (handler?.delayMs) await new Promise((resolve) => setTimeout(resolve, handler.delayMs));
    return route.fulfill({ json: handler?.body ?? [] });
  });
  await page.goto(path);
  return recorder;
}

const calls = (recorder: Recorder, prefix: string) =>
  recorder.requests.filter((entry) => entry.startsWith(prefix));

test('documents: ?tab=orders never requests the quotations list', async ({ page }) => {
  const recorder = await openScreen(page, '/documents/?tab=orders', [
    {
      match: '/quotations',
      body: [{ quotationId: 1, quotationNo: 'QTN-DEFAULT', partyName: 'عرض افتراضي', totalAmount: 10, status: 1 }],
      delayMs: 500,
    },
    { match: '/orders', body: [{ orderId: 2, orderNo: 'ORD-DEEP', partyName: 'طلب عميق', totalAmount: 20, status: 2 }] },
  ]);

  await expect(page.getByText('ORD-DEEP')).toBeVisible();
  // Let the slow default-tab response land, then prove it changed nothing.
  await page.waitForTimeout(800);
  await expect(page.getByText('ORD-DEEP')).toBeVisible();
  await expect(page.getByText('QTN-DEFAULT')).toHaveCount(0);
  expect(calls(recorder, '/quotations')).toEqual([]);
});

test('definitions: ?tab=units never requests the branches list', async ({ page }) => {
  const recorder = await openScreen(page, '/definitions/?tab=units', [
    { match: '/admin/branches', body: [{ branchId: 1, code: 'MAIN', name: 'فرع افتراضي' }], delayMs: 500 },
    { match: '/catalog/units', body: [{ unitId: 7, code: 'U-7', name: 'وحدة عميقة', factor: 1 }] },
  ]);

  await expect(page.getByText('وحدة عميقة')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByText('وحدة عميقة')).toBeVisible();
  expect(calls(recorder, '/admin/branches')).toEqual([]);
});

test('warehouses: ?tab=stock-report never mounts the stock-voucher screen', async ({ page }) => {
  const recorder = await openScreen(page, '/warehouses/?tab=stock-report', [
    { match: '/stock-vouchers', body: [{ stockVoucherId: 1, voucherNo: 'SV-DEFAULT', voucherType: 1 }], delayMs: 500 },
    { match: '/inventory/balances', body: [{ warehouseId: 3, warehouseName: 'مخزن عميق', branchName: 'MAIN', onHandQty: 5, value: 100 }] },
    { match: '/inventory/movements', body: [] },
  ]);

  await expect(page.getByText('مخزن عميق').first()).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByText('مخزن عميق').first()).toBeVisible();
  expect(calls(recorder, '/stock-vouchers')).toEqual([]);
});

test('settings: ?tab=users opens the users tab, not the general one', async ({ page }) => {
  const recorder = await openScreen(page, '/settings/?tab=users', [
    { match: '/admin/users', body: [{ userId: 1, userName: 'mo-admin', fullName: 'مدير النظام', isActive: true }] },
    { match: '/admin/roles', body: [{ roleId: 1, name: 'مدير' }] },
    { match: '/admin/settings', body: {} },
  ]);

  await expect(page.getByText('mo-admin')).toBeVisible();
  // The general tab's own field must not be on screen: the deep link decides the
  // tab before the first load effect, so the general tab never mounts.
  await expect(page.getByText('السماح برصيد الصنف بالسالب')).toHaveCount(0);
  expect(calls(recorder, '/admin/users')).toHaveLength(1);
});

test('stocktakes: ?status=1 requests the filtered list only', async ({ page }) => {
  const recorder = await openScreen(page, '/inventory/stocktakes/?status=1', [
    { match: '/stock-counts?status=1', body: [{ stockCountId: 1, countNo: 'SC-OPEN', warehouseName: 'مخزن عميق', status: 1 }] },
    { match: '/stock-counts', body: [{ stockCountId: 2, countNo: 'SC-ALL', warehouseName: 'مخزن افتراضي', status: 2 }], delayMs: 500 },
    { match: '/catalog/warehouses', body: [] },
    { match: '/hr/employees', body: [] },
  ]);

  await expect(page.getByText('SC-OPEN')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByText('SC-OPEN')).toBeVisible();
  await expect(page.getByText('SC-ALL')).toHaveCount(0);
  expect(recorder.requests.filter((entry) => entry === '/stock-counts')).toEqual([]);
});
