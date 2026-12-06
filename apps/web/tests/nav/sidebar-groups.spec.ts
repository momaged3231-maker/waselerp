import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../helpers';

const GROUPS = ['nav-group-home', 'nav-group-sales-ops', 'nav-group-supply', 'nav-group-finance', 'nav-group-relations', 'nav-group-admin'];
const nav = (page: Page) => page.getByRole('navigation', { name: 'التنقل الرئيسي' });
const navLink = (page: Page, name: string) => nav(page).getByRole('link', { name, exact: true });

test.beforeEach(async ({ page }) => { await signIn(page); });

test('six group headers render as collapsible buttons', async ({ page }) => {
  await page.goto('/');
  for (const g of GROUPS) await expect(page.getByTestId(g)).toBeVisible();
});

test('default: only the active page group is expanded', async ({ page }) => {
  await page.goto('/');
  await expect(navLink(page, 'الرئيسية')).toBeVisible();
  await expect(navLink(page, 'نقطة البيع')).toHaveCount(0);
  await expect(page.getByTestId('nav-group-home')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('nav-group-sales-ops')).toHaveAttribute('aria-expanded', 'false');
});

test('clicking a header expands its submenu', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-group-sales-ops').click();
  await expect(page.getByTestId('nav-group-sales-ops')).toHaveAttribute('aria-expanded', 'true');
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
  await expect(navLink(page, 'الفواتير')).toBeVisible();
});

test('expanded state persists after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-group-sales-ops').click();
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('nav-group-sales-ops')).toHaveAttribute('aria-expanded', 'true');
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
});

test('all items are present across the 6 groups (nothing lost)', async ({ page }) => {
  await page.goto('/');
  for (const g of GROUPS) await page.getByTestId(g).click();
  for (const label of ['الرئيسية', 'التذكيرات', 'نقطة البيع', 'الفواتير', 'العروض والأوامر', 'التقسيط',
    'دفعات مقدمة من العملاء', 'تجاوزات حد الائتمان', 'فترات العمل', 'المطاعم', 'الصيانة',
    'أوامر الشراء', 'كشف حساب مورد', 'مطالبات الموردين', 'إشعارات دائنة', 'المخازن', 'سندات الجرد',
    'جرد موبايل', 'تنبيهات الصلاحية', 'فحص NRV', 'الخزينة', 'المحاسبة', 'المطابقة البنكية',
    'الأصول الثابتة', 'الرسوم البنكية الآلية', 'الفترات والإقفال', 'الموازنات', 'منشئ التقارير',
    'التقارير', 'إدارة العملاء CRM', 'شئون العاملين', 'البيانات الأساسية', 'الأدوات', 'الإعدادات',
    'النسخ الاحتياطي', 'سياسات المرفقات']) {
    await expect(navLink(page, label)).toBeVisible();
  }
});

test('permission filtering still applies inside groups', async ({ page }) => {
  await page.addInitScript((s) => {
    const session = { ...s, permissions: s.permissions.filter((p: string) => p !== 'users.manage') };
    window.localStorage.setItem('wasel.session', JSON.stringify(session));
  }, (await import('../helpers')).SESSION);
  await page.goto('/');
  await page.getByTestId('nav-group-admin').click();
  await expect(navLink(page, 'البيانات الأساسية')).toBeVisible();
  await expect(navLink(page, 'الإعدادات')).toHaveCount(0);
});
