'use client';

import { useEffect, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatMoney } from '@/lib/api';
import { downloadBase64File, downloadCsv, printPage } from '@/lib/export';

const XLSX_TABS = ['sales', 'items', 'stock', 'parties', 'cash', 'reorder', 'aging', 'commissions'];

const REPORT_TABS = ['sales', 'items', 'stock', 'parties', 'cash', 'reorder', 'aging', 'commissions', 'pivot', 'returns', 'creditNotes', 'grni'] as const;
type ReportTab = (typeof REPORT_TABS)[number];

export default function ReportsPage() {
  // Deep link: /reports?tab=aging opens the tab directly. Read at first render:
  // doing it in an effect fired a second request that raced the first, so the
  // tab could end up showing the other tab's rows under its own headings.
  const [tab, setTab] = useState<ReportTab>(() => {
    if (typeof window === 'undefined') return 'sales';
    const wanted = new URLSearchParams(window.location.search).get('tab');
    return wanted && (REPORT_TABS as readonly string[]).includes(wanted) ? (wanted as ReportTab) : 'sales';
  });
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [groupBy, setGroupBy] = useState('day');
  const [data, setData] = useState<any>(null);
  const [loadError, setLoadError] = useState('');
  const [exporting, setExporting] = useState(false);

  // Only the newest request may write: switching tabs quickly, or the deep link
  // arriving after the first load, used to let an older response win.
  const loadSeq = useRef(0);

  async function load() {
    const seq = ++loadSeq.current;
    // Clear first: when a tab's request fails, the previous tab's rows used to
    // stay on screen under the new table's headings and render as NaN.
    setData(null);
    setLoadError('');
    const query = new URLSearchParams({ from, to });
    if (tab === 'sales') query.set('groupBy', groupBy);
    if (tab === 'pivot') {
      const [salesPivot, stockPivot] = await Promise.all([
        apiFetch(`/reports/pivot/sales?${query.toString()}`),
        apiFetch('/reports/pivot/stock'),
      ]);
      if (seq === loadSeq.current) setData({ salesPivot, stockPivot });
      return;
    }
    const endpoint: Record<string, string> = {
      sales: '/reports/sales-summary',
      items: '/reports/top-items',
      stock: '/reports/stock-value',
      parties: '/reports/party-balances',
      cash: '/reports/cash-summary',
      reorder: '/reports/reorder',
      aging: '/reports/debt-aging',
      commissions: '/reports/commissions',
      returns: '/sales/reports/returns',
      creditNotes: '/sales/reports/credit-notes',
      grni: '/purchases/reports/grni-aging',
    };
    // The sales return/credit-note reports answer { items }, the others answer an array,
    // and the GRNI aging answers a bucket object the screen renders as a whole.
    try {
      const result = await apiFetch<any>(`${endpoint[tab]}?${query.toString()}`);
      if (seq !== loadSeq.current) return;
      setData(tab === 'grni' ? result : (Array.isArray(result) ? result : (result?.items ?? [])));
    } catch (error: any) {
      if (seq !== loadSeq.current) return;
      setData(tab === 'grni' ? null : []);
      setLoadError(error?.message ?? 'تعذر تحميل التقرير');
    }
  }

  useEffect(() => { load(); }, [tab, from, to, groupBy]);

  async function exportXlsx() {
    if (!XLSX_TABS.includes(tab)) return;
    setExporting(true);
    try {
      const query = new URLSearchParams({ report: tab, from, to });
      if (tab === 'sales') query.set('groupBy', groupBy);
      const file = await apiFetch<{ fileName: string; mimeType: string; base64: string }>(
        `/reports/xlsx?${query.toString()}`,
      );
      downloadBase64File(file.fileName, file.mimeType, file.base64);
    } catch (error: any) {
      alert(error?.message ?? 'تعذر تصدير ملف Excel');
    } finally {
      setExporting(false);
    }
  }

  return (
    <AppShell title="التقارير">
      {loadError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 mb-3">
          {loadError}
        </div>
      )}
      <div className="flex flex-wrap gap-2 mb-4 items-center">
        {([
          ['sales', 'ملخص المبيعات'], ['items', 'أكثر الأصناف'], ['stock', 'قيمة المخزون'],
          ['parties', 'أرصدة العملاء والموردين'], ['cash', 'حركة الخزينة'],
          ['reorder', 'حد الطلب'], ['aging', 'أعمار الديون'], ['commissions', 'عمولات المندوبين'],
          ['pivot', 'جدول محوري'], ['returns', 'مرتجع المبيعات'], ['creditNotes', 'إشعارات دائنة للمبيعات'],
          ['grni', 'بضاعة مستلمة غير مفوترة (GRNI)'],
        ] as const).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)} className={tab === key ? 'btn-primary' : 'btn-soft'}>{label}</button>
        ))}
        <div className="flex-1" />
        <button
          className="btn-primary no-print"
          disabled={exporting || !XLSX_TABS.includes(tab)}
          onClick={exportXlsx}
        >
          {exporting ? 'جاري التصدير…' : 'تصدير Excel (.xlsx)'}
        </button>
        <button className="btn-soft no-print" onClick={() => downloadCsv(`report-${tab}.csv`, Array.isArray(data) ? data : [])}>
          تصدير CSV
        </button>
        <button className="btn-soft no-print" onClick={printPage}>
          طباعة (PDF)
        </button>
        <input className="input w-40 py-1.5" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input className="input w-40 py-1.5" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        {tab === 'sales' && (
          <select className="input w-36 py-1.5" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            <option value="day">حسب اليوم</option>
            <option value="branch">حسب الفرع</option>
            <option value="user">حسب الموظف</option>
          </select>
        )}
      </div>

      <div className="card">
        {tab === 'sales' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الفترة</th><th>عدد الفواتير</th><th>الإجمالي</th><th>الخصم</th><th>الضريبة</th><th>المحصّل</th><th>الربح</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any, index: number) => (
                  <tr key={index}>
                    <td className="font-semibold">{String(row.label).slice(0, 10)}</td>
                    <td>{row.invoiceCount}</td>
                    <td className="font-bold">{formatMoney(row.total)}</td>
                    <td>{formatMoney(row.discount)}</td>
                    <td>{formatMoney(row.tax)}</td>
                    <td className="text-emerald-700">{formatMoney(row.paid)}</td>
                    <td className="font-bold text-emerald-700">{formatMoney(row.profit)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={7} className="text-center text-slate-400 py-8">لا توجد بيانات</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'items' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الصنف</th><th>الكمية</th><th>الإيراد</th><th>التكلفة</th><th>الربح</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => (
                  <tr key={row.itemId}>
                    <td className="font-semibold">{row.itemName}<div className="text-[10px] text-slate-400">{row.itemCode}</div></td>
                    <td>{Number(row.quantity).toFixed(2)}</td>
                    <td className="font-bold">{formatMoney(row.total)}</td>
                    <td>{formatMoney(row.cost)}</td>
                    <td className="font-bold text-emerald-700">{formatMoney(row.profit)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا توجد بيانات</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'grni' && (
          <div className="p-3 space-y-3">
            {data?.warning && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3">
                {data.warningMessage ?? 'يوجد بضاعة مستلمة غير مفوترة تجاوزت حد التنبيه'}
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500">حتى {data?.asOf} · حد التنبيه {data?.alertDays} يوم</span>
              <button className="btn-soft" onClick={() => downloadCsv('grni-aging', (data?.rows ?? []).map((row: any) => ({
                'المخزن': row.branchId, 'محضر الاستلام': row.receiptId, 'الصنف': row.itemId,
                'الكمية المفتوحة': row.openQty, 'القيمة': row.openValue, 'تاريخ الاستلام': String(row.receiptDate ?? '').slice(0, 10),
                'العمر (يوم)': row.ageDays, 'الفئة': row.bucket,
              })))}>تصدير CSV</button>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>الفئة العمرية</th><th>عدد الأسطر</th><th>الكمية</th><th>القيمة</th><th>تنبيه</th></tr></thead>
                <tbody>
                  {(data?.buckets ?? []).map((row: any) => (
                    <tr key={row.bucket}>
                      <td className="text-xs font-semibold">{row.bucket}</td>
                      <td className="text-xs">{row.lines}</td>
                      <td className="text-xs">{Number(row.qty ?? 0).toFixed(2)}</td>
                      <td className="text-xs font-bold">{formatMoney(row.value)}</td>
                      <td className="text-xs">{row.warning ? 'تجاوز الحد' : '—'}</td>
                    </tr>
                  ))}
                  {(data?.buckets ?? []).length === 0 && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا توجد بضاعة معلّقة</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>محضر الاستلام</th><th>الصنف</th><th>الكمية المفتوحة</th><th>القيمة</th><th>تاريخ الاستلام</th><th>العمر</th><th>الفئة</th></tr></thead>
                <tbody>
                  {(data?.rows ?? []).map((row: any, index: number) => (
                    <tr key={index}>
                      <td className="font-mono text-xs">{row.receiptId}</td>
                      <td className="text-xs">{row.itemId}</td>
                      <td className="text-xs">{Number(row.openQty ?? 0).toFixed(2)}</td>
                      <td className="text-xs font-bold">{formatMoney(row.openValue)}</td>
                      <td className="text-xs">{String(row.receiptDate ?? '').slice(0, 10)}</td>
                      <td className="text-xs">{row.ageDays}</td>
                      <td className="text-xs">{row.bucket}</td>
                    </tr>
                  ))}
                  {(data?.rows ?? []).length === 0 && <tr><td colSpan={7} className="text-center text-slate-400 py-8">لا توجد أسطر مفتوحة</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'returns' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>المرتجع</th><th>التاريخ</th><th>الفاتورة الأصلية</th><th>العميل</th><th>الصنف</th><th>الكمية</th><th>السعر</th><th>القيمة</th><th>التالف</th><th>قيمة التلف</th><th>السبب</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any, index: number) => (
                  <tr key={index}>
                    <td className="font-mono text-xs">{row.return_no}</td>
                    <td className="text-xs">{String(row.return_date ?? '').slice(0, 10)}</td>
                    <td className="font-mono text-xs">{row.parent_invoice_no ?? '—'}</td>
                    <td className="text-xs">{row.party_name ?? '—'}</td>
                    <td className="text-xs">{row.item_name}</td>
                    <td>{Number(row.return_qty).toFixed(2)}</td>
                    <td>{formatMoney(row.unit_price)}</td>
                    <td className="font-bold">{formatMoney(row.value)}</td>
                    <td>{Number(row.damaged_qty ?? 0) ? Number(row.damaged_qty).toFixed(2) : '—'}</td>
                    <td>{Number(row.damaged_value ?? 0) ? formatMoney(row.damaged_value) : '—'}</td>
                    <td className="text-xs">{row.reason ?? '—'}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={11} className="text-center text-slate-400 py-8">لا توجد مرتجعات في الفترة</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'creditNotes' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الإشعار</th><th>الفاتورة الأصلية</th><th>العميل</th><th>الفرع</th><th>التاريخ</th><th>قيمة التسوية</th><th>الضريبة</th><th>الإجمالي</th><th>السبب</th><th>مرحّل</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any, index: number) => (
                  <tr key={index}>
                    <td className="font-mono text-xs">{row.credit_note_no}</td>
                    <td className="font-mono text-xs">{row.parent_invoice_no ?? '—'}</td>
                    <td className="text-xs">{row.party_name ?? '—'}</td>
                    <td className="text-xs">{row.branch_name ?? '—'}</td>
                    <td className="text-xs">{String(row.credit_note_date ?? '').slice(0, 10)}</td>
                    <td>{formatMoney(row.settlement_amount)}</td>
                    <td>{formatMoney(row.tax_amount)}</td>
                    <td className="font-bold">{formatMoney(row.total_amount)}</td>
                    <td className="text-xs">{row.reason ?? '—'}</td>
                    <td className="text-xs">{row.posted ? 'نعم' : 'لا'}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={10} className="text-center text-slate-400 py-8">لا توجد إشعارات في الفترة</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'stock' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الفئة</th><th>عدد الأصناف</th><th>الكمية</th><th>قيمة التكلفة</th><th>قيمة البيع</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any, index: number) => (
                  <tr key={index}>
                    <td className="font-semibold">{row.categoryName}</td>
                    <td>{row.itemCount}</td>
                    <td>{Number(row.quantity).toFixed(2)}</td>
                    <td className="font-bold">{formatMoney(row.costValue)}</td>
                    <td>{formatMoney(row.sellValue)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا توجد بيانات</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'parties' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الاسم</th><th>التليفون</th><th>الرصيد</th><th>حد الائتمان</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => (
                  <tr key={row.partyId}>
                    <td className="font-semibold">{row.name}</td>
                    <td dir="ltr" className="text-right">{row.phone ?? '—'}</td>
                    <td className="font-bold text-rose-600">{formatMoney(row.balance)}</td>
                    <td>{formatMoney(row.creditLimit)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={4} className="text-center text-slate-400 py-8">لا توجد أرصدة</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'cash' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الحساب</th><th>وارد</th><th>منصرف</th><th>الرصيد</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => (
                  <tr key={row.cashAccountId}>
                    <td className="font-semibold">{row.cashAccountName}</td>
                    <td className="text-emerald-700">{formatMoney(row.totalIn)}</td>
                    <td className="text-rose-600">{formatMoney(row.totalOut)}</td>
                    <td className="font-bold">{formatMoney(row.balance)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={4} className="text-center text-slate-400 py-8">لا توجد بيانات</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'reorder' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الصنف</th><th>الكمية المتاحة</th><th>حد الطلب</th><th>العجز</th><th>تكلفة تقديرية</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => {
                  const shortage = Math.max(0, Number(row.reorderPoint) - Number(row.onHand));
                  return (
                    <tr key={row.itemId}>
                      <td className="font-semibold">{row.itemName}<div className="text-[10px] text-slate-400">{row.itemCode}</div></td>
                      <td className="font-bold text-rose-600">{Number(row.onHand).toFixed(2)}</td>
                      <td>{Number(row.reorderPoint).toFixed(2)}</td>
                      <td>{shortage.toFixed(2)}</td>
                      <td>{formatMoney(Number(row.estCost ?? 0) * shortage)}</td>
                    </tr>
                  );
                })}
                {(!data || data.length === 0) && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا توجد أصناف تحت حد الطلب</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'aging' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>العميل</th><th>التليفون</th><th>الإجمالي</th><th>0-30</th><th>31-60</th><th>61-90</th><th>90+</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => (
                  <tr key={row.partyId}>
                    <td className="font-semibold">{row.name}</td>
                    <td dir="ltr" className="text-right">{row.phone ?? '—'}</td>
                    <td className="font-bold text-rose-600">{formatMoney(row.balance)}</td>
                    <td>{formatMoney(row.bucket0_30)}</td>
                    <td>{formatMoney(row.bucket31_60)}</td>
                    <td>{formatMoney(row.bucket61_90)}</td>
                    <td className="font-semibold text-rose-700">{formatMoney(row.bucket90plus)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={7} className="text-center text-slate-400 py-8">لا توجد مديونيات</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'commissions' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>المندوب</th><th>عدد الفواتير</th><th>إجمالي المبيعات</th><th>إجمالي الربح</th><th>نسبة العمولة</th><th>قيمة العمولة</th></tr></thead>
              <tbody>
                {(data ?? []).map((row: any) => (
                  <tr key={row.repId}>
                    <td className="font-semibold">{row.repName}</td>
                    <td>{row.invoiceCount}</td>
                    <td className="font-bold">{formatMoney(row.totalSales)}</td>
                    <td className="text-emerald-700">{formatMoney(row.totalProfit)}</td>
                    <td>{Number(row.commissionPct).toFixed(2)}%</td>
                    <td className="font-bold text-emerald-700">{formatMoney(row.commissionAmount)}</td>
                  </tr>
                ))}
                {(!data || data.length === 0) && <tr><td colSpan={6} className="text-center text-slate-400 py-8">لا توجد بيانات عمولات</td></tr>}
              </tbody>
            </table>
          </div>
        )}
         {tab === 'pivot' && (
           <div className="space-y-6">
             <div className="table-wrap">
               <div className="font-bold mb-2">مبيعات: صنف × شهر</div>
               <table className="table">
                 <thead>
                   <tr>
                     <th>الصنف</th>
                     {(data?.salesPivot?.months ?? []).map((m: string) => <th key={m}>{m}</th>)}
                     <th>المجموع</th>
                   </tr>
                 </thead>
                 <tbody>
                   {(data?.salesPivot?.items ?? []).map((row: any) => {
                     const total = (data?.salesPivot?.months ?? []).reduce((sum: number, m: string) => sum + Number(row.months?.[m] ?? 0), 0);
                     return (
                       <tr key={row.itemId}>
                         <td className="font-semibold">{row.itemName}</td>
                         {(data?.salesPivot?.months ?? []).map((m: string) => (
                           <td key={m}>{formatMoney(row.months?.[m] ?? 0)}</td>
                         ))}
                         <td className="font-bold">{formatMoney(total)}</td>
                       </tr>
                     );
                   })}
                 </tbody>
               </table>
             </div>

             <div className="table-wrap">
               <div className="font-bold mb-2">قيمة المخزون: فئة × مخزن</div>
               <table className="table">
                 <thead>
                   <tr>
                     <th>الفئة</th>
                     {(data?.stockPivot?.warehouses ?? []).map((w: string) => <th key={w}>{w}</th>)}
                     <th>المجموع</th>
                   </tr>
                 </thead>
                 <tbody>
                   {(data?.stockPivot?.categories ?? []).map((row: any) => {
                     const total = (data?.stockPivot?.warehouses ?? []).reduce((sum: number, w: string) => sum + Number(row.values?.[w] ?? 0), 0);
                     return (
                       <tr key={row.categoryName}>
                         <td className="font-semibold">{row.categoryName}</td>
                         {(data?.stockPivot?.warehouses ?? []).map((w: string) => (
                           <td key={w}>{formatMoney(row.values?.[w] ?? 0)}</td>
                         ))}
                         <td className="font-bold">{formatMoney(total)}</td>
                       </tr>
                     );
                   })}
                 </tbody>
               </table>
             </div>
           </div>
         )}

      </div>
    </AppShell>
  );
}
