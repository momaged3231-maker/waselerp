'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';
import EntityCombobox from '@/components/forms/EntityCombobox';

type Supplier = { partyId: number; name: string };
type Claim = {
  claim_id: number; claim_no: string; party_id: number; partyName: string;
  claim_type: number; claim_amount: number; status: number; created_at: string;
  notes?: string; receiptNo?: string;
};

const CLAIM_TYPES: Record<number, string> = { 1: 'تالف', 2: 'نقص كمية', 3: 'فرق سعر', 4: 'مرتجع', 5: 'خصم', 6: 'أخرى' };
const CLAIM_STATUS: Record<number, string> = { 1: 'مفتوحة', 2: 'مُسوّاة', 3: 'ملغاة' };

export default function ClaimsPage() {
  const { can } = useSession();
  const canManage = can('purchases.manage') || can('purchases.approve_payment');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [status, setStatus] = useState(0);
  const [partyId, setPartyId] = useState(0);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState({ partyId: 0, claimType: 1, amount: '', notes: '', receiptId: '' });

  useEffect(() => {
    apiFetch<Supplier[] | { items: Supplier[] }>('/parties?type=2&pageSize=500')
      .then((r) => setSuppliers(Array.isArray(r) ? r : (r?.items ?? [])))
      .catch((e: any) => setError(e?.message ?? 'تعذّر تحميل الموردين — يمكنك كتابة الاسم يدويًا'));
  }, []);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (status) q.set('status', String(status));
    if (partyId) q.set('partyId', String(partyId));
    setClaims(await apiFetch<Claim[]>(`/purchases/claims?${q.toString()}`));
  }, [status, partyId]);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل المطالبات')); }, [load]);

  async function createClaim() {
    setError(''); setMessage('');
    if (!form.partyId) { setError('اكتب اسم المورد أو اختر من الترشيحات'); return; }
    if (!(Number(form.amount) > 0)) { setError('المبلغ يجب أن يكون أكبر من صفر'); return; }
    try {
      await apiFetch('/purchases/claims', {
        method: 'POST',
        body: {
          partyId: form.partyId, claimType: form.claimType,
          claimAmount: Number(form.amount), notes: form.notes || null,
          receiptId: form.receiptId ? Number(form.receiptId) : null,
        },
      });
      setShowCreate(false);
      setForm({ partyId: 0, claimType: 1, amount: '', notes: '', receiptId: '' });
      setMessage('تم إنشاء المطالبة');
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر إنشاء المطالبة'); }
  }

  async function settle(id: number, mode: string) {
    setError(''); setMessage('');
    try {
      await apiFetch(`/purchases/claims/${id}/settle`, { method: 'POST', body: { mode } });
      setMessage('تمت التسوية');
      const d = await apiFetch(`/purchases/claims/${id}`);
      setDetail(d);
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر التسوية'); }
  }

  async function cancel(id: number) {
    setError(''); setMessage('');
    try {
      await apiFetch(`/purchases/claims/${id}/cancel`, { method: 'POST', body: { reason: 'إلغاء' } });
      setMessage('تم الإلغاء');
      setDetail(null);
      await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الإلغاء'); }
  }

  return (
    <AppShell title="مطالبات الموردين">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 flex flex-wrap gap-3 items-end">
          <label className="block"><span className="text-sm">الحالة</span>
            <select className="input" value={status} onChange={(e) => setStatus(Number(e.target.value))}>
              <option value={0}>الكل</option><option value={1}>مفتوحة</option><option value={2}>مُسوّاة</option><option value={3}>ملغاة</option>
            </select></label>
          <label className="block"><span className="text-sm">المورد</span>
            <select className="input" value={partyId} onChange={(e) => setPartyId(Number(e.target.value))}>
              <option value={0}>الكل</option>{suppliers.map((s) => <option key={s.partyId} value={s.partyId}>{s.name}</option>)}
            </select></label>
          {canManage && <button className="btn" onClick={() => setShowCreate(true)}>مطالبة جديدة</button>}
        </div>
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>رقم المطالبة</th><th>المورد</th><th>النوع</th><th>القيمة</th><th>الحالة</th><th>التاريخ</th>
          </tr></thead><tbody>
            {claims.map((c) => <tr key={c.claim_id} className="cursor-pointer" onClick={() => apiFetch(`/purchases/claims/${c.claim_id}`).then(setDetail).catch((e:any)=>setError(e?.message))}>
              <td>{c.claim_no}</td><td>{c.partyName}</td><td>{CLAIM_TYPES[c.claim_type] ?? c.claim_type}</td>
              <td className="font-num">{formatMoney(c.claim_amount)}</td><td>{CLAIM_STATUS[c.status] ?? c.status}</td>
              <td className="whitespace-nowrap">{c.created_at?.slice(0,10)}</td>
            </tr>)}
          </tbody></table>
          {claims.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد مطالبات</p>}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-lg space-y-3">
            <h2 className="font-bold">مطالبة جديدة</h2>
            <div className="block"><span className="text-sm">المورد (اكتب ليظهر الترشيح)</span>
              <div className="mt-1"><EntityCombobox kind="parties" partyType={2} testid="cl-supplier"
                rows={suppliers} value={form.partyId} onChange={(id) => setForm((f) => ({ ...f, partyId: id }))} /></div>
            </div>
            <label className="block"><span className="text-sm">نوع المطالبة</span>
              <select className="input w-full" value={form.claimType} onChange={(e) => setForm({ ...form, claimType: Number(e.target.value) })}>
                {Object.entries(CLAIM_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            <label className="block"><span className="text-sm">المبلغ</span><input type="number" className="input w-full" data-testid="cl-amount" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
            <label className="block"><span className="text-sm">ملاحظات</span><input className="input w-full" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setShowCreate(false)}>إلغاء</button>
              <button className="btn" data-testid="cl-save" onClick={() => void createClaim()}>حفظ</button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-2xl space-y-3">
            <div className="flex justify-between items-center">
              <h2 className="font-bold">{detail.claim_no}</h2>
              <button className="btn" onClick={() => setDetail(null)}>إغلاق</button>
            </div>
            <p>المورد: {detail.partyName} · القيمة: {formatMoney(detail.claim_amount)} · الحالة: {CLAIM_STATUS[detail.status]}</p>
            {detail.notes && <p className="text-sm">ملاحظات: {detail.notes}</p>}
            {detail.status === 1 && canManage && (
              <div className="flex gap-2">
                <button className="btn" onClick={() => settle(detail.claim_id, 'replacement')}>تسوية (استبدال)</button>
                <button className="btn" onClick={() => settle(detail.claim_id, 'cn')}>تسوية (CN)</button>
                <button className="btn" onClick={() => settle(detail.claim_id, 'cash')}>تسوية (نقدًا)</button>
                <button className="btn" onClick={() => cancel(detail.claim_id)}>إلغاء</button>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
