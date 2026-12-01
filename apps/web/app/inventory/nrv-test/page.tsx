'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type NrvRow = {
  itemId: number; itemName: string; warehouseId: number; warehouseName: string;
  qty: number; avgCost: number; nrvWriteDown: number; lastTested: string;
};

export default function NrvTestPage() {
  const { can } = useSession();
  const canManage = can('stock.manage') || can('settings.manage');
  const [windowDays, setWindowDays] = useState('90');
  const [pct, setPct] = useState('50');
  const [rows, setRows] = useState<NrvRow[]>([]);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [detail, setDetail] = useState<NrvRow | null>(null);

  const load = useCallback(async () => {
    const [settings, list] = await Promise.all([
      apiFetch<any>('/admin/settings'),
      apiFetch<any>('/inventory/nrv-status'),
    ]);
    if (settings && !Array.isArray(settings)) {
      setWindowDays(String(settings.nrv_test_window_days ?? '90'));
      setPct(String(settings.nrv_write_down_pct ?? '50'));
    }
    setRows(Array.isArray(list) ? list : (list?.items ?? []));
  }, []);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل إعدادات NRV')); }, [load]);

  async function saveSettings() {
    if (!canManage) return;
    setError(''); setMessage('');
    try {
      const current = await apiFetch<any>('/admin/settings');
      await apiFetch('/admin/settings', { method: 'PUT', body: { ...current, nrv_test_window_days: windowDays, nrv_write_down_pct: pct } });
      setMessage('تم حفظ الإعدادات');
    } catch (e: any) { setError(e?.message ?? 'تعذّر الحفظ'); }
  }

  async function runTest() {
    setError(''); setResult(null);
    try {
      const r = await apiFetch('/inventory/nrv-test', { method: 'POST', body: {} });
      setResult(r);
      setMessage('تم تشغيل الفحص');
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر تشغيل الفحص'); }
  }

  return (
    <AppShell title="فحص NRV — تخفيض قيمة المخزون">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 space-y-3">
          <h2 className="font-bold">إعدادات الفحص</h2>
          <p className="text-sm opacity-70">آخر فحص: {rows[0]?.lastTested ? formatDate(String(rows[0].lastTested).slice(0, 10)) : '—'} · النسبة الحالية: {pct}%</p>
          <div className="flex flex-wrap gap-3 items-end">
            <label className="block"><span className="text-sm">نافذة الفحص (أيام)</span><input type="number" className="input" value={windowDays} onChange={(e) => setWindowDays(e.target.value)} disabled={!canManage} /></label>
            <label className="block"><span className="text-sm">نسبة التخفيض (%)</span><input type="number" className="input" value={pct} onChange={(e) => setPct(e.target.value)} disabled={!canManage} /></label>
            {canManage && <button className="btn" onClick={saveSettings}>حفظ</button>}
            {canManage && <button className="btn" onClick={runTest}>تشغيل الفحص</button>}
          </div>
        </div>

        {result && (
          <div className="card p-4">
            <h2 className="font-bold mb-2">نتيجة الفحص</h2>
            <p>مفحوصة: {result.tested} · تخفيض: {result.writtenDown} · عكس: {result.reversed} · الأثر: {formatMoney(Number(result.writtenDown) - Number(result.reversed))}</p>
          </div>
        )}

        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>الصنف</th><th>المخزن</th><th>الكمية</th><th>التكلفة</th><th>تخفيض NRV</th><th>آخر فحص</th><th>إجراءات</th>
          </tr></thead><tbody>
            {rows.map((r) => <tr key={`${r.itemId}-${r.warehouseId}`}>
              <td>{r.itemName}</td><td>{r.warehouseName}</td><td className="font-num">{formatMoney(r.qty)}</td>
              <td className="font-num">{formatMoney(r.avgCost)}</td><td className="font-num text-rose-600">{formatMoney(r.nrvWriteDown)}</td>
              <td className="whitespace-nowrap">{r.lastTested ? formatDate(String(r.lastTested).slice(0, 10)) : '—'}</td>
              <td><button className="btn" onClick={() => setDetail(r)}>تفاصيل</button></td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد تخفيضات NRV حاليًا</p>}
        </div>
      </div>

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-2">
            <div className="flex justify-between"><h2 className="font-bold">{detail.itemName}</h2><button className="btn" onClick={() => setDetail(null)}>إغلاق</button></div>
            <p>المخزن: {detail.warehouseName}</p>
            <p>الكمية: {formatMoney(detail.qty)} · متوسط التكلفة: {formatMoney(detail.avgCost)}</p>
            <p>قيمة المخزون قبل التخفيض: {formatMoney(Number(detail.qty) * Number(detail.avgCost))}</p>
            <p>تخفيض NRV: {formatMoney(detail.nrvWriteDown)} · القيمة الدفترية: {formatMoney(Number(detail.qty) * Number(detail.avgCost) - Number(detail.nrvWriteDown))}</p>
          </div>
        </div>
      )}
    </AppShell>
  );
}
