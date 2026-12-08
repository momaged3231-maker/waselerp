import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

test.setTimeout(60_000);
const captured: Record<string, any> = {};

const parent = { categoryId: 1, name: 'إلكترونيات', code: 'CAT-1', parentId: null, isActive: true, itemCount: 3 };
const child = { categoryId: 2, name: 'شاشات', code: 'CAT-2', parentId: 1, isActive: true, itemCount: 5 };

async function mockCategories(page: Page, list: any[] = [parent, child]) {
  await page.route('**/api/catalog/categories', (r) => {
    if (r.request().method() === 'POST') {
      captured.created = r.request().postDataJSON();
      const created = { categoryId: 3, name: captured.created.name, code: captured.created.code, parentId: captured.created.parentId, isActive: true, itemCount: 0 };
      list = [...list, created];
      return r.fulfill({ json: created });
    }
    return r.fulfill({ json: list });
  });
  await page.route('**/api/catalog/categories/2', (r) => {
    if (r.request().method() === 'PUT') {
      captured.updated = r.request().postDataJSON();
      return r.fulfill({ json: { categoryId: 2 } });
    }
    if (r.request().method() === 'DELETE') {
      captured.deleted = true;
      return r.fulfill({ json: {} });
    }
    return r.fulfill({ json: child });
  });
}

test.beforeEach(async ({ page }) => {
  delete captured.created; delete captured.updated; delete captured.deleted;
  await signIn(page);
  await mockCategories(page);
  await page.goto('/definitions');
  await page.getByRole('button', { name: 'تعريف فئات الأصناف' }).click();
});

test('tree starts collapsed: only main categories show; chevron expands its children', async ({ page }) => {
  await expect(page.getByTestId('cat-row-1')).toContainText('إلكترونيات');
  await expect(page.getByTestId('cat-row-2')).toHaveCount(0);
  await expect(page.getByTestId('cat-toggle-1')).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('cat-toggle-1').click();
  await expect(page.getByTestId('cat-row-2')).toContainText('↳ شاشات');
  await expect(page.getByTestId('cat-row-2')).toContainText('إلكترونيات');
  await expect(page.getByTestId('cat-row-2')).toContainText('5');
  await page.getByTestId('cat-toggle-1').click();
  await expect(page.getByTestId('cat-row-2')).toHaveCount(0);
});

test('expand all / collapse all switches every branch at once', async ({ page }) => {
  await expect(page.getByTestId('cat-toggle-all')).toHaveText('توسيع الكل');
  await page.getByTestId('cat-toggle-all').click();
  await expect(page.getByTestId('cat-row-2')).toBeVisible();
  await expect(page.getByTestId('cat-toggle-all')).toHaveText('طي الكل');
  await page.getByTestId('cat-toggle-all').click();
  await expect(page.getByTestId('cat-row-2')).toHaveCount(0);
});

test('no tinted highlight or unreadable badge on parent rows', async ({ page }) => {
  await expect(page.getByTestId('cat-row-1')).not.toHaveClass(/bg-brand-50/);
  await expect(page.getByTestId('cat-row-1')).toContainText('1 فرعي');
  await expect(page.locator('[data-testid^="cat-main-badge-"]')).toHaveCount(0);
});

test('creating a sub category sends parentId to the API and shows it in the list', async ({ page }) => {
  await page.getByTestId('cat-code').fill('CAT-3');
  await page.getByTestId('cat-name').fill('لابتوبات');
  await page.getByTestId('cat-parent').selectOption('1');
  await page.getByTestId('cat-save').click();
  await expect.poll(() => captured.created, { timeout: 10_000 }).toBeTruthy();
  expect(captured.created).toMatchObject({ name: 'لابتوبات', parentId: 1 });
  await expect(page.getByTestId('definitions-message')).toContainText('تم الحفظ');
  // the screen must stay usable after saving, not collapse to a message
  await expect(page.getByTestId('cat-name')).toBeVisible();
  await page.getByTestId('cat-toggle-1').click();
  await expect(page.getByTestId('cat-row-3')).toContainText('↳ لابتوبات');
});

test('creating a top level category sends parentId null', async ({ page }) => {
  await page.getByTestId('cat-name').fill('أثاث');
  await page.getByTestId('cat-save').click();
  await expect.poll(() => captured.created, { timeout: 10_000 }).toBeTruthy();
  expect(captured.created.parentId).toBeNull();
});

test('editing a child category pre-fills its parent and keeps it on update', async ({ page }) => {
  await page.getByTestId('cat-toggle-1').click();
  await expect(page.getByTestId('edit-2')).toBeVisible();
  await expect(page.getByTestId('delete-2')).toBeVisible();
  await page.getByTestId('edit-2').click();
  await expect(page.getByTestId('cat-name')).toHaveValue('شاشات');
  await expect(page.getByTestId('cat-parent')).toHaveValue('1');
  await page.getByTestId('cat-name').fill('شاشات LCD');
  await page.getByTestId('cat-edit-save').click();
  await expect.poll(() => captured.updated, { timeout: 10_000 }).toBeTruthy();
  expect(captured.updated).toMatchObject({ name: 'شاشات LCD', parentId: 1 });
});

test('delete action removes the category through the API after confirmation', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await page.getByTestId('cat-toggle-1').click();
  await page.getByTestId('delete-2').click();
  await expect.poll(() => captured.deleted, { timeout: 10_000 }).toBe(true);
  await expect(page.getByTestId('definitions-message')).toContainText('تم حذف');
});

test('API failure is visible and the category list remains on screen', async ({ page }) => {
  await page.unroute('**/api/catalog/categories');
  await page.route('**/api/catalog/categories', (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'الكود مكرر', statusCode: 400 }) })
      : r.fulfill({ json: [parent, child] }));
  await page.getByTestId('cat-name').fill('مكرر');
  await page.getByTestId('cat-save').click();
  await expect(page.getByTestId('definitions-error')).toContainText('الكود مكرر');
  await expect(page.getByTestId('cat-row-1')).toBeVisible();
});
