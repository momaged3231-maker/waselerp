/*
 * UI mirror of tools/register-test.js — real self-registration through the
 * browser, then the company is removed through the platform console.
 * Destructive (creates a schema): E2E_MUTATING=1 only.
 */
import { test, expect } from '@playwright/test';
import {
  MUTATING, ADMIN_PASSWORD, PLATFORM_USER, PLATFORM_PASSWORD,
  api, loginApi, injectSession, suffix,
} from './helpers';

test.setTimeout(180_000);

test('mirror R1 — landing → registration → company code → instant sign-in → platform → cleanup', async ({ page }) => {
  test.skip(!MUTATING, 'destructive — set E2E_MUTATING=1 on a test database');
  const tag = suffix();
  const companyName = `شركة مرآة التسجيل ${tag}`;
  const codeLabel = `reg${tag}`;

  await page.goto('/landing');
  await expect(page.getByTestId('landing-register')).toBeVisible();
  await page.getByTestId('landing-register').click();
  await expect(page).toHaveURL(/\/register/);

  await page.getByTestId('company-name').fill(companyName);
  await page.getByTestId('owner-name').fill('مالك المرآة');
  await page.getByTestId('user-name').fill(codeLabel);
  await page.getByTestId('password').fill(ADMIN_PASSWORD);
  await page.getByTestId('phone').fill('01000000000');
  await page.getByTestId('submit-register').click();

  await expect(page.getByTestId('company-code')).toBeVisible({ timeout: 40_000 });
  const code = (await page.getByTestId('company-code').innerText()).trim();
  expect(code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
  const stored = await page.evaluate(() => localStorage.getItem('wasel.session'));
  expect(JSON.parse(stored!).tenant.code).toBe(code);

  await page.getByTestId('enter-erp').click();
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(companyName).first()).toBeVisible();

  // The platform console sees the new company.
  const platform = await loginApi(PLATFORM_USER, PLATFORM_PASSWORD, '');
  const read = async () => api<any>('GET', '/platform/tenants', undefined, platform.accessToken);
  await expect.poll(async () => (await read()).companies.some((c: any) => c.code === code),
    { timeout: 20_000 }).toBe(true);
  const row = (await read()).companies.find((c: any) => c.code === code);
  expect(row.userCount).toBe(1);

  // Clean up through the UI, exactly as the owner would.
  await injectSession(page, platform);
  await page.goto('/platform');
  await page.getByTestId(`delete-company-${code}`).click();
  await page.getByLabel(/اكتب كود الشركة/).fill(code);
  await page.getByTestId('confirm-delete').click();
  await expect(page.getByTestId('platform-message')).toContainText('تم حذف');
  await expect.poll(async () => (await read()).companies.some((c: any) => c.code === code),
    { timeout: 20_000 }).toBe(false);
});

test('mirror R2 — a short password is refused on screen and creates no company', async ({ page }) => {
  const platform = await loginApi(PLATFORM_USER, PLATFORM_PASSWORD, '');
  const before = (await api<any>('GET', '/platform/tenants', undefined, platform.accessToken)).companies.length;
  await page.goto('/register');
  await page.getByTestId('company-name').fill(`شركة فاشلة ${suffix()}`);
  await page.getByTestId('owner-name').fill('مالك');
  await page.getByTestId('user-name').fill(`fail${suffix()}`);
  const password = page.getByTestId('password');
  await password.fill('1');
  // The browser blocks the submit (minLength=8) — the visitor stays on the
  // form and no company is created. This is the UI's own first line of guard.
  await expect(password).toHaveAttribute('minlength', '8');
  await page.getByTestId('submit-register').click();
  await expect(page).toHaveURL(/\/register/);
  expect((await api<any>('GET', '/platform/tenants', undefined, platform.accessToken)).companies.length).toBe(before);
});
