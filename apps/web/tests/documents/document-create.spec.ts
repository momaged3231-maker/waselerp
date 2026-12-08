import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const captured: Record<string, any> = {};
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test.beforeEach(async ({ page }) => {
  delete captured.party; delete captured.items; delete captured.quotation;
  await signIn(page);
  // Empty production-like database: no customers and no items at all.
  page.route('**/api/parties?type=1**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/items?pageSize=500**', (r) => r.fulfill({ json: [] }));
  page.route('**/api/catalog/warehouses**', (r) => r.fulfill({ json: [{ warehouseId: 1, name: 'المخزن' }] }));
  page.route('**/api/parties', (r) => {
    if (r.request().method() === 'POST') { captured.party = r.request().postDataJSON(); return r.fulfill({ json: { partyId: 9 } }); }
    return r.fulfill({ json: [] });
  });
  page.route('**/api/items', (r) => {
    if (r.request().method() === 'POST') { (captured.items ??= []).push(r.request().postDataJSON()); return r.fulfill({ json: { itemId: 12 } }); }
    return r.fulfill({ json: { items: [] } });
  });
  page.route('**/api/quotations', (r) => {
    captured.quotation = r.request().postDataJSON();
    return r.fulfill({ json: { quotationId: 7 } });
  });
  page.route('**/api/quotations?**', (r) => r.fulfill({ json: [] }));
});

test('quotation on an empty DB: type new customer + item, confirm, and everything is saved via API', async ({ page }) => {
  await page.goto('/documents');
  await page.getByTestId('new-document').click();
  await expect(page.getByTestId('dc-date')).toHaveValue(todayISO());
  await page.getByTestId('dc-party-input').fill('عميل جديد');
  await page.getByTestId('dc-item-input-0').fill('صنف جديد');
  await page.getByTestId('dc-save').click();
  await expect(page.getByTestId('dc-new-party-confirm')).toContainText('عميل جديد');
  await page.getByTestId('dc-new-party-yes').click();
  await expect(page.getByTestId('dc-new-items-confirm')).toBeVisible();
  await page.getByTestId('dc-new-items-yes').click();
  await expect.poll(() => captured.quotation, { timeout: 10_000 }).toBeTruthy();
  expect(captured.party).toMatchObject({ name: 'عميل جديد', partyType: 1 });
  expect(captured.items[0]).toMatchObject({ name: 'صنف جديد', baseUnitId: 1 });
  expect(captured.quotation.partyId).toBe(9);
  expect(captured.quotation.lines[0].itemId).toBe(12);
});
