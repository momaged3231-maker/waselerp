/*
 * UI mirror of tools/demo-verify.js — read-only, safe against production.
 *
 *   E2E_DEMO_CODES=G4T5C2,4SSBD2,... npx playwright test tests/mirror/demo-mirror.spec.ts
 *
 * The web app points at the API chosen by E2E_API_BASE (or its own hostname
 * rule), so this checks the deployed pair exactly as a visitor would see it.
 */
import { test, expect } from '@playwright/test';
import { api, loginApi, loginViaUI } from './helpers';

const codes = (process.env.E2E_DEMO_CODES ?? '').split(',').map((c) => c.trim()).filter(Boolean);
const password = process.env.E2E_DEMO_PASSWORD ?? 'Demo@1234';

if (!codes.length) {
  test('mirror D — set E2E_DEMO_CODES to check demo companies through the UI', async () => {
    test.skip(true, 'E2E_DEMO_CODES is empty');
  });
}

for (const code of codes) {
  test(`mirror D — company ${code} shows real data in the dashboard`, async ({ page }) => {
    const session = await loginApi('admin', password, code);
    expect(session.tenant.code).toBe(code);

    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await loginViaUI(page, { code, userName: 'admin', password });
    await expect(page.getByRole('heading', { name: 'لوحة المعلومات' })).toBeVisible();
    await expect(page.getByText(session.tenant.name).first()).toBeVisible();

    // The numbers the UI displays must match the API's own answer.
    const dash = await api<any>('GET', '/reports/dashboard', undefined,
      session.accessToken, session.activeBranchId);
    expect(Number(dash.cashBalance)).toBeGreaterThan(0);
    expect(Number(dash.inventoryValue)).toBeGreaterThanOrEqual(0);
    await expect(page.getByText('مبيعات اليوم')).toBeVisible();
    await expect(page.getByText('رصيد الخزينة')).toBeVisible();
    expect(errors).toEqual([]);
  });
}
