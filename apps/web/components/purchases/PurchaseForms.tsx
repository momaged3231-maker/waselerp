'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { apiFetch } from '@/lib/api';
import { useSession } from '@/lib/session';

type Party = { partyId: number; name: string };
type Item = { itemId: number; name: string; code: string; baseUnitId?: number; costPrice?: number };
type Warehouse = { warehouseId: number; name: string };
type Line = { itemId: number; unitId: number; quantity: number; unitPrice: number; taxPct: number };
type OrderLine = { lineId: number; itemId: number; itemName?: string; quantity: number; deliveredQty: number; unitPrice: number };

const norm = <T,>(r: any): T[] => (Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])) as T[];

function usePurchaseData() {
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([
      apiFetch<any>('/parties?type=2&pageSize=500'),
      apiFetch<any>('/items?pageSize=500'),
      apiFetch<any>('/catalog/warehouses'),
    ]).then(([p, i, w]) => {
      setParties(norm<Party>(p)); setItems(norm<Item>(i)); setWarehouses(norm<Warehouse>(w));
    }).catch((e: any) => setError(e?.message ?? 'تعذّر تحميل البيانات الأساسية'));
  }, []);
  return { parties, items, warehouses, error };
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-2xl p-5 max-h-[90vh] overflow-y-auto" data-testid="purchase-modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-extrabold">{title}</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function NewPurchaseOrderModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { parties, items, warehouses, error: loadError } = usePurchaseData();
  const [partyId, setPartyId] = useState(0);
  const [warehouseId, setWarehouseId] = useState(0);
  const [orderDate, setOrderDate] = useState('');
  const [lines, setLines] = useState<Line[]>([{ itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setError('');
    if (!partyId) { setError('اختر المورد'); return; }
    if (!lines.length || lines.some((l) => !l.itemId || !(l.quantity > 0))) { setError('أضف صنفًا بكمية صحيحة'); return; }
    setSaving(true);
    try {
      await apiFetch('/orders', { method: 'POST', body: {
        orderType: 2, partyId, warehouseId: warehouseId || undefined,
        orderDate: orderDate || undefined,
        lines: lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId || 1, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxPct: Number(l.taxPct) })),
      } });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر حفظ أمر الشراء'); }
    finally { setSaving(false); }
  }

  const patch = (i: number, k: keyof Line, v: any) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, [k]: v } : l));

  return (
    <Modal title="أمر شراء جديد" onClose={onClose}>
      {loadError && <p className="text-sm text-rose-600 mb-2">{loadError}</p>}
      <div className="grid sm:grid-cols-3 gap-3 mb-4">
        <label className="text-sm">المورد
          <select className="input w-full mt-1" data-testid="po-supplier" value={partyId} onChange={(e) => setPartyId(Number(e.target.value))}>
            <option value={0}>—</option>
            {parties.map((p) => <option key={p.partyId} value={p.partyId}>{p.name}</option>)}
          </select>
        </label>
        <label className="text-sm">المخزن
          <select className="input w-full mt-1" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
            <option value={0}>الافتراضي</option>
            {warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}
          </select>
        </label>
        <label className="text-sm">التاريخ
          <input className="input w-full mt-1" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </label>
      </div>
      <div className="table-wrap"><table className="table w-full">
        <thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الشراء</th><th>ضريبة %</th><th></th></tr></thead>
        <tbody>
          {lines.map((l, i) => <tr key={i}>
            <td><select className="input py-1 text-xs w-full" data-testid={`po-item-${i}`} value={l.itemId}
              onChange={(e) => { const it = items.find((x) => x.itemId === Number(e.target.value)); patch(i, 'itemId', Number(e.target.value)); if (it) { patch(i, 'unitId', it.baseUnitId ?? 1); patch(i, 'unitPrice', Number(it.costPrice ?? 0)); } }}>
              <option value={0}>—</option>{items.map((it) => <option key={it.itemId} value={it.itemId}>{it.name} ({it.code})</option>)}
            </select></td>
            <td><input className="input py-1 text-xs w-24" type="number" min="0.001" step="0.001" value={l.quantity} onChange={(e) => patch(i, 'quantity', Number(e.target.value))} /></td>
            <td><input className="input py-1 text-xs w-28" type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => patch(i, 'unitPrice', Number(e.target.value))} /></td>
            <td><input className="input py-1 text-xs w-20" type="number" min="0" step="0.01" value={l.taxPct} onChange={(e) => patch(i, 'taxPct', Number(e.target.value))} /></td>
            <td><button className="text-rose-600 text-xs" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>حذف</button></td>
          </tr>)}
        </tbody>
      </table></div>
      <button className="btn-soft mt-3 text-xs" data-testid="po-add-line" onClick={() => setLines((ls) => [...ls, { itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }])}>+ سطر</button>
      {error && <p className="text-sm text-rose-600 mt-3" data-testid="po-error">{error}</p>}
      <div className="flex gap-2 mt-4">
        <button className="btn-primary" data-testid="po-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'حفظ الأمر'}</button>
        <button className="btn-soft" onClick={onClose}>إلغاء</button>
      </div>
    </Modal>
  );
}

export function NewReceiptModal({ order, onClose, onDone }: { order: any; onClose: () => void; onDone: () => void }) {
  const { session } = useSession();
  const user = session?.user;
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    apiFetch<any>(`/orders/${order.orderId}`).then((d) => {
      setLines((d.lines ?? []).map((l: any) => ({
        lineId: Number(l.lineId), itemId: Number(l.itemId), itemName: l.itemName,
        quantity: Number(l.quantity), deliveredQty: Number(l.deliveredQty ?? 0), unitPrice: Number(l.unitPrice),
      })));
    }).catch((e: any) => setError(e?.message ?? 'تعذّر تحميل سطور الأمر'));
  }, [order.orderId]);
  async function save() {
    setError('');
    if (!lines.length || lines.some((l) => !(l.quantity > 0))) { setError('أدخل كميات مستلمة صحيحة'); return; }
    setSaving(true);
    try {
      await apiFetch('/purchases/receipts', { method: 'POST', body: {
        orderId: order.orderId, warehouseId: Number(order.warehouseId) || undefined,
        receivedBy: Number(user?.userId ?? 1), inspectedBy: Number(user?.userId ?? 1),
        lines: lines.map((l) => ({ orderLineId: l.lineId, acceptedQty: Number(l.quantity), unitCost: Number(l.unitPrice) })),
      } });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر تسجيل الاستلام'); }
    finally { setSaving(false); }
  }
  return (
    <Modal title={`استلام أمر الشراء ${order.orderNo}`} onClose={onClose}>
      <div className="table-wrap"><table className="table w-full">
        <thead><tr><th>الصنف</th><th>المطلوب</th><th>المستلم سابقًا</th><th>الكمية المستلمة</th><th>سعر التكلفة</th></tr></thead>
        <tbody>{lines.map((l, i) => <tr key={l.lineId}>
          <td>{l.itemName ?? l.itemId}</td><td>{l.quantity}</td><td>{l.deliveredQty}</td>
          <td><input className="input py-1 text-xs w-24" type="number" min="0" step="0.001" data-testid={`grn-qty-${i}`}
            value={l.quantity} onChange={(e) => setLines((ls) => ls.map((x, j) => j === i ? { ...x, quantity: Number(e.target.value) } : x))} /></td>
          <td>{l.unitPrice}</td>
        </tr>)}</tbody>
      </table></div>
      {error && <p className="text-sm text-rose-600 mt-3" data-testid="grn-error">{error}</p>}
      <div className="flex gap-2 mt-4">
        <button className="btn-primary" data-testid="grn-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'تسجيل الاستلام'}</button>
        <button className="btn-soft" onClick={onClose}>إلغاء</button>
      </div>
    </Modal>
  );
}
