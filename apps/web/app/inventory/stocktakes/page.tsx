'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Row = {
  stockCountId: number; countNo: string; countDate: string; warehouseId: number;
  warehouseName: string; status: number; lineCount: number; totalDifference: number;
};
type Line = {
  lineId: number; itemId: number; itemName: string; unitName: string;
  expectedQty: number | null; countedQty: number; differenceQty: number | null; differenceValue: number | null;
};
type Detail = {
  header: {
    stockCountId: number; countNo: string; countDate: string; warehouseName: string;
    status: number; blindCount: boolean; employeeName: string; totalDifference: number; glJournalId?: number;
  };
  lines: Line[];
};

const STATUS: Record<number, string> = { 1: 'مسودة', 2: 'معتمد', 3: 'ملغى' };

export default function StocktakesPage() {
  const { can } = useSession();
  const canManage = can('stock.manage');
  const [rows, setRows] = useState<Row[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  // Deep link: /inventory/stocktakes?status=1 opens only the open counts. Read
  // at first render rather than in an effect: an effect runs after the first
  // load, so the unfiltered list was requested as well and its slower
  // response could land on top of the filtered one.
  const [status, setStatus] = useState(() => {
    if (typeof window === 'undefined') return 0;
    const raw = new URLSearchParams(window.location.search).get('status');
    const parsed = Number(raw);
    return raw !== null && raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [approveReason, setApproveReason] = useState('');
  const [showApprove, setShowApprove] = useState(false);
  const [form, setForm] = useState({ warehouseId: 0, employeeId: 0, blindCount: false, threshold: '2', notes: '' });

  useEffect(() => {
    Promise.all([
      apiFetch<any>('/catalog/warehouses'),
      apiFetch<any>('/hr/employees'),
    ]).then(([w, e]) => {
      setWarehouses(Array.isArray(w) ? w : (w?.items ?? []));
      setEmployees(Array.isArray(e) ? e : (e?.items ?? []));
    }).catch((err) => setError(err?.message ?? 'تعذّر تحميل المخازن أو الموظفين'));
  }, []);

  // Only the newest load may write; a slower earlier response must not
  // overwrite the list the user is now looking at.
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const res = await apiFetch<any>(`/stock-counts${status ? `?status=${status}` : ''}`);
    if (seq !== loadSeq.current) return;
    setRows(Array.isArray(res) ? res : (res?.items ?? []));
  }, [status]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل الجرد')); }, [load]);

  async function openDetail(id: number) {
    setDetail(await apiFetch<Detail>(`/stock-counts/${id}`));
    setApproveReason(''); setShowApprove(false);
  }

  async function createCount() {
    setError(''); setMessage('');
    try {
      await apiFetch('/stock-counts', {
        method: 'POST',
        body: {
          warehouseId: form.warehouseId, employeeId: form.employeeId,
          blindCount: form.blindCount, discrepancyThresholdPct: Number(form.threshold),
          notes: form.notes || null,
        },
      });
      setShowCreate(false);
      setForm({ warehouseId: 0, employeeId: 0, blindCount: false, threshold: '2', notes: '' });
      setMessage('تم إنشاء سند الجرد');
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر إنشاء الجرد'); }
  }

  async function saveLine(lineId: number, countedQty: string) {
    if (!detail) return;
    setError('');
    try {
      await apiFetch(`/stock-counts/${detail.header.stockCountId}/lines/${lineId}`, {
        method: 'PUT', body: { countedQty: Number(countedQty) },
      });
      await openDetail(detail.header.stockCountId);
    } catch (e: any) { setError(e?.message ?? 'تعذّر الحفظ'); }
  }

  async function approve() {
    if (!detail) return;
    setError('');
    try {
      await apiFetch(`/stock-counts/${detail.header.stockCountId}/approve`, {
        method: 'POST', body: { discrepancy_reason: approveReason || undefined },
      });
      setMessage('تم اعتماد الجرد'); setShowApprove(false);
      await openDetail(detail.header.stockCountId); await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الاعتماد'); }
  }

  const blindDraft = detail?.header.blindCount && detail.header.status === 1;
  const hasBigDiff = detail?.lines.some((l) => l.differenceQty != null && Math.abs(Number(l.differenceQty)) > 0.01);

  return (
    <AppShell title="سندات الجرد">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">الحالة</span>
            <select className="input" value={status} onChange={(e) => setStatus(Number(e.target.value))}>
              <option value={0}>الكل</option><option value={1}>مسودة</option><option value={2}>معتمد</option><option value={3}>ملغى</option>
            </select></label>
          {canManage && <button className="btn" onClick={() => setShowCreate(true)}>جرد جديد</button>}
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>رقم الجرد</th><th>المخزن</th><th>التاريخ</th><th>الحالة</th><th>السطور</th><th>الفرق</th>
          </tr></thead><tbody>
            {rows.map((r) => <tr key={r.stockCountId} className="cursor-pointer" onClick={() => openDetail(r.stockCountId)}>
              <td>{r.countNo}</td><td>{r.warehouseName}</td><td className="whitespace-nowrap">{formatDate(r.countDate)}</td>
              <td>{STATUS[r.status] ?? r.status}</td><td>{r.lineCount}</td><td className="font-num">{formatMoney(r.totalDifference)}</td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد سندات جرد</p>}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-3">
            <h2 className="font-bold">جرد جديد</h2>
            <label className="block"><span className="text-sm">المخزن</span>
              <select className="input w-full" value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: Number(e.target.value) })}>
                <option value={0}>— اختر —</option>{warehouses.map((w) => <option key={w.warehouseId ?? w.warehouse_id} value={w.warehouseId ?? w.warehouse_id}>{w.name}</option>)}
              </select></label>
            <label className="block"><span className="text-sm">الموظف المسؤول</span>
              <select className="input w-full" value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: Number(e.target.value) })}>
                <option value={0}>— اختر —</option>{employees.map((e) => <option key={e.employeeId ?? e.employee_id} value={e.employeeId ?? e.employee_id}>{e.name}</option>)}
              </select></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.blindCount} onChange={(e) => setForm({ ...form, blindCount: e.target.checked })} /> جرد أعمى (إخفاء الرصيد الدفتري)</label>
            <label className="block"><span className="text-sm">حد الفروقات (%)</span><input type="number" className="input w-full" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></label>
            <label className="block"><span className="text-sm">ملاحظات</span><input className="input w-full" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setShowCreate(false)}>إلغاء</button>
              <button className="btn" onClick={createCount}>حفظ</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-5xl space-y-3">
            <div className="flex justify-between items-center">
              <h2 className="font-bold">{detail.header.countNo} — {detail.header.warehouseName}</h2>
              <button className="btn" onClick={() => setDetail(null)}>إغلاق</button>
            </div>
            <p className="text-sm">الحالة: {STATUS[detail.header.status]} · التاريخ: {formatDate(detail.header.countDate)} · أعمى: {detail.header.blindCount ? 'نعم' : 'لا'} · المسؤول: {detail.header.employeeName}</p>
            <div className="overflow-x-auto">
              <table className="table w-full"><thead><tr>
                <th>الصنف</th><th>الوحدة</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th><th>القيمة</th>
              </tr></thead><tbody>
                {detail.lines.map((l) => <tr key={l.lineId}>
                  <td>{l.itemName}</td><td>{l.unitName}</td>
                  <td className="font-num">{blindDraft ? '—' : (l.expectedQty == null ? '—' : formatMoney(l.expectedQty))}</td>
                  <td className="font-num">
                    {detail.header.status === 1 && canManage ? (
                      <input className="input w-24" defaultValue={l.countedQty} onBlur={(e) => saveLine(l.lineId, e.target.value)} />
                    ) : formatMoney(l.countedQty)}
                  </td>
                  <td className="font-num">{blindDraft ? '—' : (l.differenceQty == null ? '—' : formatMoney(l.differenceQty))}</td>
                  <td className="font-num">{blindDraft ? '—' : (l.differenceValue == null ? '—' : formatMoney(l.differenceValue))}</td>
                </tr>)}
              </tbody></table>
            </div>
            {detail.header.status === 2 && detail.header.glJournalId && <p>القيد المحاسبي: #{detail.header.glJournalId}</p>}
            {detail.header.status === 1 && canManage && (
              <div className="flex justify-end">
                <button className="btn" onClick={() => setShowApprove(true)}>اعتماد</button>
              </div>
            )}
            {showApprove && (
              <div className="card p-3 space-y-2">
                <h3 className="font-bold">اعتماد سند الجرد</h3>
                {hasBigDiff && <label className="block"><span className="text-sm">سبب الفروقات المادية (إلزامي)</span><textarea className="input w-full" value={approveReason} onChange={(e) => setApproveReason(e.target.value)} /></label>}
                <button className="btn" onClick={approve}>تأكيد الاعتماد</button>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
