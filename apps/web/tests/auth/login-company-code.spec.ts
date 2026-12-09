import { test, expect, type Page } from '@playwright/test';

test.setTimeout(60_000);

/** Captures the login payload the page sends to the API. */
const captured: Record<string, any> = {};

const BRANCHES = [
  { branchId: 1, code: 'MAIN', name: 'الفرع الرئيسي' },
  { branchId: 2, code: 'GIZA', name: 'فرع الجيزة' },
];

async function mockLogin(page: Page, handler: (body: any) => { status: number; body: any }) {
  await page.route('**/api/auth/login', async (route) => {
    const body = route.request().postDataJSON();
    captured.body = body;
    const result = handler(body);
    await route.fulfill({ status: result.status, json: result.body });
  });
}

function okSession(tenant: any) {
  return {
    accessToken: 'e2e-token',
    refreshToken: 'e2e-refresh',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    user: {
      userId: 1, userName: 'admin', fullName: 'مدير النظام', defaultBranchId: 1,
      isCashier: true, isSalesRep: false, maxDiscountPct: 100, isPlatformAdmin: false,
    },
    permissions: ['dashboard.view'],
    branches: BRANCHES,
    activeBranchId: 1,
    tenant,
  };
}

test.beforeEach(async ({ page }) => {
  delete captured.body;
  await page.goto('/login');
});

test('the login form asks for the company code and sends it with the credentials', async ({ page }) => {
  await mockLogin(page, (body) => ({
    status: 201,
    body: okSession({ id: 2, code: body.companyCode, name: 'شركة الاختبار', status: 'trial' }),
  }));

  await expect(page.getByLabel('كود الشركة')).toBeVisible();
  await page.getByLabel('كود الشركة').fill('acme');
  await page.getByLabel('اسم المستخدم').fill('admin');
  await page.getByLabel('كلمة المرور').fill('secret');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

  await expect.poll(() => captured.body).toBeTruthy();
  expect(captured.body.companyCode).toBe('acme');
  expect(captured.body.userName).toBe('admin');
  expect(captured.body.password).toBe('secret');
});

test('an empty company code is sent as an empty string (single-company installs)', async ({ page }) => {
  await mockLogin(page, () => ({ status: 201, body: okSession(null) }));

  await page.getByLabel('اسم المستخدم').fill('admin');
  await page.getByLabel('كلمة المرور').fill('secret');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

  await expect.poll(() => captured.body).toBeTruthy();
  expect(captured.body.companyCode).toBe('');
});

test('the company-code error from the API is shown to the user', async ({ page }) => {
  await mockLogin(page, () => ({
    status: 401,
    body: { message: 'اسم المستخدم مستخدم في أكثر من شركة — أدخل كود الشركة', statusCode: 401 },
  }));

  await page.getByLabel('اسم المستخدم').fill('admin');
  await page.getByLabel('كلمة المرور').fill('secret');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

  await expect(page.getByText('اسم المستخدم مستخدم في أكثر من شركة — أدخل كود الشركة')).toBeVisible();
});

test('a company with several branches asks which branch to work on', async ({ page }) => {
  await mockLogin(page, () => ({ status: 201, body: okSession({ id: 2, code: 'ACME', name: 'شركة الاختبار', status: 'trial' }) }));

  await page.getByLabel('كود الشركة').fill('ACME');
  await page.getByLabel('اسم المستخدم').fill('admin');
  await page.getByLabel('كلمة المرور').fill('secret');
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

  await expect(page.getByText('اختر الفرع الذي تريد العمل عليه')).toBeVisible();
  await expect(page.getByRole('button', { name: /الفرع الرئيسي/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /فرع الجيزة/ })).toBeVisible();
});
