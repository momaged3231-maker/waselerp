import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const captured: Record<string, any> = {};
const lookupRow = {
  itemId: 11, code: 'ITM-11', name: 'صنف اختبار', barcode: 'BAR-1',
  barcodes: ['BAR-1', 'BAR-2'],
  baseUnitId: 1, sellPrice: 100, costPrice: 80, vatPct: 14, discountPct: 0,
  unitName: 'قطعة', onHandQty: 5,
};

async function injectFakeCamera(page: Page) {
  await page.addInitScript(() => {
    const stream: any = new MediaStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => stream },
    });
    (window as any).__scanQueue = [];
    (window as any).BarcodeDetector = class {
      static getSupportedFormats() { return Promise.resolve(['ean_13']); }
      async detect() {
        const q = (window as any).__scanQueue;
        return q.length ? [{ rawValue: q.shift() }] : [];
      }
    };
  });
}

function mockScannerAPIs(page: Page) {
  page.route('**/api/items**', (r) => {
    if (r.request().url().includes('/lookup')) {
      captured.lookupCode = r.request().url().match(/code=([^&]+)/)?.[1] ?? '';
      return r.fulfill({ json: ['BAR-1', 'BAR-2'].includes(captured.lookupCode) ? [lookupRow] : [] });
    }
    return r.fulfill({ json: { items: [], totals: null } });
  });
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await injectFakeCamera(page);
  await mockScannerAPIs(page);
  page.route('**/api/pos/held', (r) => r.fulfill({ json: [] }));
  page.route('**/api/catalog/warehouses', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'المخزن', isDefault: true }] }));
  page.route('**/api/catalog/units**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/treasury/accounts', (r) => r.fulfill({ json: [{ cashAccountId: 1, name: 'الصندوق' }] }));
  page.route('**/api/treasury/shifts/current', (r) => r.fulfill({ json: null }));
  page.route('**/api/treasury/shifts/policy', (r) => r.fulfill({ json: { requireShift: false } }));
  page.route('**/api/sales/reps', (r) => r.fulfill({ json: [] }));
  page.route('**/api/settings/print-profiles', (r) => r.fulfill({ json: [] }));
  page.route('**/api/sales/print-context**', (r) =>
    r.fulfill({ json: { autoPrintReceipt: false, defaultPaymentType: 1, defaultOrderType: 1, restaurantsEnabled: false } }));
  page.route('**/api/events/inventory**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 30000\n\n' }));
  page.route('**/api/parties**', (r) => r.fulfill({ json: { items: [] } }));
  page.route('**/api/pricing/resolve**', (r) => r.fulfill({ json: {} }));
});

test('scanner detects barcode, looks up item, adds to cart', async ({ page }) => {
  await page.goto('/pos');
  await page.getByTestId('pos-camera').click();
  await expect(page.getByTestId('scanner-modal')).toBeVisible();
  await page.evaluate(() => (window as any).__scanQueue.push('BAR-1'));
  await expect(page.getByTestId('scanner-msg')).toContainText('تمت الإضافة');
  await expect.poll(() => captured.lookupCode, { timeout: 10_000 }).toBe('BAR-1');
  await expect(page.getByTestId('pos-complete')).toBeEnabled();
});

test('unknown barcode shows clear Arabic message', async ({ page }) => {
  await page.goto('/pos');
  await page.getByTestId('pos-camera').click();
  await expect(page.getByTestId('scanner-modal')).toBeVisible();
  await page.evaluate(() => (window as any).__scanQueue.push('NOPE-9'));
  await expect(page.getByTestId('scanner-msg')).toContainText('لا يوجد صنف بالباركود: NOPE-9');
});

test('no BarcodeDetector uses ZXing; camera failure shows manual fallback', async ({ page }) => {
  await page.addInitScript(() => { delete (window as any).BarcodeDetector; });
  await page.goto('/pos');
  await page.evaluate(() => {
    (navigator as any).mediaDevices.getUserMedia = async () => { throw new Error('camera denied'); };
  });
  await page.getByTestId('pos-camera').click();
  await expect(page.getByTestId('scanner-camera-error')).toContainText('الإدخال اليدوي');
  await expect(page.getByTestId('scanner-manual')).toBeVisible();
});

test('manual barcode entry adds the item', async ({ page }) => {
  await page.goto('/pos');
  await page.getByTestId('pos-camera').click();
  await page.getByTestId('scanner-manual').fill('BAR-1');
  await page.getByTestId('scanner-manual').press('Enter');
  await expect(page.getByTestId('scanner-msg')).toContainText('تمت الإضافة');
  await expect.poll(() => captured.lookupCode, { timeout: 10_000 }).toBe('BAR-1');
});

test('a secondary barcode resolves to the same item', async ({ page }) => {
  await page.goto('/pos');
  await page.getByTestId('pos-camera').click();
  await page.evaluate(() => (window as any).__scanQueue.push('BAR-2'));
  await expect(page.getByTestId('scanner-msg')).toContainText('تمت الإضافة');
  await expect.poll(() => captured.lookupCode, { timeout: 10_000 }).toBe('BAR-2');
  await expect(page.getByTestId('pos-complete')).toBeEnabled();
});
