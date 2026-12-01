'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';

type Item = {
  movementId: number; itemId: number; itemName: string; warehouseId: number;
  batchQty: number; expiryDate: string; daysToExpiry: number;
};
type Buckets = { within_90_days: { count: number; items: Item[] }; within_30_days: { count: number; items: Item[] }; within_7_days: { count: number; items: Item[] } };

export default function ExpiryAlertsPage() {
  const [data, setData] = useState<Buckets | null>(null);
  const [tab, setTab] = useState<'7' | '30' | '90'>('7');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [scrap, setScrap] = useState<Item | null>(null);
  const [scrapQty, setScrapQty] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<any>('/inventory/expiry-alerts');
    setData(res?.buckets ?? { within_90_days: { count: 0, items: [] }, within_30_days: { count: 0, items: [] }, within_7_days: { count: 0, items: [] } });
  }, []);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل التنبيهات')); }, [load]);

  async function exportCsv() {
    const items = data?.[`within_${tab}_days`]?.items ?? [];
    const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines: any[][] = [['الصنف', 'المخزن', 'الكمية', 'تاريخ الانتهاء', 'الأيام المتبقية']];
    items.forEach((i) => lines.push([i.itemName, i.warehouseId, i.batchQty, i.expiryDate, i.daysToExpiry]));
    const blob = new Blob(['\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv; charset=utf-8' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = `expiry-alerts-${tab}.csv`; a.click(); URL.revokeObjectURL(url);
  }

  async function doScrap() {
    if (!scrap) return;
    setError(''); setMessage('');
    try {
      const current = Number(scrap.batchQty);
      await apiFetch('/inventory/operations', {
        method: 'POST',
        body: {
          operationType: 3, fromWarehouseId: scrap.warehouseId, notes: 'expired_scrap',
          lines: [{ itemId: scrap.itemId, unitId: 1, expectedQty: current, actualQty: current - Number(scrapQty), unitCost: 0 }],
        },
      });
      setMessage('تم تسجيل الإعدام'); setScrap(null); setScrapQty(''); await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الإعدام'); }
  }

  const items = data?.[`within_${tab}_days`]?.items ?? [];
  const color = tab === '7' ? 'text-rose-600' : tab === '30' ? 'text-amber-600' : 'text-sky-600';

  return (
    <AppShell title="تنبيهات الصلاحية">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-4">
            <span>خلال 7 أيام: <b className="font-num text-rose-600">{data?.within_7_days?.count ?? 0}</b></span>
            <span>خلال 30 يوم: <b className="font-num text-amber-600">{data?.within_30_days?.count ?? 0}</b></span>
            <span>خلال 90 يوم: <b className="font-num text-sky-600">{data?.within_90_days?.count ?? 0}</b></span>
          </div>
          <div className="flex gap-2">
            <button className="btn" onClick={load}>تحديث</button>
            <button className="btn" onClick={exportCsv}>تصدير CSV</button>
          </div>
        </div>
        <div className="card p-4">
          <div className="flex gap-2 mb-3">
            {([['7', '≤7 أيام'], ['30', '≤30 يوم'], ['90', '≤90 يوم']] as const).map(([k, l]) => (
              <button key={k} className={`btn ${tab === k ? 'ring-2' : ''}`} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="table w-full"><thead><tr>
              <th>الصنف</th><th>المخزن</th><th>الكمية</th><th>تاريخ الانتهاء</th><th>الأيام المتبقية</th><th>إجراءات</th>
            </tr></thead><tbody>
              {items.map((i) => <tr key={i.movementId}>
                <td>{i.itemName}</td><td>{i.warehouseId}</td><td className="font-num">{formatMoney(i.batchQty)}</td>
                <td>{formatDate(i.expiryDate)}</td><td className={`font-num ${color}`}>{i.daysToExpiry}</td>
                <td><button className="btn" onClick={() => { setScrap(i); setScrapQty(String(i.batchQty)); }}>إعدام</button></td>
              </tr>)}
            </tbody></table>
            {items.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد أصناف في هذه الفئة</p>}
          </div>
        </div>
      </div>

      {scrap && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-md space-y-3">
            <h2 className="font-bold">إعدام صنف منتهي</h2>
            <p>{scrap.itemName} — الكمية المتاحة: {formatMoney(scrap.batchQty)}</p>
            <label className="block"><span className="text-sm">الكمية المُعدَمة</span><input type="number" className="input w-full" value={scrapQty} onChange={(e) => setScrapQty(e.target.value)} /></label>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setScrap(null)}>إلغاء</button>
              <button className="btn" onClick={doScrap}>تأكيد الإعدام</button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
