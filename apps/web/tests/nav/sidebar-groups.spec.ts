import { test, expect, type Page } from '@playwright/test';
import { signIn, injectSession, SESSION } from '../helpers';

const GROUPS = [
  'nav-group-home', 'nav-group-sales', 'nav-group-supply', 'nav-group-treasury',
  'nav-group-accounting', 'nav-group-reports', 'nav-group-people', 'nav-group-settings',
];
const nav = (page: Page) => page.getByRole('navigation', { name: 'التنقل الرئيسي' });
const navLink = (page: Page, name: string) => nav(page).getByRole('link', { name, exact: true });

/**
 * Opens one group. The first click of a fresh page can land before React has
 * hydrated the header, so the click is retried until the header reports open
 * rather than relying on the runner's retry.
 */
async function openGroup(page: Page, id: string) {
  const header = page.getByTestId(id);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await header.getAttribute('aria-expanded')) === 'true') return;
    await header.click();
    await page.waitForTimeout(150);
  }
  await expect(header).toHaveAttribute('aria-expanded', 'true');
}

/** Opens every group, whatever state it starts in. */
async function openAllGroups(page: Page) {
  for (const id of GROUPS) await openGroup(page, id);
}

test.beforeEach(async ({ page }) => { await signIn(page); });

test('eight group headers render as collapsible buttons', async ({ page }) => {
  await page.goto('/');
  for (const group of GROUPS) await expect(page.getByTestId(group)).toBeVisible();
});

test('default: only the group holding the current page is expanded', async ({ page }) => {
  await page.goto('/');
  await expect(navLink(page, 'لوحة المعلومات')).toBeVisible();
  await expect(navLink(page, 'نقطة البيع')).toHaveCount(0);
  await expect(page.getByTestId('nav-group-home')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('nav-group-sales')).toHaveAttribute('aria-expanded', 'false');
});

test('clicking a header expands its submenu', async ({ page }) => {
  await page.goto('/');
  await openGroup(page, 'nav-group-sales');
  await expect(page.getByTestId('nav-group-sales')).toHaveAttribute('aria-expanded', 'true');
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
  await expect(navLink(page, 'الفواتير')).toBeVisible();
});

test('expanded state persists after reload', async ({ page }) => {
  await page.goto('/');
  await openGroup(page, 'nav-group-sales');
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('nav-group-sales')).toHaveAttribute('aria-expanded', 'true');
  await expect(navLink(page, 'نقطة البيع')).toBeVisible();
});

test('every screen the old six-group menu carried is still reachable', async ({ page }) => {
  await page.goto('/');
  await openAllGroups(page);
  for (const label of [
    // الرئيسية
    'لوحة المعلومات', 'فواتير متأخرة', 'أصناف تحت الحد', 'جرد مفتوح', 'فترة محاسبية مفتوحة', 'التذكيرات',
    // البيع
    'نقطة البيع', 'الفواتير', 'عروض الأسعار', 'أوامر البيع', 'المرتجعات', 'المطاعم', 'العملاء',
    'حدود الائتمان', 'الدفعات المقدمة', 'التقسيط', 'الصيانة',
    // الشراء والمخزون
    'أوامر الشراء', 'فواتير الشراء', 'الموردين', 'كشف المورد', 'المطالبات', 'إشعارات دائنة (موردين)',
    'المخازن', 'التحويل بين الفروع', 'الجرد', 'الجرد الموبايل', 'الصلاحية', 'NRV',
    // الخزينة والبنوك
    'الخزائن', 'حركات الخزينة', 'الأوراق والشيكات', 'تسوية البنك', 'المصاريف البنكية',
    // المحاسبة
    'دليل الحسابات', 'القيود', 'السندات', 'الأصول', 'الفترات والإقفال', 'التقارير المالية',
    'مطابقة الأستاذ مع الدفاتر', 'الموازنات',
    // التقارير
    'التقارير الجاهزة', 'منشئ التقارير', 'مرتجع المبيعات', 'إشعارات دائنة للمبيعات',
    'بضاعة مستلمة غير مفوترة',
    // الموظفين والعلاقات
    'الموظفين', 'الورديات', 'CRM',
    // الإعدادات
    'الشركة والفروع', 'المستخدمون والأدوار', 'التعريفات', 'الأدوات', 'النسخ الاحتياطي',
    'سياسات المرفقات', 'وكيل الطباعة',
  ]) {
    await expect(navLink(page, label), label).toBeVisible();
  }
});

test('a filtered entry highlights instead of its plain sibling', async ({ page }) => {
  await page.goto('/reports?tab=aging');
  await openAllGroups(page);
  // /reports?tab=aging belongs to the home queue, not to the plain /reports entry.
  await expect(navLink(page, 'فواتير متأخرة')).toHaveAttribute('aria-current', 'page');
  await expect(navLink(page, 'التقارير الجاهزة')).not.toHaveAttribute('aria-current', 'page');
  await expect(navLink(page, 'مرتجع المبيعات')).not.toHaveAttribute('aria-current', 'page');
});

test('deep links open the tab they name', async ({ page }) => {
  await page.goto('/invoices?type=3');
  await expect(page.getByTestId('invoice-type')).toHaveValue('3');

  await page.goto('/accounting/reports?tab=recon');
  await expect(page.getByRole('button', { name: 'مطابقة الأستاذ مع الدفاتر' })).toHaveClass(/btn-primary/);

  await page.goto('/reports?tab=grni');
  await expect(page.getByRole('button', { name: 'بضاعة مستلمة غير مفوترة (GRNI)' })).toHaveClass(/btn-primary/);

  await page.goto('/definitions?tab=parties');
  await expect(page.getByRole('button', { name: 'تعريف العملاء' })).toHaveClass(/btn-primary/);
});

test('permission filtering still applies inside groups', async ({ page }) => {
  await injectSession(page, {
    permissions: SESSION.permissions.filter((p: string) => p !== 'users.manage'),
  });
  await page.goto('/');
  await openAllGroups(page);
  await expect(navLink(page, 'التعريفات')).toBeVisible();
  await expect(navLink(page, 'المستخدمون والأدوار')).toHaveCount(0);
  await expect(navLink(page, 'وكيل الطباعة')).toHaveCount(0);
});
