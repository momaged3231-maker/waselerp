'use client';

import { useEffect, useState, type ComponentType } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';
import {
  IconCart, IconReceipt, IconWarehouse, IconTrendUp, IconInboxDown, IconWallet, IconBox,
  IconClipboardCheck, IconCalendar,
} from '@/components/icons';

/** One actionable queue on the dashboard: a count, the few rows that matter, a way in. */
type PanelRow = { key: string; title: string; meta: string; value: string };
type QueuePanel = {
  key: string;
  title: string;
  subtitle: string;
  icon: ComponentType<{ className?: string }>;
  tone: string;
  countTone: string;
  count: number;
  rows: PanelRow[];
  empty: string;
  href: string;
  cta: string;
};

function QueueCard({ panel }: { panel: QueuePanel }) {
  const IconCmp = panel.icon;
  return (
    <div className="card flex flex-col" data-testid={`queue-${panel.key}`}>
      <div className="card-title">
        <span className="flex items-center gap-2.5 min-w-0">
          <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 ${panel.tone}`}>
            <IconCmp className="w-[18px] h-[18px]" />
          </span>
          <span className="leading-tight min-w-0">
            <span className="block text-sm font-extrabold text-slate-800">{panel.title}</span>
            <span className="block text-[11px] font-normal text-slate-400 mt-0.5">{panel.subtitle}</span>
          </span>
        </span>
        <span className={`badge ${panel.countTone} shrink-0`} data-testid={`queue-count-${panel.key}`}>{panel.count}</span>
      </div>
      <div className="flex-1 px-3 py-2">
        {panel.rows.length === 0 && <div className="text-sm text-slate-400 px-2 py-4">{panel.empty}</div>}
        {panel.rows.map((row) => (
          <div key={row.key} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-slate-50 transition-colors">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-slate-800 truncate">{row.title}</div>
              <div className="text-[11px] text-slate-400 mt-0.5 truncate">{row.meta}</div>
            </div>
            <div className="text-[12.5px] font-bold text-slate-700 font-num whitespace-nowrap">{row.value}</div>
          </div>
        ))}
      </div>
      <Link
        href={panel.href}
        className="border-t border-slate-100 px-4 py-2.5 flex items-center justify-between text-[12.5px] font-bold text-brand-700 hover:bg-slate-50 transition-colors"
      >
        <span>{panel.cta}</span>
        <span aria-hidden="true">←</span>
      </Link>
    </div>
  );
}

export default function DashboardPage() {
  const { session, can } = useSession();
  const [stats, setStats] = useState<any>(null);
  const [topItems, setTopItems] = useState<any[]>([]);
  const [hours, setHours] = useState<any[]>([]);
  const [lowStock, setLowStock] = useState<any[]>([]);
  const [aging, setAging] = useState<any[]>([]);
  const [stocktakes, setStocktakes] = useState<any[]>([]);
  const [periods, setPeriods] = useState<any[]>([]);

  const canReports = can('reports.view');
  const canStock = can('stock.view');
  const canCount = can('stock.manage');
  const canClose = can('accounting.close');

  useEffect(() => {
    if (!session) return;
    apiFetch('/reports/dashboard').then(setStats).catch(() => {});
    apiFetch('/reports/top-items').then(setTopItems).catch(() => {});
    apiFetch('/reports/sales-by-hour').then(setHours).catch(() => {});
    // The four queues read the screens that own them; no dashboard-only endpoint.
    if (canStock) apiFetch('/inventory/balances?lowStock=true').then((rows: any[]) => setLowStock(Array.isArray(rows) ? rows : [])).catch(() => {});
    if (canReports) apiFetch('/reports/debt-aging').then((rows: any[]) => setAging(Array.isArray(rows) ? rows : [])).catch(() => {});
    if (canCount) apiFetch('/stock-counts?status=1').then((rows: any[]) => setStocktakes(Array.isArray(rows) ? rows : [])).catch(() => {});
    if (canClose) apiFetch('/accounting/periods').then((rows: any[]) => setPeriods(Array.isArray(rows) ? rows : [])).catch(() => {});
  }, [session?.activeBranchId, canStock, canReports, canCount, canClose]);

  const maxHour = Math.max(1, ...hours.map((h) => Number(h.total ?? 0)));

  // "Overdue" is the part of a customer's balance that is older than 60 days —
  // what the aging report calls bucket61_90 and bucket90plus.
  const overdueRows = aging
    .map((row) => ({
      partyId: row.partyId,
      name: row.name,
      overdue: Number(row.bucket61_90 ?? 0) + Number(row.bucket90plus ?? 0),
      lastMovement: row.lastMovement,
    }))
    .filter((row) => row.overdue > 0)
    .sort((a, b) => b.overdue - a.overdue)
    .map((row) => ({
      key: String(row.partyId),
      title: row.name,
      meta: row.lastMovement ? `آخر حركة ${formatDate(row.lastMovement)}` : 'بلا حركة مسجّلة',
      value: formatMoney(row.overdue),
    }));

  // The balances endpoint answers per item and warehouse; the queue asks "which
  // items", so one line per item with its worst warehouse.
  const lowStockItems: any[] = Array.from(
    lowStock.reduce((map, row) => {
      const key = String(row.itemId);
      const seen = map.get(key);
      if (!seen || Number(row.onHandQty) < Number(seen.onHandQty)) map.set(key, row);
      return map;
    }, new Map<string, any>()).values(),
  );

  const openPeriods = periods
    .filter((row) => !row.isClosed)
    .sort((a, b) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? '')));

  // The hourly chart earns its space only on a day with several hours of sales;
  // with one bar it renders as a single full-width block.
  const busyHours = hours.filter((hour) => Number(hour.total ?? 0) > 0).length;

  const cards = [
    { label: 'مبيعات اليوم', value: formatMoney(stats?.todaySales), icon: IconCart, tone: 'bg-emerald-50 text-emerald-600 ring-emerald-100' },
    { label: 'ربح اليوم', value: formatMoney(stats?.todayProfit), icon: IconTrendUp, tone: 'bg-sky-50 text-sky-600 ring-sky-100' },
    { label: 'مشتريات اليوم', value: formatMoney(stats?.todayPurchases), icon: IconInboxDown, tone: 'bg-amber-50 text-amber-600 ring-amber-100' },
    { label: 'رصيد الخزينة', value: formatMoney(stats?.cashBalance), icon: IconWallet, tone: 'bg-violet-50 text-violet-600 ring-violet-100' },
    { label: 'مديونية العملاء', value: formatMoney(stats?.receivables), icon: IconReceipt, tone: 'bg-rose-50 text-rose-600 ring-rose-100' },
    { label: 'قيمة المخزون', value: formatMoney(stats?.inventoryValue), icon: IconBox, tone: 'bg-slate-100 text-slate-600 ring-slate-200' },
  ];

  return (
    <AppShell title="لوحة المعلومات">
      <div className="space-y-5">
        <div className="flex flex-wrap gap-3">
          {can('pos.operate') && (
            <Link href="/pos" className="btn-primary"><IconCart className="w-4 h-4" /> فتح نقطة البيع</Link>
          )}
          {can('sales.manage') && (
            <Link href="/invoices" className="btn-soft"><IconReceipt className="w-4 h-4" /> فواتير المبيعات</Link>
          )}
          {can('stock.manage') && (
            <Link href="/warehouses" className="btn-soft"><IconWarehouse className="w-4 h-4" /> المخازن</Link>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {cards.map((card) => {
            const IconCmp = card.icon;
            return (
              <div key={card.label} className="card p-4 hover:shadow-md hover:-translate-y-0.5 transition-all duration-200">
                <div className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ring-1 ${card.tone}`}>
                  <IconCmp className="w-5 h-5" />
                </div>
                <div className="mt-3 text-[11px] text-slate-500 font-semibold">{card.label}</div>
                <div className="text-[15px] font-extrabold text-slate-800 mt-0.5 tabular-nums">{card.value}</div>
              </div>
            );
          })}
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          {canReports && (
            <QueueCard panel={{
              key: 'overdue',
              title: 'فواتير متأخرة',
              subtitle: 'أرصدة أقدم من 60 يومًا',
              icon: IconReceipt,
              tone: 'bg-rose-50 text-rose-600 ring-rose-100',
              countTone: 'bg-rose-50 text-rose-700',
              count: overdueRows.length,
              rows: overdueRows.slice(0, 3),
              empty: 'لا توجد أرصدة متأخرة',
              href: '/reports?tab=aging',
              cta: 'عرض أعمار الديون',
            }} />
          )}
          {canStock && (
            <QueueCard panel={{
              key: 'low-stock',
              title: 'أصناف تحت الحد',
              subtitle: 'وصلت أو نزلت عن حد الطلب',
              icon: IconBox,
              tone: 'bg-amber-50 text-amber-600 ring-amber-100',
              countTone: 'bg-amber-50 text-amber-800',
              count: lowStockItems.length,
              rows: lowStockItems.slice(0, 3).map((row, index) => ({
                key: `${row.itemId}-${row.warehouseId}-${index}`,
                title: row.name,
                meta: row.warehouseName,
                value: `${Number(row.onHandQty).toFixed(0)} / ${Number(row.reorderPoint).toFixed(0)}`,
              })),
              empty: 'كل الأصناف فوق الحد',
              href: '/warehouses?tab=reorder',
              cta: 'فتح تقرير حد الطلب',
            }} />
          )}
          {canCount && (
            <QueueCard panel={{
              key: 'stocktake',
              title: 'جرد مفتوح',
              subtitle: 'لم يُعتمد بعد',
              icon: IconClipboardCheck,
              tone: 'bg-sky-50 text-sky-600 ring-sky-100',
              countTone: 'bg-sky-50 text-sky-700',
              count: stocktakes.length,
              rows: stocktakes.slice(0, 3).map((row) => ({
                key: String(row.stockCountId),
                title: `جرد ${row.warehouseName}`,
                meta: `${formatDate(row.countDate)} · ${row.lineCount} صنفًا`,
                value: row.countNo,
              })),
              empty: 'لا يوجد جرد مفتوح',
              href: '/inventory/stocktakes?status=1',
              cta: 'متابعة الجرد',
            }} />
          )}
          {canClose && (
            <QueueCard panel={{
              key: 'period',
              title: 'فترة محاسبية مفتوحة',
              subtitle: 'تقبل القيود الآن',
              icon: IconCalendar,
              tone: 'bg-violet-50 text-violet-600 ring-violet-100',
              countTone: 'bg-violet-50 text-violet-700',
              count: openPeriods.length,
              rows: openPeriods.slice(0, 3).map((row) => ({
                key: String(row.periodId),
                title: row.name,
                meta: row.endDate ? `حتى ${formatDate(row.endDate)}` : 'بلا نهاية',
                value: row.journalCount != null ? `${row.journalCount} قيد` : '—',
              })),
              empty: 'كل الفترات مقفلة',
              href: '/accounting/periods?status=open',
              cta: 'الفترات والإقفال',
            }} />
          )}
        </div>

        <div className={`grid gap-4 ${busyHours >= 3 ? 'lg:grid-cols-3' : ''}`}>
          {busyHours >= 3 && (
          <div className="card lg:col-span-2">
            <div className="card-title">
              <span>المبيعات حسب الساعة</span>
              <span className="text-xs font-normal text-slate-400">اليوم</span>
            </div>
            <div className="p-5 flex items-end gap-1 h-44">
              {hours.length === 0 && <div className="text-sm text-slate-400">لا توجد بيانات اليوم</div>}
              {hours.map((hour) => (
                <div key={hour.hour} className="flex-1 flex flex-col items-center gap-1">
                  <div className="text-[10px] text-slate-500">{Number(hour.total).toFixed(0)}</div>
                  <div
                    className="w-full rounded-t-md bg-brand-500"
                    style={{ height: `${(Number(hour.total) / maxHour) * 120}px` }}
                  />
                  <div className="text-[10px] text-slate-400">{hour.hour}</div>
                </div>
              ))}
            </div>
          </div>
          )}

          <div className="card">
            <div className="card-title"><span>أصناف تحت حد الطلب</span></div>
            <div className="p-3 space-y-2">
              {lowStock.length === 0 && <div className="text-sm text-slate-400 p-3">كل الأصناف فوق الحد</div>}
              {lowStock.map((row) => (
                <div key={`${row.itemId}-${row.warehouseId}`} className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 bg-slate-50">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{row.name}</div>
                    <div className="text-[11px] text-slate-500">{row.warehouseName}</div>
                  </div>
                  <span className="badge bg-rose-100 text-rose-700 shrink-0">
                    {Number(row.onHandQty).toFixed(0)} / {Number(row.reorderPoint).toFixed(0)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-title"><span>أكثر الأصناف مبيعاً</span></div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>الصنف</th><th>الكمية</th><th>الإيراد</th><th>التكلفة</th><th>الربح</th>
                </tr>
              </thead>
              <tbody>
                {topItems.map((row) => (
                  <tr key={row.itemId}>
                    <td className="font-semibold">{row.itemName}</td>
                    <td>{Number(row.quantity).toFixed(2)}</td>
                    <td>{formatMoney(row.total)}</td>
                    <td>{formatMoney(row.cost)}</td>
                    <td className="font-bold text-emerald-700">{formatMoney(row.profit)}</td>
                  </tr>
                ))}
                {topItems.length === 0 && (
                  <tr><td colSpan={5} className="text-center text-slate-400 py-6">لا توجد مبيعات بعد</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
