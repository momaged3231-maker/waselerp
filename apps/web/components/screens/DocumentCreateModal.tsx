'use client';

import { useEffect, useState } from 'react';
import { apiFetch, formatMoney } from '@/lib/api';
import { useSession } from '@/lib/session';

type Line = { itemId: number; itemText: string; unitId: number; quantity: number; unitPrice: number; taxPct: number };
const norm = <T,>(r: any): T[] => (Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])) as T[];
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** عرض سعر / أمر بيع — عميل وأصناف بالكتابة والترشيح + إنشاء عند الحفظ */
export default function DocumentCreateModal({ kind, onClose, onDone }: {
  kind: 'quotations' | 'orders'; onClose: () => void; onDone: () => void;
}) {
  const { session } = useSession();
  const [parties, setParties] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [customerText, setCustomerText] = useState('');
  const [partyId, setPartyId] = useState(0);
  const [warehouseId, setWarehouseId] = useState(0);
  const [date, setDate] = useState(todayISO());
  const [lines, setLines] = useState<Line[]>([{ itemId: 0, itemText: '', unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }]);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmNewParty, setConfirmNewParty] = useState(false);
  const [confirmNewItems, setConfirmNewItems] = useState(false);

  useEffect(() => {
    const load = async (url: string) => { try { return await apiFetch<any>(url); } catch { return null; } };
    Promise.all([
      load('/parties?type=1&pageSize=500'),
      load('/items?pageSize=500'),
      load('/catalog/warehouses'),
    ]).then(([p, i, w]) => { setParties(norm(p)); setItems(norm(i)); setWarehouses(norm(w)); });
  }, []);

  const partySuggestions = customerText.trim() && partyId === 0
    ? parties.filter((p) => String(p.name ?? '').includes(customerText.trim()) || String(p.code ?? '').includes(customerText.trim())).slice(0, 6)
    : [];
  function itemSuggestions(i: number) {
    const text = lines[i]?.itemText?.trim();
    if (!text || lines[i]?.itemId) return [];
    return items.filter((it) => String(it.name ?? '').includes(text) || String(it.code ?? '').includes(text)).slice(0, 6);
  }
  function patch(i: number, k: keyof Line, v: any) {
    setLines((ls) => ls.map((l, j) => j === i ? { ...l, [k]: v, ...(k === 'itemText' ? { itemId: 0 } : {}) } : l));
  }

  async function createItem(line: Line, index: number): Promise<number> {
    const body: any = { code: '', name: line.itemText.trim(), baseUnitId: 1, costPrice: Number(line.unitPrice), sellPrice: Number(line.unitPrice) };
    try {
      const created = await apiFetch<any>('/items', { method: 'POST', body });
      return Number(created.itemId);
    } catch {
      const created = await apiFetch<any>('/items', { method: 'POST', body: { ...body, code: `NEW-${Date.now()}-${index + 1}` } });
      return Number(created.itemId);
    }
  }

  async function save(opts?: { party?: boolean; items?: boolean }) {
    setError(''); setToast('');
    const allowParty = opts?.party ?? confirmNewParty;
    const allowItems = opts?.items ?? confirmNewItems;
    if (!partyId && !customerText.trim()) { setError('اكتب اسم العميل أو اختر من الترشيحات'); return; }
    if (lines.some((l) => !(l.quantity > 0))) { setError('الكمية يجب أن تكون أكبر من صفر'); return; }
    if (lines.some((l) => !l.itemId && !l.itemText.trim())) { setError('اكتب اسم الصنف لكل سطر'); return; }
    if (!partyId && !allowParty) { setConfirmNewParty(true); return; }
    if (lines.some((l) => !l.itemId) && !allowItems) { setConfirmNewItems(true); return; }

    setSaving(true);
    try {
      let finalPartyId = partyId;
      if (!finalPartyId) {
        const p = await apiFetch<any>('/parties', { method: 'POST', body: { name: customerText.trim(), partyType: 1 } });
        finalPartyId = Number(p.partyId);
      }
      const finalLines: any[] = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        const id = l.itemId || await createItem(l, i);
        finalLines.push({ itemId: id, unitId: l.unitId || 1, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxPct: Number(l.taxPct) });
      }
      const body: any = { partyId: finalPartyId, lines: finalLines };
      if (kind === 'orders') { body.orderType = 1; body.warehouseId = warehouseId || undefined; body.orderDate = date; }
      else { body.quotationDate = date; }
      await apiFetch('/' + kind, { method: 'POST', body });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر حفظ المستند'); }
    finally { setSaving(false); }
  }

  const total = lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice) * (1 + Number(l.taxPct) / 100), 0);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-2xl p-5 max-h-[90vh] overflow-y-auto" data-testid="document-create-modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-extrabold">{kind === 'orders' ? 'أمر بيع جديد' : 'عرض سعر جديد'}</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>
        {error && <p className="text-sm text-rose-600 mb-3" data-testid="dc-error">{error}</p>}
        {toast && <p className="text-sm text-emerald-600 mb-3" data-testid="dc-toast">{toast}</p>}
        <div className="grid sm:grid-cols-3 gap-3 mb-3">
          <div className="relative">
            <label className="text-sm">العميل (اكتب ليظهر الترشيح)
              <input className="input w-full mt-1" data-testid="dc-party-input" value={customerText}
                onChange={(e) => { setCustomerText(e.target.value); setPartyId(0); setConfirmNewParty(false); }}
                placeholder="ابدأ بكتابة حرف…" />
            </label>
            {partySuggestions.length > 0 && (
              <div className="absolute z-10 w-full bg-white border border-slate-200 rounded-lg shadow-lg" data-testid="dc-party-suggestions">
                {partySuggestions.map((p) => (
                  <button key={p.partyId} type="button" className="block w-full text-right px-3 py-2 text-sm hover:bg-slate-50" data-testid={`dc-party-option-${p.partyId}`}
                    onClick={() => { setPartyId(Number(p.partyId)); setCustomerText(String(p.name)); }}>
                    {p.name} <span className="text-slate-400 text-xs">{p.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {kind === 'orders' && (
            <label className="text-sm">المخزن
              <select className="input w-full mt-1" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
                <option value={0}>الافتراضي</option>{warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}
              </select></label>
          )}
          <label className="text-sm">التاريخ
            <input className="input w-full mt-1" type="date" data-testid="dc-date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        <div className="table-wrap"><table className="table w-full">
          <thead><tr><th>الصنف (اكتب ليظهر الترشيح)</th><th>الكمية</th><th>السعر</th><th>ضريبة %</th><th></th></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td className="relative">
                <input className="input py-1 text-xs w-full" data-testid={`dc-item-input-${i}`} value={l.itemText}
                  onChange={(e) => patch(i, 'itemText', e.target.value)}
                  onBlur={() => { const it = items.find((x) => String(x.name) === l.itemText.trim() || String(x.code) === l.itemText.trim()); if (it) setLines((ls) => ls.map((x, j) => j === i ? { ...x, itemId: Number(it.itemId), unitPrice: Number(x.unitPrice) || Number(it.sellPrice ?? 0) } : x)); }}
                  placeholder="اسم الصنف أو الكود" />
                {itemSuggestions(i).length > 0 && (
                  <div className="absolute z-10 w-full bg-white border border-slate-200 rounded-lg shadow-lg" data-testid={`dc-item-suggestions-${i}`}>
                    {itemSuggestions(i).map((it) => (
                      <button key={it.itemId} type="button" className="block w-full text-right px-3 py-1.5 text-xs hover:bg-slate-50" data-testid={`dc-item-option-${i}-${it.itemId}`}
                        onClick={() => setLines((ls) => ls.map((x, j) => j === i ? {
                          ...x, itemId: Number(it.itemId), itemText: String(it.name),
                          unitPrice: Number(x.unitPrice) || Number(it.sellPrice ?? 0),
                        } : x))}>
                        {it.name} <span className="text-slate-400">{it.code}</span>
                      </button>
                    ))}
                  </div>
                )}
              </td>
              <td><input className="input py-1 text-xs w-24" type="number" step="any" min="0" value={l.quantity} onChange={(e) => patch(i, 'quantity', Number(e.target.value))} /></td>
              <td><input className="input py-1 text-xs w-28" type="number" step="any" min="0" value={l.unitPrice} onChange={(e) => patch(i, 'unitPrice', Number(e.target.value))} /></td>
              <td><input className="input py-1 text-xs w-20" type="number" step="0.01" value={l.taxPct} onChange={(e) => patch(i, 'taxPct', Number(e.target.value))} /></td>
              <td><button type="button" className="text-rose-600 text-xs" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>حذف</button></td>
            </tr>
          ))}</tbody>
        </table></div>
        <button type="button" className="btn-soft mt-3 text-xs" data-testid="dc-add-line" onClick={() => setLines((ls) => [...ls, { itemId: 0, itemText: '', unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }])}>+ سطر</button>

        {confirmNewParty && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="dc-new-party-confirm">
            العميل «{customerText}» غير موجود — هل تضيفه للعملاء وتحفظ؟
            <div className="flex gap-2 mt-2">
              <button type="button" className="btn-primary" data-testid="dc-new-party-yes" onClick={() => { setConfirmNewParty(false); void save({ party: true }); }}>نعم</button>
              <button type="button" className="btn-soft" onClick={() => setConfirmNewParty(false)}>إلغاء</button>
            </div>
          </div>
        )}
        {confirmNewItems && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="dc-new-items-confirm">
            أصناف غير موجودة — سيتم إنشاؤها بالأسعار المكتوبة. هل تتابع؟
            <div className="flex gap-2 mt-2">
              <button type="button" className="btn-primary" data-testid="dc-new-items-yes" onClick={() => { setConfirmNewItems(false); void save({ party: true, items: true }); }}>نعم</button>
              <button type="button" className="btn-soft" onClick={() => setConfirmNewItems(false)}>إلغاء</button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between mt-4 border-t pt-3">
          <span className="font-bold">الإجمالي شامل الضريبة: {formatMoney(total)}</span>
          <div className="flex gap-2">
            <button className="btn-primary" data-testid="dc-save" disabled={saving} onClick={() => void save()}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</button>
            <button className="btn-soft" onClick={onClose}>إلغاء</button>
          </div>
        </div>
      </div>
    </div>
  );
}
