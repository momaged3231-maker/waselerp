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

/** A fresh real token keeps the SPA from clearing the session on an unmocked 401. */
export async function realTokens() {
  const base = process.env.E2E_API_BASE ?? 'http://127.0.0.1:4000/api';
  let response = await fetch(`${base}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userName: 'admin', password: 'admin123', companyCode: 'MAIN' }),
  });
  // Under --workers=4 with --repeat-each, several workers log in at once;
  // retry once rather than failing the whole spec on a transient 401/5xx.
  if (!response.ok) {
    await new Promise((r) => setTimeout(r, 150));
    response = await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: 'admin', password: 'admin123', companyCode: 'MAIN' }),
    });
  }
  if (!response.ok) throw new Error(`test login failed: ${response.status}`);
  const data = await response.json();
  return {
    accessToken: data.accessToken, refreshToken: data.refreshToken,
    expiresAt: data.expiresAt,
  };
}

/** Injects a session — with a REAL token — before the app loads. */
export async function injectSession(page: Page, patch: Record<string, any> = {}) {
  const session = { ...SESSION, ...patch, ...await realTokens() };
  await page.addInitScript(
    (s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)),
    session,
  );
}

export async function signIn(page: Page) {
  await injectSession(page);
}

export async function failRoute(page: Page, pattern: string, message = 'فشل متعمّد') {
  await page.route(pattern, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message, statusCode: 500 }) }));
}
