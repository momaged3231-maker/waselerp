import { test, expect, type Page } from '@playwright/test';

test.setTimeout(60_000);

/** The answer the API gives after a successful registration. */
const REGISTRATION_RESULT = {
  accessToken: 'e2e-register-token',
  refreshToken: 'e2e-register-refresh',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  user: {
    userId: 7, userName: 'owner_e2e', fullName: 'مالك الشركة',
    defaultBranchId: 1, isCashier: true, isSalesRep: false, maxDiscountPct: 100,
  },
  permissions: ['dashboard.view', 'items.manage', 'accounting.manage'],
  branches: [{ branchId: 1, code: 'MAIN', name: 'الفرع الرئيسي' }],
  activeBranchId: 1,
  tenant: { id: 42, code: 'W8KQ2M', name: 'شركة الاختبار', status: 'trial' },
  companyCode: 'W8KQ2M',
  companyName: 'شركة الاختبار',
  trialEndsAt: '2026-12-23',
};

/** Records every registration request and answers with `status`/`body`. */
async function mockRegister(page: Page, options: { status?: number; body?: any } = {}) {
  const calls: { method: string; url: string; body: any }[] = [];
  await page.route('**/api/auth/register', async (route) => {
    const request = route.request();
    calls.push({ method: request.method(), url: request.url(), body: request.postDataJSON?.() });
    if (options.status && options.status >= 400) {
      return route.fulfill({ status: options.status, json: options.body ?? { message: 'خطأ' } });
    }
    return route.fulfill({ status: 201, json: options.body ?? REGISTRATION_RESULT });
  });
  return calls;
}

async function fillRegistrationForm(page: Page) {
  await page.getByTestId('company-name').fill('شركة الاختبار');
  await page.getByTestId('owner-name').fill('مالك الشركة');
  await page.getByTestId('user-name').fill('owner_e2e');
  await page.getByTestId('password').fill('Password#2026');
  await page.getByTestId('phone').fill('01000000000');
  await page.getByTestId('email').fill('owner@example.com');
}

// --------------------------------------------------------------------- //
// The landing page
// --------------------------------------------------------------------- //

test('positive: the landing page invites a visitor to start a company', async ({ page }) => {
  await page.goto('/landing');

  await expect(page.getByRole('heading', { level: 1 })).toContainText('نظام إدارة متكامل لشركتك');
  await expect(page.getByTestId('landing-feature')).toHaveCount(6);
  await expect(page.getByTestId('landing-register')).toBeVisible();
  await expect(page.getByTestId('landing-login')).toBeVisible();
});

test('positive: the landing page leads into the registration form', async ({ page }) => {
  await page.goto('/landing');
  await page.getByTestId('landing-register').click();
  await expect(page).toHaveURL(/\/register/);
  await expect(page.getByTestId('company-name')).toBeVisible();
});

test('positive: the login page offers a way to create a company', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByTestId('register-link')).toBeVisible();
  await page.getByTestId('register-link').click();
  await expect(page).toHaveURL(/\/register/);
});

// --------------------------------------------------------------------- //
// The registration form
// --------------------------------------------------------------------- //

test('positive: the form sends the company data and shows the company code', async ({ page }) => {
  const calls = await mockRegister(page);
  await page.goto('/register');

  await fillRegistrationForm(page);
  await page.getByTestId('submit-register').click();

  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0].method).toBe('POST');
  expect(calls[0].url).toContain('/api/auth/register');
  // The payload carries exactly what the visitor typed — nothing invented.
  expect(calls[0].body).toMatchObject({
    companyName: 'شركة الاختبار',
    ownerName: 'مالك الشركة',
    userName: 'owner_e2e',
    password: 'Password#2026',
    phone: '01000000000',
    email: 'owner@example.com',
  });

  // The company code is shown — it is the visitor's key to their own company.
  await expect(page.getByTestId('company-code')).toHaveText('W8KQ2M');
  await expect(page.getByTestId('enter-erp')).toBeVisible();
});

test('positive: the new administrator is signed in immediately', async ({ page }) => {
  await mockRegister(page);
  await page.goto('/register');
  await fillRegistrationForm(page);
  await page.getByTestId('submit-register').click();

  await expect(page.getByTestId('company-code')).toBeVisible();
  const stored = await page.evaluate(() => window.localStorage.getItem('wasel.session'));
  expect(stored).toBeTruthy();
  const session = JSON.parse(stored!);
  expect(session.accessToken).toBe('e2e-register-token');
  expect(session.tenant.code).toBe('W8KQ2M');
});

test('positive: the visitor continues into their own ERP', async ({ page }) => {
  await mockRegister(page);
  await page.goto('/register');
  await fillRegistrationForm(page);
  await page.getByTestId('submit-register').click();
  await expect(page.getByTestId('company-code')).toBeVisible();

  await page.getByTestId('enter-erp').click();
  await expect(page).toHaveURL(/\/$/);
});

test('negative: the API error is visible and nothing is shown as successful', async ({ page }) => {
  await mockRegister(page, { status: 400, body: { message: 'اسم المستخدم مستخدم بالفعل' } });
  await page.goto('/register');

  await fillRegistrationForm(page);
  await page.getByTestId('submit-register').click();

  await expect(page.getByTestId('register-error')).toContainText('اسم المستخدم مستخدم بالفعل');
  await expect(page.getByTestId('company-code')).toHaveCount(0);
  const stored = await page.evaluate(() => window.localStorage.getItem('wasel.session'));
  expect(stored).toBeFalsy();
});

test('negative: the browser refuses a short password before calling the API', async ({ page }) => {
  const calls = await mockRegister(page);
  await page.goto('/register');

  await page.getByTestId('company-name').fill('شركة الاختبار');
  await page.getByTestId('owner-name').fill('مالك الشركة');
  await page.getByTestId('user-name').fill('owner_e2e');
  await page.getByTestId('password').fill('123');
  await page.getByTestId('submit-register').click();

  // The form is invalid — the API is never reached.
  await expect(page.getByTestId('password')).toHaveJSProperty('validity.tooShort', true);
  expect(calls.length).toBe(0);
});
