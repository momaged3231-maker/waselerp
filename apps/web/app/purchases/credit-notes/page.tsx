'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Supplier = { partyId: number; name: string };
type Cn = {
  credit_note_id: number; credit_note_no: string; party_id: number; partyName: string;
  original_invoice_id: number; originalInvoiceNo: string;
  cn_date: string; subtotal: number; tax_amount: number; status: number;
};

const CN_STATUS: Record<number, string> = { 2: 'مرحّل', 3: 'ملغى' };

export default function CreditNotesPage() {
  const { can } = useSession();
  const canManage = can('purchases.approve_payment');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [notes, setNotes] = useState<Cn[]>([]);
  const [partyId, setPartyId] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState({ partyId: 0, originalInvoiceId: 0, subtotal: '', taxAmount: '0', reason: '', cnDate: new Date().toISOString().slice(0, 10) });

  useEffect(() => {
    apiFetch<Supplier[] | { items: Supplier[] }>('/parties?type=2&pageSize=500')
      .then((r) => setSuppliers(Array.isArray(r) ? r : (r?.items ?? [])))
      .catch(() => {});
  }, []);

  const loadInvoices = async (pid: number) => {
    if (!pid) { setInvoices([]); return; }
    const res = await apiFetch<any>(`/invoices?partyId=${pid}&invoiceType=2&pageSize=200`);
    setInvoices(Array.isArray(res) ? res : (res?.items ?? []));
  };

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (partyId) q.set('partyId', String(partyId));
    setNotes(await apiFetch<Cn[]>(`/purchases/credit-notes?${q.toString()}`));
  }, [partyId]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل الإشعارات')); }, [load]);

  async function createCn() {
    setError(''); setMessage('');
    try {
      await apiFetch('/purchases/credit-notes', {
        method: 'POST',
        body: {
          partyId: form.partyId, originalInvoiceId: form.originalInvoiceId,
          subtotal: Number(form.subtotal), taxAmount: Number(form.taxAmount),
          reason: form.reason, cnDate: form.cnDate,
        },
      });
      setShowCreate(false);
      setForm({ partyId: 0, originalInvoiceId: 0, subtotal: '', taxAmount: '0', reason: '', cnDate: new Date().toISOString().slice(0, 10) });
      setMessage('تم إصدار الإشعار الدائن');
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر إصدار الإشعار'); }
  }

  async function cancel(id: number) {
    const reason = prompt('سبب الإلغاء') || '';
    if (!reason) return;
    setError(''); setMessage('');
    try {
      await apiFetch(`/purchases/credit-notes/${id}/cancel`, { method: 'POST', body: { cancelReason: reason } });
      setMessage('تم إلغاء الإشعار');
      setDetail(null);
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الإلغاء'); }
  }

  return (
    <AppShell title="إشعارات دائنة للموردين">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">المورد</span>
            <select className="input" value={partyId} onChange={(e) => { setPartyId(Number(e.target.value)); loadInvoices(Number(e.target.value)); }}>
              <option value={0}>الكل</option>{suppliers.map((s) => <option key={s.partyId} value={s.partyId}>{s.name}</option>)}
            </select></label>
          {canManage && <button className="btn" onClick={() => { setShowCreate(true); loadInvoices(partyId); }}>إشعار دائن جديد</button>}
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>رقم الإشعار</th><th>المورد</th><th>الفاتورة الأصلية</th><th>التاريخ</th><th>المبلغ</th><th>الضريبة</th><th>الحالة</th>
          </tr></thead><tbody>
            {notes.map((n) => <tr key={n.credit_note_id} className="cursor-pointer" onClick={() => apiFetch(`/purchases/credit-notes/${n.credit_note_id}`).then(setDetail).catch((e:any)=>setError(e?.message))}>
              <td>{n.credit_note_no}</td><td>{n.partyName}</td><td>{n.originalInvoiceNo}</td>
              <td className="whitespace-nowrap">{n.cn_date}</td><td className="font-num">{formatMoney(n.subtotal + n.tax_amount)}</td>
              <td className="font-num">{formatMoney(n.tax_amount)}</td><td>{CN_STATUS[n.status] ?? n.status}</td>
            </tr>)}
          </tbody></table>
          {notes.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد إشعارات</p>}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-3">
            <h2 className="font-bold">إشعار دائن مورد</h2>
            <label className="block"><span className="text-sm">المورد</span>
              <select className="input w-full" value={form.partyId} onChange={(e) => { setForm({ ...form, partyId: Number(e.target.value), originalInvoiceId: 0 }); loadInvoices(Number(e.target.value)); }}>
                <option value={0}>— اختر —</option>{suppliers.map((s) => <option key={s.partyId} value={s.partyId}>{s.name}</option>)}
              </select></label>
            <label className="block"><span className="text-sm">الفاتورة الأصلية</span>
              <select className="input w-full" value={form.originalInvoiceId} onChange={(e) => setForm({ ...form, originalInvoiceId: Number(e.target.value) })}>
                <option value={0}>— اختر —</option>{invoices.map((i) => <option key={i.invoice_id} value={i.invoice_id}>{i.invoice_no} — {formatMoney(i.total_amount)}</option>)}
              </select></label>
            <label className="block"><span className="text-sm">المبلغ (قبل ضريبة)</span><input type="number" className="input w-full" value={form.subtotal} onChange={(e) => setForm({ ...form, subtotal: e.target.value })} /></label>
            <label className="block"><span className="text-sm">الضريبة</span><input type="number" className="input w-full" value={form.taxAmount} onChange={(e) => setForm({ ...form, taxAmount: e.target.value })} /></label>
            <label className="block"><span className="text-sm">التاريخ</span><input type="date" className="input w-full" value={form.cnDate} onChange={(e) => setForm({ ...form, cnDate: e.target.value })} /></label>
            <label className="block"><span className="text-sm">السبب (إلزامي)</span><input className="input w-full" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setShowCreate(false)}>إلغاء</button>
              <button className="btn" onClick={createCn}>حفظ</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-2xl space-y-3">
            <div className="flex justify-between items-center">
              <h2 className="font-bold">{detail.credit_note_no}</h2>
              <button className="btn" onClick={() => setDetail(null)}>إغلاق</button>
            </div>
            <p>المورد: {detail.partyName} · الفاتورة: {detail.originalInvoiceNo} · المبلغ: {formatMoney(detail.subtotal + detail.tax_amount)}</p>
            <p className="text-sm">السبب: {detail.reason}</p>
            {detail.status !== 3 && canManage && <button className="btn" onClick={() => cancel(detail.credit_note_id)}>إلغاء</button>}
          </div>
        </div>
      )}
    </AppShell>
  );
}
