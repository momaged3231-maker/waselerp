'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';

type Row = {
  created_at: string; party_name: string; invoice_id: number;
  exposure: number; credit_limit: number; excess: number;
  was_overdue: boolean; overridden_by: string; reason: string;
};

const monthNow = () => new Date().toISOString().slice(0, 7);

export default function CreditOverridesPage() {
  const [month, setMonth] = useState(monthNow());
  const [rows, setRows] = useState<Row[]>([]);
  const [party, setParty] = useState('');
  const [overdue, setOverdue] = useState('');
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<any>(`/sales/reports/credit-overrides?month=${month}`);
    let items: Row[] = Array.isArray(res) ? res : (res?.items ?? []);
    if (party.trim()) items = items.filter((r) => String(r.party_name ?? '').includes(party.trim()));
    if (overdue === 'yes') items = items.filter((r) => !!r.was_overdue);
    if (overdue === 'no') items = items.filter((r) => !r.was_overdue);
    setRows(items);
  }, [month, party, overdue]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل التجاوزات')); }, [load]);

  async function exportCsv() {
    setError('');
    try {
      const res = await apiFetch<{ fileName: string; mimeType: string; base64: string }>(
        `/sales/reports/credit-overrides?month=${month}&format=csv`);
      const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: res.mimeType }));
      const a = document.createElement('a'); a.href = url; a.download = res.fileName; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) { setError(e?.message ?? 'تعذّر التصدير'); }
  }

  return (
    <AppShell title="تجاوزات حد الائتمان">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">الشهر</span><input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
          <label className="block"><span className="text-sm">العميل</span><input className="input" value={party} onChange={(e) => setParty(e.target.value)} placeholder="اسم العميل" /></label>
          <label className="block"><span className="text-sm">كان متأخرًا</span>
            <select className="input" value={overdue} onChange={(e) => setOverdue(e.target.value)}>
              <option value="">الكل</option><option value="yes">نعم</option><option value="no">لا</option>
            </select></label>
          <button className="btn" onClick={exportCsv}>تصدير CSV</button>
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>التاريخ</th><th>العميل</th><th>الفاتورة</th><th>التعرّض</th><th>الحد</th><th>التجاوز</th><th>متأخر</th><th>اعتمد بواسطة</th>
          </tr></thead><tbody>
            {rows.map((r, i) => <tr key={i} className="cursor-pointer" onClick={() => setDetail(r)}>
              <td className="whitespace-nowrap">{formatDate(String(r.created_at).slice(0, 10))}</td>
              <td>{r.party_name}</td><td>{r.invoice_id}</td>
              <td className="font-num">{formatMoney(r.exposure)}</td><td className="font-num">{formatMoney(r.credit_limit)}</td>
              <td className="font-num">{formatMoney(r.excess)}</td><td>{r.was_overdue ? 'نعم' : 'لا'}</td><td>{r.overridden_by}</td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد تجاوزات في هذا الشهر</p>}
        </div>
      </div>
      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-2">
            <div className="flex justify-between"><h2 className="font-bold">تفاصيل التجاوز</h2><button className="btn" onClick={() => setDetail(null)}>إغلاق</button></div>
            <p>العميل: {detail.party_name}</p><p>الفاتورة: {detail.invoice_id}</p>
            <p>التعرّض: {formatMoney(detail.exposure)} · الحد: {formatMoney(detail.credit_limit)} · التجاوز: {formatMoney(detail.excess)}</p>
            <p> كان متأخرًا: {detail.was_overdue ? 'نعم' : 'لا'} · اعتمد بواسطة: {detail.overridden_by}</p>
            <p>السبب: {detail.reason}</p>
          </div>
        </div>
      )}
    </AppShell>
  );
}
