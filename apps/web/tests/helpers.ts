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
  await page.addInitScript((s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)), SESSION);
}

export async function failRoute(page: Page, pattern: string, message = 'فشل متعمّد') {
  await page.route(pattern, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message, statusCode: 500 }) }));
}
