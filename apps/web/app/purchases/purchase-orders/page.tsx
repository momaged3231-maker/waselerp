'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';
import { NewPurchaseOrderModal, NewReceiptModal } from '@/components/purchases/PurchaseForms';

type Po = { orderId: number; orderNo: string; status: number; partyName: string; totalAmount: number; createdAt: string };

const STATUS: Record<number, string> = { 1: 'مسودة', 2: 'مؤكد', 3: 'تم جزئيًا', 4: 'تم التسليم', 5: 'ملغى' };

export default function PurchaseOrdersPage() {
  const { can } = useSession();
  const [orders, setOrders] = useState<Po[]>([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState<any>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<Po[] | { items: Po[] }>('/orders?type=2&limit=200');
    setOrders(Array.isArray(res) ? res : (res?.items ?? []));
  }, []);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل أوامر الشراء')); }, [load]);

  async function confirm(id: number) {
    setError(''); setMessage('');
    try { await apiFetch(`/orders/${id}/status`, { method: 'POST', body: { status: 2 } }); setMessage('تم تأكيد الأمر'); await load(); }
    catch (e: any) { setError(e?.message ?? 'تعذّر التأكيد'); }
  }

  async function convert(id: number) {
    setError(''); setMessage('');
    try { await apiFetch(`/orders/${id}/convert`, { method: 'POST', body: { paymentType: 2 } }); setMessage('تم تحويل الأمر إلى فاتورة'); await load(); }
    catch (e: any) { setError(e?.message ?? 'تعذّر التحويل'); }
  }

  return (
    <AppShell title="أوامر الشراء">
      <div className="space-y-4">
        <div className="flex justify-between items-center">
          <p className="text-sm text-slate-500">أنشئ أمر شراء، أكّده، ثم استلم البضاعة أو حوّله لفاتورة.</p>
          <button className="btn-primary" data-testid="new-po" onClick={() => setCreating(true)}>+ أمر شراء جديد</button>
        </div>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>رقم الأمر</th><th>المورد</th><th>الحالة</th><th>القيمة</th><th>إجراءات</th>
          </tr></thead><tbody>
            {orders.map((o) => <tr key={o.orderId}>
              <td>{o.orderNo}</td><td>{o.partyName}</td><td>{STATUS[o.status] ?? o.status}</td>
              <td className="font-num">{formatMoney(o.totalAmount)}</td>
              <td className="flex gap-2">
                {o.status === 1 && <button className="btn" onClick={() => confirm(o.orderId)}>تأكيد</button>}
                {(o.status === 2 || o.status === 3) && <button className="btn-soft" data-testid={`grn-open-${o.orderId}`} onClick={() => setReceiving(o)}>استلام</button>}
                {(o.status === 2 || o.status === 3) && <button className="btn" onClick={() => convert(o.orderId)}>تحويل لفاتورة</button>}
              </td>
            </tr>)}
          </tbody></table>
          {orders.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد أوامر شراء</p>}
        </div>
      </div>
      {creating && <NewPurchaseOrderModal onClose={() => setCreating(false)} onDone={() => { load(); setMessage('تم إنشاء أمر الشراء'); }} />}
      {receiving && <NewReceiptModal order={receiving} onClose={() => setReceiving(null)} onDone={() => { load(); setMessage('تم تسجيل الاستلام'); }} />}
    </AppShell>
  );
}
