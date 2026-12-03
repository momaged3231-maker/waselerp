'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Budget = {
  budgetId: number; year: number; name: string; status: number;
  branchId: number; branchName?: string; createdByName?: string; approvedByName?: string;
  lines?: any[]; createdAt?: string;
};
type Line = { accountId: number; costCenterId: number | null; periodMonth: number; plannedAmount: number };

const STATUS: Record<number, string> = { 1: 'مسودة', 2: 'معتمدة', 3: 'مغلقة', 4: 'مستبدلة' };

export default function BudgetsPage() {
  const { can } = useSession();
  const canManage = can('accounting.manage');
  const canApprove = can('accounting.approve_budget');
  const canClose = can('accounting.close_budget');
  const [rows, setRows] = useState<Budget[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [centers, setCenters] = useState<any[]>([]);
  const [year, setYear] = useState('');
  const [status, setStatus] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<Budget | null>(null);
  const [report, setReport] = useState<any>(null);
  const [reportMonth, setReportMonth] = useState(String(new Date().getMonth() + 1));
  const [form, setForm] = useState({ year: String(new Date().getFullYear()), name: '', lines: [] as Line[] });

  useEffect(() => {
    Promise.all([apiFetch<any>('/accounting/accounts'), apiFetch<any>('/accounting/cost-centers')])
      .then(([a, c]) => {
        const list = Array.isArray(a) ? a : (a?.items ?? []);
        setAccounts(list.filter((x: any) => !x.isGroup && (x.accountType === 4 || x.accountType === 5 || Number(x.type) === 4 || Number(x.type) === 5)));
        setCenters(Array.isArray(c) ? c : (c?.items ?? []));
      }).catch((e) => setError(e?.message ?? 'تعذّر تحميل الحسابات أو مراكز التكلفة'));
  }, []);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (year) q.set('year', year);
    if (status) q.set('status', String(status));
    const res = await apiFetch<any>(`/accounting/budgets?${q.toString()}`);
    setRows(Array.isArray(res) ? res : (res?.items ?? []));
  }, [year, status]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل الموازنات')); }, [load]);

  async function openDetail(id: number) { setDetail(await apiFetch<Budget>(`/accounting/budgets/${id}`)); setError(''); setMessage(''); }

  async function createBudget() {
    setError('');
    if (!form.name.trim()) { setError('اسم الموازنة مطلوب'); return; }
    if (!form.lines.length) { setError('أضف بندًا واحدًا على الأقل'); return; }
    if (form.lines.some((l) => !l.accountId || l.periodMonth < 1 || l.periodMonth > 12 || Number(l.plannedAmount) < 0)) {
      setError('تحقق من بنود الموازنة'); return;
    }
    try {
      await apiFetch('/accounting/budgets', {
        method: 'POST',
        body: { year: Number(form.year), name: form.name, lines: form.lines },
      });
      setShowCreate(false); setForm({ year: String(new Date().getFullYear()), name: '', lines: [] });
      setMessage('تم إنشاء الموازنة'); await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الإنشاء'); }
  }

  async function action(path: string, body: any = {}) {
    if (!detail) return;
    setError('');
    try {
      await apiFetch(`/accounting/budgets/${detail.budgetId}/${path}`, { method: 'POST', body });
      setMessage('تمت العملية'); await openDetail(detail.budgetId); await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر إتمام العملية'); }
  }

  async function loadReport() {
    if (!detail) return;
    setReport(null);
    try {
      const res = await apiFetch<any>(`/accounting/reports/budget-vs-actual?budgetId=${detail.budgetId}&month=${reportMonth}`);
      setReport(res);
    } catch (e: any) { setError(e?.message ?? 'تعذّر تحميل التقرير'); }
  }

  async function exportCsv() {
    if (!detail) return;
    try {
      const res = await apiFetch<any>(`/accounting/reports/budget-vs-actual?budgetId=${detail.budgetId}&month=${reportMonth}&format=csv`);
      const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: res.mimeType }));
      const a = document.createElement('a'); a.href = url; a.download = res.fileName; a.click(); URL.revokeObjectURL(url);
    } catch (e: any) { setError(e?.message ?? 'تعذّر التصدير'); }
  }

  const reportRows: any[] = report?.items ?? (Array.isArray(report) ? report : []);

  return (
    <AppShell title="الموازنات">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">السنة</span><input className="input" value={year} onChange={(e) => setYear(e.target.value)} placeholder="الكل" /></label>
          <label className="block"><span className="text-sm">الحالة</span>
            <select className="input" value={status} onChange={(e) => setStatus(Number(e.target.value))}>
              <option value={0}>الكل</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
          {canManage && <button className="btn" onClick={() => setShowCreate(true)}>موازنة جديدة</button>}
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>السنة</th><th>الاسم</th><th>الحالة</th><th>أُنشئت بواسطة</th><th>اعتمدت بواسطة</th>
          </tr></thead><tbody>
            {rows.map((b) => <tr key={b.budgetId} className="cursor-pointer" onClick={() => openDetail(b.budgetId)}>
              <td>{b.year}</td><td>{b.name}</td><td>{STATUS[b.status] ?? b.status}</td>
              <td>{b.createdByName ?? '—'}</td><td>{b.approvedByName ?? '—'}</td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد موازنات</p>}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-4xl space-y-3">
            <h2 className="font-bold">موازنة جديدة</h2>
            <div className="flex flex-wrap gap-3">
              <label className="block"><span className="text-sm">السنة</span><input type="number" className="input" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} /></label>
              <label className="block flex-1"><span className="text-sm">الاسم</span><input className="input w-full" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="موازنة 2027" /></label>
            </div>
            <div className="overflow-x-auto">
              <table className="table w-full"><thead><tr><th>الحساب</th><th>مركز التكلفة</th><th>الشهر</th><th>المبلغ المخطط</th><th></th></tr></thead><tbody>
                {form.lines.map((l, i) => <tr key={i}>
                  <td><select className="input" value={l.accountId} onChange={(e) => { const a = [...form.lines]; a[i] = { ...l, accountId: Number(e.target.value) }; setForm({ ...form, lines: a }); }}>
                    <option value={0}>— اختر —</option>{accounts.map((a) => <option key={a.accountId ?? a.account_id} value={a.accountId ?? a.account_id}>{a.code} — {a.name}</option>)}
                  </select></td>
                  <td><select className="input" value={l.costCenterId ?? ''} onChange={(e) => { const a = [...form.lines]; a[i] = { ...l, costCenterId: e.target.value ? Number(e.target.value) : null }; setForm({ ...form, lines: a }); }}>
                    <option value="">—</option>{centers.map((c) => <option key={c.costCenterId ?? c.cost_center_id} value={c.costCenterId ?? c.cost_center_id}>{c.name}</option>)}
                  </select></td>
                  <td><input type="number" min={1} max={12} className="input w-20" value={l.periodMonth} onChange={(e) => { const a = [...form.lines]; a[i] = { ...l, periodMonth: Number(e.target.value) }; setForm({ ...form, lines: a }); }} /></td>
                  <td><input type="number" className="input" value={l.plannedAmount} onChange={(e) => { const a = [...form.lines]; a[i] = { ...l, plannedAmount: Number(e.target.value) }; setForm({ ...form, lines: a }); }} /></td>
                  <td><button className="btn" onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>حذف</button></td>
                </tr>)}
              </tbody></table>
            </div>
            <button className="btn" onClick={() => setForm({ ...form, lines: [...form.lines, { accountId: 0, costCenterId: null, periodMonth: new Date().getMonth() + 1, plannedAmount: 0 }] })}>+ سطر</button>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setShowCreate(false)}>إلغاء</button>
              <button className="btn" onClick={createBudget}>حفظ</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-5xl space-y-3">
            <div className="flex justify-between items-center">
              <h2 className="font-bold">{detail.name} — {detail.year} ({STATUS[detail.status]})</h2>
              <button className="btn" onClick={() => setDetail(null)}>إغلاق</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {detail.status === 1 && canManage && <button className="btn" onClick={() => action('approve')}>اعتماد</button>}
              {detail.status === 2 && canManage && <button className="btn" onClick={() => action('revise')}>مراجعة (Revise)</button>}
              {detail.status === 2 && canClose && <button className="btn" onClick={() => action('close')}>إغلاق</button>}
              <button className="btn" onClick={loadReport}>عرض Budget vs Actual</button>
            </div>
            <div className="overflow-x-auto">
              <table className="table w-full"><thead><tr><th>الحساب</th><th>الشهر</th><th>المخطط</th></tr></thead><tbody>
                {(detail.lines ?? []).map((l: any, i: number) => <tr key={i}>
                  <td>{l.accountCode ?? l.accountId}</td><td>{l.periodMonth}</td><td className="font-num">{formatMoney(l.plannedAmount)}</td>
                </tr>)}
              </tbody></table>
            </div>
            {report && (
              <div className="card p-3 space-y-2">
                <div className="flex flex-wrap gap-2 items-end">
                  <label className="block"><span className="text-sm">الشهر</span><input type="number" min={1} max={12} className="input w-24" value={reportMonth} onChange={(e) => setReportMonth(e.target.value)} /></label>
                  <button className="btn" onClick={loadReport}>تحديث</button>
                  <button className="btn" onClick={exportCsv}>تصدير CSV</button>
                </div>
                <div className="overflow-x-auto">
                  <table className="table w-full"><thead><tr><th>الحساب</th><th>المخطط</th><th>الفعلي</th><th>الفرق</th><th>%</th></tr></thead><tbody>
                    {reportRows.map((r: any, i: number) => <tr key={i}>
                      <td>{r.accountCode ?? r.account_id ?? r.accountId}</td><td className="font-num">{formatMoney(r.planned)}</td>
                      <td className="font-num">{formatMoney(r.actual)}</td><td className="font-num">{formatMoney(r.variance)}</td>
                      <td>{r.pct ?? '—'}</td>
                    </tr>)}
                  </tbody></table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
