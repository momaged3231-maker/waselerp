import { test, expect, type Page } from '@playwright/test';
import { injectSession } from '../helpers';

test.setTimeout(60_000);

/** A session that belongs to the platform (super administrator). */
const PLATFORM_SESSION = {
  accessToken: 'e2e-platform-token',
  refreshToken: 'e2e-platform-refresh',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  user: {
    userId: 1, userName: 'superadmin', fullName: 'مدير المنصة', defaultBranchId: null,
    isCashier: false, isSalesRep: false, maxDiscountPct: 0, isPlatformAdmin: true,
  },
  permissions: [],
  branches: [],
  activeBranchId: null,
  tenant: null,
};

const COMPANIES = [
  {
    id: 1, code: 'MAIN', schemaName: 'public', name: 'شركتي للتجارة', status: 'paid',
    trialEndsAt: null, isActive: true, notes: null, createdAt: '2026-01-01T00:00:00.000Z', userCount: 3,
  },
  {
    id: 2, code: 'ACME', schemaName: 'tenant_acme', name: 'شركة أكمي', status: 'trial',
    trialEndsAt: '2026-12-31', isActive: true, notes: null, createdAt: '2026-02-01T00:00:00.000Z', userCount: 1,
  },
  {
    id: 3, code: 'OLD', schemaName: 'tenant_old', name: 'شركة موقوفة', status: 'trial',
    trialEndsAt: null, isActive: false, notes: null, createdAt: '2026-03-01T00:00:00.000Z', userCount: 0,
  },
];

const SUMMARY = { total: 3, active: 2, suspended: 1, trial: 2, paid: 1 };

const AUDIT = [
  {
    auditId: 3, action: 'tenant.suspend', entity: 'tenant', entityId: '3',
    details: 'OLD — شركة موقوفة', ip: '10.0.0.1', createdAt: '2026-12-09T02:00:00.000Z',
    userName: 'superadmin', userFullName: 'مدير المنصة',
  },
];

async function signInAsPlatform(page: Page) {
  await injectSession(page, PLATFORM_SESSION);
}

/** Mocks the platform API and records every request that reaches it. */
async function mockPlatform(page: Page, options: { auditStatus?: number } = {}) {
  const calls: { method: string; url: string; body: any }[] = [];
  await page.route('**/api/platform/tenants**', async (route) => {
    const request = route.request();
    calls.push({ method: request.method(), url: request.url(), body: request.postDataJSON?.() });
    if (request.method() === 'GET') {
      return route.fulfill({ json: { companies: COMPANIES, summary: SUMMARY } });
    }
    if (request.method() === 'PATCH' && request.url().includes('/billing')) {
      return route.fulfill({ json: { id: 2, status: 'trial', trialEndsAt: '2026-12-31', isActive: true } });
    }
    if (request.method() === 'PATCH' && request.url().includes('/activation')) {
      return route.fulfill({ json: { id: 2, isActive: false } });
    }
    if (request.method() === 'DELETE') {
      return route.fulfill({ json: { deleted: true, tenantId: 2, code: 'ACME' } });
    }
    return route.fulfill({ status: 400, json: { message: 'طلب غير معروف' } });
  });
  await page.route('**/api/platform/audit**', async (route) => {
    calls.push({ method: route.request().method(), url: route.request().url(), body: null });
    if (options.auditStatus && options.auditStatus >= 400) {
      return route.fulfill({ status: options.auditStatus, json: { message: 'تعذر تحميل سجل العمليات' } });
    }
    return route.fulfill({ json: AUDIT });
  });
  await page.route('**/api/platform/account/password**', async (route) => {
    calls.push({ method: route.request().method(), url: route.request().url(), body: route.request().postDataJSON?.() });
    return route.fulfill({ json: { changed: true } });
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await signInAsPlatform(page);
});

test('positive: the console lists every company with its billing state and users', async ({ page }) => {
  await mockPlatform(page);
  await page.goto('/platform');

  await expect(page.getByTestId('company-row-MAIN')).toContainText('شركتي للتجارة');
  await expect(page.getByTestId('company-row-ACME')).toContainText('شركة أكمي');
  await expect(page.getByTestId('company-row-OLD')).toContainText('شركة موقوفة');
  // The summary counts come from the API, not from a hard-coded number.
  await expect(page.getByTestId('summary-إجمالي الشركات')).toHaveText('3');
  await expect(page.getByTestId('summary-موقوفة')).toHaveText('1');
  // The default company cannot be deleted.
  await expect(page.getByTestId('delete-company-MAIN')).toBeDisabled();
});

test('positive: saving the billing state sends the status and the trial end date', async ({ page }) => {
  const calls = await mockPlatform(page);
  await page.goto('/platform');

  await page.getByLabel('حالة الفوترة — شركة أكمي').selectOption('trial');
  await page.getByLabel('نهاية التجربة — شركة أكمي').fill('2027-01-15');
  await page.getByTestId('save-billing-ACME').click();

  await expect.poll(() => calls.find((c) => c.method === 'PATCH' && c.url.includes('/billing'))).toBeTruthy();
  const call = calls.find((c) => c.method === 'PATCH' && c.url.includes('/billing'))!;
  expect(call.url).toContain('/api/platform/tenants/2/billing');
  expect(call.body).toMatchObject({ status: 'trial', trialEndsAt: '2027-01-15' });
  await expect(page.getByTestId('platform-message')).toContainText('تم تحديث حالة');
});

test('positive: suspending a company sends the opposite activation flag', async ({ page }) => {
  const calls = await mockPlatform(page);
  await page.goto('/platform');

  await page.getByTestId('toggle-activation-ACME').click();

  await expect.poll(() => calls.find((c) => c.method === 'PATCH' && c.url.includes('/activation'))).toBeTruthy();
  const call = calls.find((c) => c.method === 'PATCH' && c.url.includes('/activation'))!;
  expect(call.url).toContain('/api/platform/tenants/2/activation');
  expect(call.body).toMatchObject({ isActive: false });
});

test('positive: deleting a company asks for its code and sends it as the confirmation', async ({ page }) => {
  const calls = await mockPlatform(page);
  await page.goto('/platform');

  await page.getByTestId('delete-company-ACME').click();
  await expect(page.getByLabel(/اكتب كود الشركة/)).toBeVisible();
  await page.getByLabel(/اكتب كود الشركة/).fill('ACME');
  await page.getByTestId('confirm-delete').click();

  await expect.poll(() => calls.find((c) => c.method === 'DELETE')).toBeTruthy();
  const call = calls.find((c) => c.method === 'DELETE')!;
  expect(call.url).toContain('/api/platform/tenants/2');
  expect(call.body).toMatchObject({ confirm: 'ACME' });
  await expect(page.getByTestId('platform-message')).toContainText('تم حذف');
});

test('negative: a wrong confirmation code is refused before the API is called', async ({ page }) => {
  const calls = await mockPlatform(page);
  await page.goto('/platform');

  await page.getByTestId('delete-company-ACME').click();
  await page.getByLabel(/اكتب كود الشركة/).fill('WRONG');
  await page.getByTestId('confirm-delete').click();

  // The message is visible and nothing destructive was sent.
  await expect(page.getByTestId('delete-error')).toContainText('كود الشركة غير مطابق');
  expect(calls.filter((c) => c.method === 'DELETE').length).toBe(0);
});

test('negative: the API error is visible on the screen', async ({ page }) => {
  // Last-registered route wins in Playwright: the fallback goes first so the
  // specific 500 below is the one the assertion sees. Other platform endpoints
  // would answer 403 with the company token used by the test helper.
  await page.route('**/api/platform/**', (route) =>
    route.fulfill({ status: 200, json: {} }));
  await page.route('**/api/platform/tenants**', (route) =>
    route.fulfill({ status: 500, json: { message: 'تعذر تحميل قائمة الشركات' } }));
  await page.goto('/platform');
  await expect(page.getByTestId('platform-error')).toContainText('تعذر تحميل قائمة الشركات');
});

test('the audit tab shows the platform operation trail', async ({ page }) => {
  await mockPlatform(page);
  await page.goto('/platform');

  await page.getByTestId('tab-audit').click();
  await expect(page.getByTestId('audit-row')).toContainText('tenant.suspend');
  await expect(page.getByTestId('audit-row')).toContainText('شركة موقوفة');
});

test('the platform administrator never reaches a company page', async ({ page }) => {
  await mockPlatform(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/platform/);
});

test('a company user is told why they cannot use the console', async ({ page }) => {
  await page.addInitScript(
    (s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)),
    { ...PLATFORM_SESSION, user: { ...PLATFORM_SESSION.user, isPlatformAdmin: false } },
  );
  await mockPlatform(page);
  await page.goto('/platform');
  await expect(page.getByTestId('platform-denied')).toContainText('هذه الصفحة متاحة لمدير المنصة فقط');
  await expect(page.getByRole('button', { name: 'العودة إلى نظام الشركة' })).toBeVisible();
});
