'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Party = { partyId: number; name: string };
type CashAccount = { cashAccountId: number; name: string; type: number; glAccountCode?: string };
type Advance = {
  advanceId: number; advanceNo: string; advanceDate: string;
  amount: number; appliedAmount: number; remainingAmount: number;
  status: number; partyId: number; partyName: string;
  cashAccountId: number; cashAccountName: string; notes?: string;
};

const STATUS: Record<number, string> = { 1: 'مفتوحة', 2: 'مطبَّقة', 3: 'مستردة', 4: 'ملغاة' };

export default function CustomerAdvancesPage() {
  const { can } = useSession();
  const canManage = can('sales.manage');
  const [parties, setParties] = useState<Party[]>([]);
  const [accounts, setAccounts] = useState<CashAccount[]>([]);
  const [rows, setRows] = useState<Advance[]>([]);
  const [partyId, setPartyId] = useState(0);
  const [status, setStatus] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [form, setForm] = useState({ partyId: 0, amount: '', cashAccountId: 0, advanceDate: new Date().toISOString().slice(0, 10), notes: '' });
  const [partyText, setPartyText] = useState('');
  const [confirmNewParty, setConfirmNewParty] = useState(false);
  const [advToast, setAdvToast] = useState('');
  const [applyForm, setApplyForm] = useState({ invoiceId: 0, amount: '' });

  useEffect(() => {
    const loadSafe = async (url: string) => { try { return await apiFetch<any>(url); } catch { return null; } };
    Promise.all([loadSafe('/parties?type=1&pageSize=500'), loadSafe('/treasury/accounts')]).then(([p, a]) => {
      setParties(Array.isArray(p) ? p : (p?.items ?? []));
      const list = Array.isArray(a) ? a : (a?.items ?? []);
      setAccounts(list);
      setForm((f) => f.cashAccountId ? f : { ...f, cashAccountId: Number(list[0]?.cashAccountId ?? 0) });
    });
  }, []);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (partyId) q.set('partyId', String(partyId));
    if (status) q.set('status', String(status));
    const res = await apiFetch<any>(`/sales/customer-advances?${q.toString()}`);
    setRows(Array.isArray(res) ? res : (res?.items ?? []));
  }, [partyId, status]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل الدفعات')); }, [load]);

  async function openDetail(id: number) {
    try {
      const d = await apiFetch<any>(`/sales/customer-advances/${id}`);
      setDetail(d);
      const inv = await apiFetch<any>(`/sales/invoices?partyId=${d.partyId}&pageSize=200`);
      const list = Array.isArray(inv) ? inv : (inv?.items ?? []);
      setInvoices(list.filter((x: any) => Number(x.paidAmount) < Number(x.totalAmount) && Number(x.invoiceType) === 1));
      const maxApply = Math.min(Number(d.remainingAmount), 0);
      setApplyForm({ invoiceId: 0, amount: '' });
      void maxApply;
    } catch (e: any) { setError(e?.message ?? 'تعذّر تحميل التفاصيل'); }
  }

  async function createAdvance(opts?: { party?: boolean }) {
    setError(''); setMessage('');
    const allowParty = opts?.party ?? confirmNewParty;
    if (!form.partyId && !partyText.trim()) { setError('اكتب اسم العميل أو اختر من الترشيحات'); return; }
    if (!(Number(form.amount) > 0)) { setError('المبلغ يجب أن يكون أكبر من صفر'); return; }
    if (!form.partyId && !allowParty) { setConfirmNewParty(true); return; }
    try {
      let partyId = form.partyId;
      if (!partyId) {
        const created = await apiFetch<any>('/parties', { method: 'POST', body: { name: partyText.trim(), partyType: 1 } });
        partyId = Number(created.partyId);
      }
      await apiFetch('/sales/customer-advances', {
        method: 'POST',
        body: {
          partyId, amount: Number(form.amount),
          cashAccountId: form.cashAccountId, advanceDate: form.advanceDate,
          notes: form.notes || null,
        },
      });
      setShowCreate(false);
      setPartyText(''); setConfirmNewParty(false);
      setForm({ partyId: 0, amount: '', cashAccountId: 0, advanceDate: new Date().toISOString().slice(0, 10), notes: '' });
      setMessage('تم تسجيل الدفعة المقدمة');
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر تسجيل الدفعة'); }
  }

  async function applyAdvance() {
    setError(''); setMessage('');
    if (!detail || !applyForm.invoiceId) { setError('اختر الفاتورة أولًا'); return; }
    const inv = invoices.find((x) => Number(x.invoiceId) === Number(applyForm.invoiceId));
    const cap = Math.min(Number(detail.remainingAmount), Number(inv?.totalAmount ?? 0) - Number(inv?.paidAmount ?? 0));
    if (!(Number(applyForm.amount) > 0) || Number(applyForm.amount) > cap) {
      setError(`المبلغ يجب أن يكون بين 0 و ${cap}`);
      return;
    }
    try {
      await apiFetch(`/sales/customer-advances/${detail.advanceId}/apply`, {
        method: 'POST', body: { invoiceId: applyForm.invoiceId, amount: Number(applyForm.amount) },
      });
      setMessage('تم تطبيق الدفعة على الفاتورة');
      await openDetail(detail.advanceId);
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر التطبيق'); }
  }

  return (
    <AppShell title="دفعات مقدمة من العملاء">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">العميل</span>
            <select className="input" value={partyId} onChange={(e) => setPartyId(Number(e.target.value))}>
              <option value={0}>الكل</option>{parties.map((p) => <option key={p.partyId} value={p.partyId}>{p.name}</option>)}
            </select></label>
          <label className="block"><span className="text-sm">الحالة</span>
            <select className="input" value={status} onChange={(e) => setStatus(Number(e.target.value))}>
              <option value={0}>الكل</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
          {canManage && <button className="btn" onClick={() => setShowCreate(true)}>دفعة جديدة</button>}
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>رقم الدفعة</th><th>العميل</th><th>التاريخ</th><th>القيمة</th><th>المطبَّق</th><th>المتبقي</th><th>الحالة</th><th>إجراءات</th>
          </tr></thead><tbody>
            {rows.map((r) => <tr key={r.advanceId}>
              <td>{r.advanceNo}</td><td>{r.partyName}</td><td className="whitespace-nowrap">{formatDate(r.advanceDate)}</td>
              <td className="font-num">{formatMoney(r.amount)}</td><td className="font-num">{formatMoney(r.appliedAmount)}</td>
              <td className="font-num">{formatMoney(r.remainingAmount)}</td><td>{STATUS[r.status] ?? r.status}</td>
              <td><button className="btn" onClick={() => openDetail(r.advanceId)}>عرض</button></td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد دفعات مقدمة</p>}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-3">
            <h2 className="font-bold">دفعة مقدمة جديدة</h2>
            <div className="relative"><label className="block"><span className="text-sm">العميل (اكتب ليظهر الترشيح)</span>
              <input className="input w-full" data-testid="adv-party-input" value={partyText}
                onChange={(e) => { setPartyText(e.target.value); setForm({ ...form, partyId: 0 }); setConfirmNewParty(false); }}
                placeholder="ابدأ بكتابة حرف…" />
            </label>
              {partyText.trim() && !form.partyId && parties.filter((p) => String(p.name).includes(partyText.trim())).slice(0, 6).length > 0 && (
                <div className="absolute z-10 w-full bg-white border border-slate-200 rounded-lg shadow-lg" data-testid="adv-party-suggestions">
                  {parties.filter((p) => String(p.name).includes(partyText.trim())).slice(0, 6).map((p) => (
                    <button type="button" key={p.partyId} className="block w-full text-right px-3 py-2 text-sm hover:bg-slate-50" data-testid={`adv-party-option-${p.partyId}`}
                      onClick={() => { setForm({ ...form, partyId: Number(p.partyId) }); setPartyText(String(p.name)); }}>{p.name}</button>
                  ))}
                </div>
              )}
            </div>
            <label className="block"><span className="text-sm">المبلغ</span><input type="number" className="input w-full" data-testid="adv-amount" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
            <label className="block"><span className="text-sm">حساب الخزينة/البنك</span>
              <select className="input w-full" value={form.cashAccountId} onChange={(e) => setForm({ ...form, cashAccountId: Number(e.target.value) })}>
                <option value={0}>— اختر —</option>{accounts.map((a) => <option key={a.cashAccountId} value={a.cashAccountId}>{a.name}{a.glAccountCode ? ` (${a.glAccountCode})` : ''}</option>)}
              </select></label>
            <label className="block"><span className="text-sm">التاريخ</span><input type="date" className="input w-full" value={form.advanceDate} onChange={(e) => setForm({ ...form, advanceDate: e.target.value })} /></label>
            <label className="block"><span className="text-sm">ملاحظات</span><input className="input w-full" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            {confirmNewParty && <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="adv-new-party-confirm">
              العميل «{partyText}» غير موجود — هل تضيفه للعملاء وتحفظ الدفعة؟
              <div className="flex gap-2 mt-2">
                <button className="btn" data-testid="adv-new-party-yes" onClick={() => { setConfirmNewParty(false); void createAdvance({ party: true }); }}>نعم</button>
                <button className="btn-soft" onClick={() => setConfirmNewParty(false)}>إلغاء</button>
              </div></div>}
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setShowCreate(false)}>إلغاء</button>
              <button className="btn" data-testid="adv-save" onClick={() => void createAdvance()}>حفظ</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-3xl space-y-3">
            <div className="flex justify-between"><h2 className="font-bold">{detail.advanceNo}</h2><button className="btn" onClick={() => setDetail(null)}>إغلاق</button></div>
            <p>العميل: {detail.partyName} · القيمة: {formatMoney(detail.amount)} · المطبَّق: {formatMoney(detail.appliedAmount)} · المتبقي: {formatMoney(detail.remainingAmount)}</p>
            <h3 className="font-bold">التطبيقات</h3>
            <table className="table w-full"><thead><tr><th>الفاتورة</th><th>التاريخ</th><th>المبلغ</th></tr></thead><tbody>
              {(detail.applications ?? []).map((a: any) => <tr key={a.applicationId}><td>{a.invoiceNo}</td><td>{formatDate(a.invoiceDate)}</td><td className="font-num">{formatMoney(a.amount)}</td></tr>)}
            </tbody></table>
            {detail.status === 1 && canManage && detail.remainingAmount > 0 && (
              <div className="card p-3 space-y-2">
                <h3 className="font-bold">تطبيق على فاتورة</h3>
                <select className="input w-full" value={applyForm.invoiceId} onChange={(e) => setApplyForm({ ...applyForm, invoiceId: Number(e.target.value) })}>
                  <option value={0}>— اختر فاتورة مفتوحة —</option>
                  {invoices.map((i) => <option key={i.invoiceId} value={i.invoiceId}>{i.invoiceNo} — المتبقي {formatMoney(Number(i.totalAmount) - Number(i.paidAmount))}</option>)}
                </select>
                <input type="number" className="input w-full" placeholder="المبلغ" value={applyForm.amount} onChange={(e) => setApplyForm({ ...applyForm, amount: e.target.value })} />
                <button className="btn" onClick={applyAdvance}>تأكيد التطبيق</button>
              </div>
            )}
            {detail.logs?.length > 0 && <div className="text-sm opacity-70">آخر حدث: {detail.logs[0].action}</div>}
          </div>
        </div>
      )}
    </AppShell>
  );
}
