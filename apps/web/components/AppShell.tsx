'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ComponentType } from 'react';
import { useSession } from '@/lib/session';
import { apiFetch } from '@/lib/api';
import { useOfflineQueue } from '@/lib/offline';
import {
  IconHome, IconCart, IconUtensils, IconWrench, IconReceipt, IconFileText,
  IconWarehouse, IconUsers,
  IconCalendar, IconWallet, IconBookOpen, IconChartBar, IconBriefcase,
  IconDeviceMobile, IconBell, IconFolder, IconSettings, IconLogout,
  IconMenu, IconCloudUp, IconWifiOff, IconBuilding, IconChevronDown, IconClock,
  IconSun, IconMoon, IconLandmark, IconBox, IconClipboardCheck, IconArrowsSwitch,
  IconPrinter, IconTrendUp, IconInboxDown, IconReceiptTax,
} from '@/components/icons';
import { useTheme } from '@/lib/theme';

type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  permission?: string;
  /** Any-of permission list — visible if the user holds at least one. */
  permissions?: string[];
};

type NavGroup = { key: string; label: string; icon: ComponentType<{ className?: string }>; items: NavItem[] };

/**
 * The menu is grouped by the working cycle — sell, buy, bank, account, report —
 * rather than by module. Group 1 is a work queue: each entry opens the screen that
 * owns the outstanding item, not a duplicate of it.
 */
const NAV_GROUPS: NavGroup[] = [
  {
    key: 'home',
    label: 'الرئيسية',
    icon: IconHome,
    items: [
      { href: '/', label: 'لوحة المعلومات', icon: IconHome, permission: 'dashboard.view' },
      { href: '/reports?tab=aging', label: 'فواتير متأخرة', icon: IconReceipt, permission: 'reports.view' },
      { href: '/warehouses?tab=reorder', label: 'أصناف تحت الحد', icon: IconBox, permission: 'stock.view' },
      { href: '/inventory/stocktakes?status=1', label: 'جرد مفتوح', icon: IconClipboardCheck, permission: 'stock.manage' },
      { href: '/accounting/periods?status=open', label: 'فترة محاسبية مفتوحة', icon: IconCalendar, permission: 'accounting.close' },
      { href: '/reminders', label: 'التذكيرات', icon: IconBell, permission: 'dashboard.view' },
    ],
  },
  {
    key: 'sales',
    label: 'البيع',
    icon: IconCart,
    items: [
      { href: '/pos', label: 'نقطة البيع', icon: IconCart, permission: 'pos.operate' },
      { href: '/invoices', label: 'الفواتير', icon: IconReceipt, permission: 'sales.view' },
      { href: '/documents?tab=quotations', label: 'عروض الأسعار', icon: IconFileText, permission: 'sales.view' },
      { href: '/documents?tab=orders', label: 'أوامر البيع', icon: IconClipboardCheck, permission: 'sales.view' },
      { href: '/invoices?type=3', label: 'المرتجعات', icon: IconArrowsSwitch, permission: 'sales.view' },
      { href: '/restaurant', label: 'المطاعم', icon: IconUtensils, permission: 'pos.operate' },
      { href: '/definitions?tab=parties', label: 'العملاء', icon: IconUsers, permission: 'parties.view' },
      { href: '/sales/credit-overrides', label: 'حدود الائتمان', icon: IconTrendUp, permission: 'sales.view' },
      { href: '/sales/customer-advances', label: 'الدفعات المقدمة', icon: IconWallet, permission: 'sales.view' },
      { href: '/installments', label: 'التقسيط', icon: IconCalendar, permission: 'parties.ledger' },
      { href: '/maintenance', label: 'الصيانة', icon: IconWrench, permission: 'maintenance.view' },
    ],
  },
  {
    key: 'supply',
    label: 'الشراء والمخزون',
    icon: IconWarehouse,
    items: [
      { href: '/purchases/purchase-orders', label: 'أوامر الشراء', icon: IconClipboardCheck, permission: 'purchases.view' },
      { href: '/invoices?type=2', label: 'فواتير الشراء', icon: IconReceipt, permission: 'purchases.view' },
      { href: '/definitions?tab=vendors', label: 'الموردين', icon: IconUsers, permission: 'parties.view' },
      { href: '/purchases/supplier-statement', label: 'كشف المورد', icon: IconFileText, permission: 'purchases.view' },
      { href: '/purchases/claims', label: 'المطالبات', icon: IconInboxDown, permission: 'purchases.manage' },
      { href: '/purchases/credit-notes', label: 'إشعارات دائنة (موردين)', icon: IconReceiptTax, permission: 'purchases.approve_payment' },
      { href: '/warehouses', label: 'المخازن', icon: IconWarehouse, permission: 'stock.view' },
      { href: '/warehouses?tab=branch-transfers', label: 'التحويل بين الفروع', icon: IconArrowsSwitch, permission: 'stock.manage' },
      { href: '/inventory/stocktakes', label: 'الجرد', icon: IconClipboardCheck, permission: 'stock.manage' },
      { href: '/mobile-stocktake', label: 'الجرد الموبايل', icon: IconDeviceMobile, permission: 'stock.manage' },
      { href: '/inventory/expiry-alerts', label: 'الصلاحية', icon: IconCalendar, permission: 'stock.view' },
      { href: '/inventory/nrv-test', label: 'NRV', icon: IconChartBar, permission: 'stock.view' },
    ],
  },
  {
    key: 'treasury',
    label: 'الخزينة والبنوك',
    icon: IconLandmark,
    items: [
      { href: '/treasury', label: 'الخزائن', icon: IconWallet, permission: 'cash.view' },
      { href: '/treasury#movements', label: 'حركات الخزينة', icon: IconTrendUp, permission: 'cash.view' },
      { href: '/accounting/securities', label: 'الأوراق والشيكات', icon: IconReceiptTax, permission: 'accounting.view' },
      { href: '/accounting/bank-recon', label: 'تسوية البنك', icon: IconLandmark, permission: 'bank.view' },
      { href: '/accounting/bank-expenses', label: 'المصاريف البنكية', icon: IconReceipt, permission: 'accounting.view' },
    ],
  },
  {
    key: 'accounting',
    label: 'المحاسبة',
    icon: IconBookOpen,
    items: [
      { href: '/accounting', label: 'دليل الحسابات', icon: IconFolder, permission: 'accounting.view' },
      { href: '/accounting/journals', label: 'القيود', icon: IconFileText, permission: 'accounting.view' },
      { href: '/accounting/vouchers', label: 'السندات', icon: IconReceipt, permission: 'accounting.view' },
      { href: '/accounting/assets', label: 'الأصول', icon: IconBuilding, permission: 'assets.view' },
      { href: '/accounting/periods', label: 'الفترات والإقفال', icon: IconCalendar, permission: 'accounting.close' },
      { href: '/accounting/reports', label: 'التقارير المالية', icon: IconChartBar, permission: 'accounting.view' },
      { href: '/accounting/reports?tab=recon', label: 'مطابقة الأستاذ مع الدفاتر', icon: IconClipboardCheck, permission: 'accounting.view' },
      { href: '/accounting/budgets', label: 'الموازنات', icon: IconTrendUp, permission: 'accounting.view' },
    ],
  },
  {
    key: 'reports',
    label: 'التقارير',
    icon: IconChartBar,
    items: [
      { href: '/reports', label: 'التقارير الجاهزة', icon: IconChartBar, permission: 'reports.view' },
      { href: '/reports/builder', label: 'منشئ التقارير', icon: IconFileText, permission: 'reports.view' },
      { href: '/reports?tab=returns', label: 'مرتجع المبيعات', icon: IconArrowsSwitch, permission: 'reports.view' },
      { href: '/reports?tab=creditNotes', label: 'إشعارات دائنة للمبيعات', icon: IconReceiptTax, permission: 'reports.view' },
      { href: '/reports?tab=grni', label: 'بضاعة مستلمة غير مفوترة', icon: IconInboxDown, permission: 'reports.view' },
    ],
  },
  {
    key: 'people',
    label: 'الموظفين والعلاقات',
    icon: IconUsers,
    items: [
      { href: '/hr', label: 'الموظفين', icon: IconBriefcase, permission: 'hr.view' },
      { href: '/shifts', label: 'الورديات', icon: IconClock, permission: 'cash.view' },
      { href: '/crm', label: 'CRM', icon: IconUsers, permission: 'crm.view' },
    ],
  },
  {
    key: 'settings',
    label: 'الإعدادات',
    icon: IconSettings,
    items: [
      { href: '/definitions?tab=company', label: 'الشركة والفروع', icon: IconBuilding, permissions: ['items.view', 'parties.view'] },
      { href: '/settings?tab=users', label: 'المستخدمون والأدوار', icon: IconUsers, permission: 'users.manage' },
      { href: '/definitions', label: 'التعريفات', icon: IconFolder, permissions: ['items.view', 'parties.view'] },
      { href: '/tools', label: 'الأدوات', icon: IconWrench, permission: 'items.view' },
      { href: '/admin/backup', label: 'النسخ الاحتياطي', icon: IconCloudUp, permission: 'users.manage' },
      { href: '/admin/attachment-policies', label: 'سياسات المرفقات', icon: IconFileText, permission: 'admin.manage_attachments' },
      { href: '/settings?tab=server', label: 'وكيل الطباعة', icon: IconPrinter, permission: 'users.manage' },
    ],
  },
];

/**
 * An item is active when its path matches and every query parameter it declares
 * matches too, so /invoices?type=3 and /invoices stay distinct entries.
 * The most specific match across the whole menu wins, so a plain link never
 * highlights at the same time as its filtered sibling.
 */
function navScore(href: string): number {
  const [, query] = href.split('?');
  const hash = href.includes('#') ? href.slice(href.indexOf('#')) : '';
  return (query?.length ?? 0) + hash.length;
}

function hrefMatches(href: string, pathname: string, query: string, hash: string): boolean {
  const withoutQuery = href.split('?')[0];
  const path = withoutQuery.split('#')[0];
  const wantHash = withoutQuery.includes('#') ? withoutQuery.slice(withoutQuery.indexOf('#') + 1) : '';
  if (path !== pathname) return false;
  if (wantHash && wantHash !== hash) return false;
  const declared = new URLSearchParams(href.split('?')[1] ?? '');
  const current = new URLSearchParams(query);
  for (const [key, value] of declared.entries()) {
    if (current.get(key) !== value) return false;
  }
  return true;
}

function resolveActiveHref(groups: NavGroup[], pathname: string, query: string, hash: string): string | null {
  let best: string | null = null;
  let bestScore = -1;
  for (const group of groups) {
    for (const item of group.items) {
      if (!hrefMatches(item.href, pathname, query, hash)) continue;
      const score = navScore(item.href);
      if (score > bestScore) {
        bestScore = score;
        best = item.href;
      }
    }
  }
  return best;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '؟';
  if (parts.length === 1) return parts[0].slice(0, 2);
  return parts[0][0] + parts[parts.length - 1][0];
}

function LogoMark() {
  return (
    <svg width="38" height="38" viewBox="0 0 38 38" fill="none" aria-hidden="true" focusable="false" className="shrink-0">
      <rect width="38" height="38" rx="11" fill="#1447e1" />
      <rect x="8.5" y="8.5" width="21" height="21" rx="6.5" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="1.4" />
      <path d="M13.5 22.5 17 14l3.5 8.5 2.6-6.2 2.1 6.2" stroke="#ffffff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function AppShell({ children, title }: { children: React.ReactNode; title?: string }) {
  const { session, loading, logout, can, switchBranch } = useSession();
  const queue = useOfflineQueue();
  const router = useRouter();
  const pathname = usePathname();
  const { theme, toggle: toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  // «حد الطلب» — visible alert in the top bar, not buried at the bottom of the dashboard.
  const [lowStockCount, setLowStockCount] = useState(0);
  const canStock = can('stock.view');
  useEffect(() => {
    if (!session || !canStock || session.user?.isPlatformAdmin) return;
    let alive = true;
    apiFetch<any>('/inventory/reorder-alerts')
      .then((r) => { if (alive) setLowStockCount(Array.isArray(r) ? r.length : (r?.items?.length ?? 0)); })
      .catch(() => { if (alive) setLowStockCount(0); });
    return () => { alive = false; };
  }, [session, canStock, pathname]);
  // Restaurant unit master switch — hides «المطاعم» from the sidebar when disabled
  const [restaurantsEnabled, setRestaurantsEnabled] = useState(true);
  // Desktop: hide/show the sidebar (persisted per device) — POS gets the full screen
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.localStorage.getItem('wasel-sidebar-collapsed') === '1',
  );
  // Collapsible nav groups — explicit toggles persist; unset groups default to
  // "expanded only when they contain the current page".
  // The active menu entry depends on the query string and hash, not only the path,
  // because several entries point at tabs of the same screen.
  const [navQuery, setNavQuery] = useState('');
  const [navHash, setNavHash] = useState('');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try { return JSON.parse(window.localStorage.getItem('wasel-nav-groups') ?? '{}'); } catch { return {}; }
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setNavQuery(window.location.search.replace(/^\?/, ''));
    setNavHash(window.location.hash.replace(/^#/, ''));
  }, [pathname]);

  function toggleNavGroup(key: string) {
    setOpenGroups((prev) => {
      const next = { ...prev, [key]: !(prev[key] ?? false) };
      try { window.localStorage.setItem('wasel-nav-groups', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  useEffect(() => {
    if (!session || session.user?.isPlatformAdmin) return;
    apiFetch<any>('/settings/features')
      .then((features) => setRestaurantsEnabled(features?.restaurantsEnabled !== false))
      .catch(() => { /* offline — keep current state */ });
  }, [session]);

  function toggleSidebar() {
    setCollapsed((value) => {
      const next = !value;
      try {
        window.localStorage.setItem('wasel-sidebar-collapsed', next ? '1' : '0');
      } catch {
        return next; // التفضيل لا يُحفظ على هذا الجهاز — التغيير يبقى في الذاكرة
      }
      return next;
    });
  }

  useEffect(() => {
    if (!loading && !session) router.replace('/login/');
    // A platform administrator has no company data — their console is /platform.
    else if (!loading && session?.user?.isPlatformAdmin) router.replace('/platform');
  }, [loading, session, router]);

  // Ctrl+R — quick navigation to «الأوراق المالية والبنوك» (Ezees reference binding).
  // Note: this deliberately shadows the browser refresh binding (user-requested binding).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && (event.key === 'r' || event.key === 'R')) {
        event.preventDefault();
        router.push('/accounting/securities');
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [router]);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  if (loading || !session) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-400">جارٍ التحميل…</div>
    );
  }

  const activeBranch = session.branches.find((b) => b.branchId === session.activeBranchId);

  const activeHref = resolveActiveHref(NAV_GROUPS, pathname, navQuery, navHash);

  const groups = NAV_GROUPS
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.href === '/restaurant' && !restaurantsEnabled) return false;
        const required = item.permissions ?? (item.permission ? [item.permission] : []);
        return required.length === 0 || required.some((token) => can(token));
      }),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="min-h-screen flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:right-2 focus:z-50 focus:rounded-lg focus:bg-brand-700 focus:text-white focus:px-4 focus:py-2 focus:text-sm focus:font-bold"
      >
        تخطي إلى المحتوى
      </a>

      {/* Sidebar */}
      <aside
        aria-hidden={collapsed}
        className={`fixed inset-y-0 right-0 z-40 w-[272px] bg-navy-900 text-slate-300 flex flex-col transition-transform duration-200 ease-out
                    lg:static lg:translate-x-0 ${collapsed ? 'lg:hidden' : 'flex'} ${open ? 'translate-x-0 shadow-lift' : 'translate-x-full'}`}
      >
        {/* Brand */}
        <div className="px-5 pt-5 pb-4 border-b border-white/[0.06]">
          <div className="flex items-center gap-3">
            <LogoMark />
            <div className="min-w-0">
              <div className="text-[17px] font-extrabold text-white leading-6 tracking-tight">
                واصل <span className="text-brand-400">ERP</span>
              </div>
              <div className="text-[10.5px] text-slate-500 leading-4 mt-0.5">نظام إدارة الفروع والمبيعات</div>
            </div>
          </div>
          {activeBranch && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2">
              <IconBuilding className="w-4 h-4 text-brand-300 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-[10px] text-slate-500 leading-4">الفرع النشط</div>
                <div className="text-[12px] font-bold text-slate-100 leading-4 truncate">{activeBranch.name}</div>
              </div>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto px-3 py-3 scrollbar-dark" aria-label="التنقل الرئيسي">
          {groups.map((group) => {
            const GroupIcon = group.icon;
            const isOpen = openGroups[group.key] ?? group.items.some((item) => item.href === activeHref);
            return (
            <div key={group.key} className="mb-1.5 last:mb-0">
              <button
                type="button"
                onClick={() => toggleNavGroup(group.key)}
                aria-expanded={isOpen}
                data-testid={`nav-group-${group.key}`}
                className={`w-full flex items-center gap-2 px-[10px] py-[7px] text-[11.5px] font-bold text-slate-300 hover:text-white hover:bg-white/[0.05] rounded-lg transition-colors duration-150 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-400 ${isOpen ? 'text-slate-100 bg-white/[0.045]' : ''}`}
              >
                <GroupIcon className={`w-4 h-4 shrink-0 ${isOpen ? 'text-brand-300' : 'text-slate-500'}`} />
                <span className="flex-1 text-right">{group.label}</span>
                <IconChevronDown
                  className={`w-3 h-3 shrink-0 text-slate-500 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {isOpen && (
              <div className="space-y-0.5 mt-0.5 ms-5 ps-2 border-s border-white/[0.08]">
                {group.items.map((item) => {
                  const active = item.href === activeHref;
                  const IconCmp = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => {
                        setOpen(false);
                        setNavQuery(item.href.split('?')[1] ?? '');
                        const hashAt = item.href.indexOf('#');
                        setNavHash(hashAt >= 0 ? item.href.slice(hashAt + 1) : '');
                      }}
                      aria-current={active ? 'page' : undefined}
                      className={`group relative flex items-center gap-3 rounded-lg px-3 py-[9px] text-[13px] font-medium cursor-pointer transition-colors duration-150 outline-none
                        focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-inset
                        ${active
                          ? 'bg-brand-600/15 text-white'
                          : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'}`}
                    >
                      {active && (
                        <span className="absolute right-0 top-1/2 -translate-y-1/2 h-6 w-[3px] rounded-full bg-brand-400" aria-hidden="true" />
                      )}
                      <IconCmp
                        className={`w-[18px] h-[18px] shrink-0 transition-colors duration-150 ${
                          active ? 'text-brand-300' : 'text-slate-500 group-hover:text-slate-200'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
              )}
            </div>
            );
          })}
        </nav>

        {/* User + version */}
        <div className="border-t border-white/[0.06] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-white/[0.04] transition-colors duration-150">
            <div
              className="w-9 h-9 rounded-full bg-gradient-to-br from-brand-400 to-brand-700 text-white text-[12px] font-extrabold flex items-center justify-center select-none"
              aria-hidden="true"
            >
              {initials(session.user.fullName)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-bold text-slate-100 leading-4 truncate">{session.user.fullName}</div>
              <div className="text-[10px] text-slate-500 leading-4 mt-0.5 truncate" dir="ltr">@{session.user.userName}</div>
            </div>
            <button
              onClick={logout}
              title="تسجيل الخروج"
              aria-label="تسجيل الخروج"
              className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-rose-300 hover:bg-rose-500/10 transition-colors duration-150 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
            >
              <IconLogout className="w-[18px] h-[18px]" />
            </button>
          </div>
          <div className="px-2 pt-2 flex items-center justify-between text-[10px] text-slate-600">
            <span>WaselERP · الإصدار 1.0.0</span>
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />متصل</span>
          </div>
        </div>
      </aside>

      {open && (
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px] z-30 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur border-b border-slate-200 px-4 flex items-center gap-3">
          <button
            className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            onClick={() => {
              if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
                toggleSidebar();
              } else {
                setOpen(true);
              }
            }}
            aria-label={collapsed ? 'إظهار القائمة الجانبية' : 'طي القائمة الجانبية'}
            aria-pressed={collapsed}
            title={collapsed ? 'إظهار القائمة الجانبية' : 'طي القائمة الجانبية'}
          >
            <IconMenu className="w-5 h-5" />
          </button>

          <h1 className="font-extrabold text-slate-800 text-[15px] hidden sm:block truncate">{title ?? 'لوحة المعلومات'}</h1>

          {session.tenant && (
            <span
              className="badge bg-slate-100 text-slate-700 gap-1.5 border border-slate-200 max-w-[220px] truncate"
              data-testid="tenant-badge"
              title={`الشركة: ${session.tenant.name} — كود الدخول: ${session.tenant.code}`}
            >
              <IconBuilding className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{session.tenant.name}</span>
            </span>
          )}

          <div className="flex-1" />

          {!queue.online && (
            <span className="badge bg-rose-50 text-rose-700 gap-1.5 border border-rose-200">
              <IconWifiOff className="w-3.5 h-3.5" /> أوفلاين
            </span>
          )}
          {lowStockCount > 0 && (
            <Link href="/warehouses?tab=reorder" className="badge bg-rose-50 text-rose-700 gap-1.5 border border-rose-200 hover:bg-rose-100"
              data-testid="low-stock-badge" title="أصناف وصلت أو نزلت عن حد الطلب — اضغط لعرض التقرير">
              <IconBell className="w-3.5 h-3.5" /> {lowStockCount} تحت حد الطلب
            </Link>
          )}
          {queue.pendingCount > 0 && (
            <button
              className="badge bg-amber-50 text-amber-800 gap-1.5 border border-amber-200 cursor-pointer hover:bg-amber-100 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              onClick={() => queue.flush()}
              title="إرسال الفواتير المحفوظة محليًا"
            >
              <IconCloudUp className="w-3.5 h-3.5" />
              {queue.pendingCount} بانتظار الإرسال
            </button>
          )}

          <button
            onClick={toggleTheme}
            title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'}
            aria-label={theme === 'dark' ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
            className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {theme === 'dark' ? <IconSun className="w-5 h-5" /> : <IconMoon className="w-5 h-5" />}
          </button>

          {session.branches.length > 1 && (
            <label className="relative inline-flex items-center">
              <span className="sr-only">اختيار الفرع</span>
              <select
                className="appearance-none h-9 ps-3 pe-8 rounded-lg border border-slate-200 bg-slate-50 text-[12px] font-bold text-slate-700 hover:border-slate-300 hover:bg-white transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-500 max-w-[180px]"
                value={session.activeBranchId ?? ''}
                onChange={(e) => switchBranch(Number(e.target.value))}
              >
                {session.branches.map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>{branch.name}</option>
                ))}
              </select>
              <IconChevronDown className="w-4 h-4 text-slate-400 absolute left-2 pointer-events-none" />
            </label>
          )}
        </header>

        <main id="main-content" className="flex-1 p-4 lg:p-6 scroll-mt-20">{children}</main>
      </div>
    </div>
  );
}
