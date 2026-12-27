/*
 * UI mirror of the API login / tenant-boundary checks (auth.slice.ts,
 * tenant-test.js). Everything goes through the real API — no route mocks.
 */
import { test, expect } from '@playwright/test';
import {
  API, MAIN_CODE, ADMIN, ADMIN_PASSWORD, PLATFORM_USER, PLATFORM_PASSWORD,
  api, loginApi, loginViaUI, injectSession,
} from './helpers';

test.setTimeout(90_000);

test('mirror A1 — the login form sends the code and lands inside the real company', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  await loginViaUI(page);
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible();

  const stored = await page.evaluate(() => localStorage.getItem('wasel.session'));
  expect(stored).toBeTruthy();
  const parsed = JSON.parse(stored!);
  expect(parsed.accessToken).toBeTruthy();
  expect(parsed.tenant.code).toBe(session.tenant.code);
  await expect(page.getByText(parsed.tenant.name).first()).toBeVisible();
});

test('mirror A2 — a wrong password shows the API error and creates no session', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('كود الشركة').fill(MAIN_CODE);
  await page.getByLabel('اسم المستخدم').fill(ADMIN);
  await page.getByLabel('كلمة المرور').fill('wrong-password');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  await expect(page.getByText(/غير صحيحة/).first()).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => localStorage.getItem('wasel.session'))).toBeFalsy();
});

test('mirror A3 — a wrong company code is refused by the real API', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('كود الشركة').fill('ZZZZZZ');
  await page.getByLabel('اسم المستخدم').fill(ADMIN);
  await page.getByLabel('كلمة المرور').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  await expect(page.getByText(/غير صحيحة|كود الشركة/).first()).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => localStorage.getItem('wasel.session'))).toBeFalsy();
});

test('mirror A4 — the platform admin signs in with an empty company code', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('كود الشركة').fill('');
  await page.getByLabel('اسم المستخدم').fill(PLATFORM_USER);
  await page.getByLabel('كلمة المرور').fill(PLATFORM_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
  await expect(page).toHaveURL(/\/platform/, { timeout: 20_000 });
  await expect(page.getByText('لوحة تحكم المنصة')).toBeVisible();
});

test('mirror A5 — a company session cannot open the platform console', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  await injectSession(page, session);
  await page.goto('/platform');
  await expect(page.getByText('هذه الصفحة متاحة لمدير المنصة فقط')).toBeVisible({ timeout: 20_000 });
});

test('mirror A6 — a platform session cannot open a company page', async ({ page }) => {
  const session = await loginApi(PLATFORM_USER, PLATFORM_PASSWORD, '');
  await injectSession(page, session);
  await page.goto('/');
  await expect(page).toHaveURL(/\/platform/, { timeout: 20_000 });
});

test('mirror A7 — the API stays healthy when the UI loads (no silent failures)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await loginViaUI(page);
  await page.reload();
  const picker = page.getByText('اختر الفرع الذي تريد العمل عليه');
  await expect(picker.or(page.getByRole('heading', { name: 'لوحة المعلومات' }))).toBeVisible({ timeout: 20_000 });
  if (await picker.isVisible()) {
    await page.getByRole('button').filter({ hasText: /MAIN|الفرع الرئيسي/ }).first().click();
  }
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
  const dash = await api<any>('GET', '/reports/dashboard', undefined,
    JSON.parse(await page.evaluate(() => localStorage.getItem('wasel.session')!)).accessToken);
  expect(dash).toHaveProperty('todaySales');
});

test('mirror A8 — the session survives a reload and keeps the tenant scope', async ({ page }) => {
  const session = await loginApi(ADMIN, ADMIN_PASSWORD, MAIN_CODE);
  await injectSession(page, session);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible();
  await page.reload();
  await expect(page.getByText(session.tenant.name).first()).toBeVisible();
});
