'use client';

import { useEffect, useState } from 'react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Line = { itemId: number; unitId: number; quantity: number; unitPrice: number; taxPct: number; receiptLineId?: number };
type Receipt = { receiptId: number; receiptNo: string; partyName?: string; lineCount?: number };

const norm = <T,>(r: any): T[] => (Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])) as T[];

export default function NewPurchaseInvoiceModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { session } = useSession();
  const activeBranchId = session?.activeBranchId ?? 1;
  const [parties, setParties] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [partyId, setPartyId] = useState(0);
  const [warehouseId, setWarehouseId] = useState(0);
  const [invoiceDate, setInvoiceDate] = useState('');
  const [paymentType, setPaymentType] = useState(2);
  const [lines, setLines] = useState<Line[]>([{ itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch<any>('/parties?type=2&pageSize=500'),
      apiFetch<any>('/items?pageSize=500'),
      apiFetch<any>('/catalog/warehouses'),
      apiFetch<any>('/purchases/receipts?limit=200'),
    ]).then(([p, i, w, r]) => {
      setParties(norm(p)); setItems(norm(i)); setWarehouses(norm(w)); setReceipts(norm<Receipt>(r));
    }).catch((e: any) => setError(e?.message ?? 'تعذّر تحميل البيانات الأساسية'));
  }, []);

  async function linkReceipt(id: number) {
    setError('');
    if (!id) return;
    try {
      const d = await apiFetch<any>(`/purchases/receipts/${id}`);
      const next: Line[] = (d.lines ?? []).map((l: any) => ({
        itemId: Number(l.itemId), unitId: 1,
        quantity: Number(l.acceptedQty ?? l.quantity ?? 0),
        unitPrice: Number(l.unitCost ?? 0), taxPct: 14,
        receiptLineId: Number(l.lineId),
      }));
      if (next.length) setLines(next);
      if (!partyId && d.partyId) setPartyId(Number(d.partyId));
      if (!warehouseId && d.warehouseId) setWarehouseId(Number(d.warehouseId));
    } catch (e: any) { setError(e?.message ?? 'تعذّر تحميل سطور الاستلام'); }
  }

  async function save() {
    setError('');
    if (!partyId) { setError('اختر المورد'); return; }
    if (!lines.length || lines.some((l) => !l.itemId || !(l.quantity > 0))) { setError('أضف صنفًا بكمية صحيحة'); return; }
    setSaving(true);
    try {
      await apiFetch('/sales/invoices', { method: 'POST', body: {
        invoiceType: 2,
        branchId: Number(activeBranchId ?? 1),
        warehouseId: Number(warehouseId) || undefined,
        partyId, paymentType, paidAmount: 0,
        invoiceDate: invoiceDate || undefined,
        lines: lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId || 1, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxPct: Number(l.taxPct) })),
        receiptLinks: lines.filter((l) => l.receiptLineId).map((l) => ({ receiptLineId: Number(l.receiptLineId), qty: Number(l.quantity) })),
      } });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر حفظ فاتورة الشراء'); }
    finally { setSaving(false); }
  }

  const patch = (i: number, k: keyof Line, v: any) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const total = lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice) * (1 + Number(l.taxPct) / 100), 0);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto" data-testid="purchase-invoice-modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-extrabold">فاتورة مشتريات جديدة</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>
        {error && <p className="text-sm text-rose-600 mb-3" data-testid="pi-error">{error}</p>}
        <div className="grid sm:grid-cols-4 gap-3 mb-4">
          <label className="text-sm">المورد
            <select className="input w-full mt-1" data-testid="pi-supplier" value={partyId} onChange={(e) => setPartyId(Number(e.target.value))}>
              <option value={0}>—</option>{parties.map((p) => <option key={p.partyId} value={p.partyId}>{p.name}</option>)}
            </select></label>
          <label className="text-sm">المخزن
            <select className="input w-full mt-1" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
              <option value={0}>الافتراضي</option>{warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}
            </select></label>
          <label className="text-sm">التاريخ
            <input className="input w-full mt-1" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></label>
          <label className="text-sm">الدفع
            <select className="input w-full mt-1" value={paymentType} onChange={(e) => setPaymentType(Number(e.target.value))}>
              <option value={1}>نقدي</option><option value={2}>آجل</option>
            </select></label>
        </div>
        <div className="mb-3">
          <label className="text-sm">استلام مرتبط (اختياري)
            <select className="input w-72 mt-1" data-testid="pi-receipt" onChange={(e) => linkReceipt(Number(e.target.value))} defaultValue="0">
              <option value={0}>بدون ربط — إدخال يدوي</option>
              {receipts.map((r) => <option key={r.receiptId} value={r.receiptId}>{r.receiptNo} {r.partyName ? `— ${r.partyName}` : ''}</option>)}
            </select></label>
          <span className="text-xs text-slate-400 mr-2">اختيار استلام يعبّئ الأسطُر تلقائيًا ويربطها بالفاتورة (GRNI يُصفَّر).</span>
        </div>
        <div className="table-wrap"><table className="table w-full">
          <thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الشراء</th><th>ضريبة %</th><th>مرتبط باستلام</th><th></th></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={i}>
            <td><select className="input py-1 text-xs w-full" data-testid={`pi-item-${i}`} value={l.itemId} onChange={(e) => { const it = items.find((x) => x.itemId === Number(e.target.value)); patch(i, 'itemId', Number(e.target.value)); if (it && !l.receiptLineId) patch(i, 'unitPrice', Number(it.costPrice ?? 0)); }}>
              <option value={0}>—</option>{items.map((it) => <option key={it.itemId} value={it.itemId}>{it.name} ({it.code})</option>)}
            </select></td>
            <td><input className="input py-1 text-xs w-24" type="number" min="0.001" step="0.001" value={l.quantity} onChange={(e) => patch(i, 'quantity', Number(e.target.value))} /></td>
            <td><input className="input py-1 text-xs w-28" type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => patch(i, 'unitPrice', Number(e.target.value))} /></td>
            <td><input className="input py-1 text-xs w-20" type="number" min="0" step="0.01" value={l.taxPct} onChange={(e) => patch(i, 'taxPct', Number(e.target.value))} /></td>
            <td className="text-xs font-mono">{l.receiptLineId ?? '—'}</td>
            <td><button className="text-rose-600 text-xs" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>حذف</button></td>
          </tr>)}</tbody>
        </table></div>
        <button className="btn-soft mt-3 text-xs" onClick={() => setLines((ls) => [...ls, { itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }])}>+ سطر</button>
        <div className="mt-4 flex items-center justify-between border-t pt-3">
          <span className="font-bold">الإجمالي شامل الضريبة: {formatMoney(total)}</span>
          <div className="flex gap-2">
            <button className="btn-primary" data-testid="pi-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'حفظ الفاتورة'}</button>
            <button className="btn-soft" onClick={onClose}>إلغاء</button>
          </div>
        </div>
      </div>
    </div>
  );
}
