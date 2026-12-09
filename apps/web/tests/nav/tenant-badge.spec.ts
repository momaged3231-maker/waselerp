import { test, expect, type Page } from '@playwright/test';
import { SESSION } from '../helpers';

test.setTimeout(60_000);

/** Signs in with a session that belongs to a company. */
async function signInAsCompany(page: Page, tenant: any) {
  await page.addInitScript(
    (s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)),
    { ...SESSION, tenant },
  );
}

test('the top bar shows which company the session belongs to', async ({ page }) => {
  await signInAsCompany(page, { id: 2, code: 'ACME', name: 'شركة أكمي للتجارة', status: 'trial' });
  await page.goto('/');

  const badge = page.getByTestId('tenant-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toContainText('شركة أكمي للتجارة');
  await expect(badge).toHaveAttribute('title', /كود الدخول: ACME/);
});

test('no company badge for a platform administrator', async ({ page }) => {
  await page.addInitScript(
    (s) => window.localStorage.setItem('wasel.session', JSON.stringify(s)),
    { ...SESSION, tenant: null, user: { ...SESSION.user, isPlatformAdmin: true } },
  );
  await page.goto('/');

  await expect(page.getByTestId('tenant-badge')).toHaveCount(0);
});
