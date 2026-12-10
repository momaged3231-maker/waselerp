import { Page } from '@playwright/test';

export const SESSION = {
  accessToken: 'e2e-token',
  refreshToken: 'e2e-refresh',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  user: { userId: 1, userName: 'admin', fullName: 'مدير النظام', defaultBranchId: 1, isCashier: true, isSalesRep: false, maxDiscountPct: 100 },
  permissions: [
    'sales.view', 'sales.manage', 'purchases.view', 'purchases.manage',
    'stock.view', 'stock.manage', 'accounting.view', 'accounting.manage',
    'cash.view', 'items.view', 'users.manage', 'settings.manage', 'hr.manage', 'items.manage', 'purchases.receive',
    'dashboard.view', 'crm.view', 'hr.view', 'pos.operate', 'parties.ledger',
    'maintenance.view', 'bank.view', 'assets.view', 'accounting.close',
    'reports.view', 'admin.manage_attachments', 'purchases.approve_payment', 'parties.view',
  ],
  branches: [{ branchId: 1, code: 'MAIN', name: 'الفرع الرئيسي' }],
  activeBranchId: 1,
};

export async function signIn(page: Page) {
  // Fresh expiry at sign-in time — a long-lived Playwright worker would
  // otherwise inject a session that apiFetch considers already expired.
  const session = { ...SESSION, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  await page.addInitScript((s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)), session);
  // Any endpoint the spec does not mock explicitly must not answer 401 —
  // apiFetch would clear the injected session and redirect to /login.
  // Routes registered later by each spec take precedence over this fallback.
  await page.route('**/api/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(route.request().method() === 'GET' ? [] : {}),
  }));
}

export async function failRoute(page: Page, pattern: string, message = 'فشل متعمّد') {
  await page.route(pattern, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message, statusCode: 500 }) }));
}
