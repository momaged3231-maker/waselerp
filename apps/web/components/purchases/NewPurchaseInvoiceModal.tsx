'use client';

import { useEffect, useState } from 'react';
import { apiFetch, formatMoney } from '@/lib/api';
import { loadCurrencyOptions, loadRates, rateForDate, toBaseAmount } from '@/lib/currency';
import { useSession } from '@/lib/session';

type Line = {
  itemId: number; itemText: string; unitId: number;
  quantity: number; unitPrice: number; taxPct: number; receiptLineId?: number;
};
type Receipt = { receiptId: number; receiptNo: string; partyName?: string; lineCount?: number };

const norm = <T,>(r: any): T[] => (Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])) as T[];
const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default function NewPurchaseInvoiceModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { session } = useSession();
  const activeBranchId = session?.activeBranchId ?? 1;

  const [parties, setParties] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [cashAccounts, setCashAccounts] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [vatRate, setVatRate] = useState(14);
  // F4 — the purchase may be invoiced in a foreign currency; base is default.
  const [currencyOptions, setCurrencyOptions] = useState<any[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('EGP');
  const [currencyCode, setCurrencyCode] = useState('');
  const [exchangeRate, setExchangeRate] = useState(1);

  const [supplierText, setSupplierText] = useState('');
  const [partyId, setPartyId] = useState(0);
  const [warehouseId, setWarehouseId] = useState(0);
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [paymentType, setPaymentType] = useState(2);
  const [cashAccountId, setCashAccountId] = useState(0);
  const [hasVat, setHasVat] = useState(true);
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([{ itemId: 0, itemText: '', unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }]);

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmNewSupplier, setConfirmNewSupplier] = useState(false);
  const [confirmNewItems, setConfirmNewItems] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => {
    // Each list loads independently — one failed lookup must not blank the
    // supplier/item autocomplete (a real resilience bug found by e2e).
    const load = async (url: string) => {
      try { return await apiFetch<any>(url); } catch { return null; }
    };
    Promise.all([
      load('/parties?type=2&pageSize=500'),
      load('/items?pageSize=500'),
      load('/catalog/warehouses'),
      load('/treasury/accounts'),
      load('/purchases/receipts?limit=200'),
      load('/tax-categories'),
      loadCurrencyOptions().catch(() => ({ base: 'EGP', options: [] })),
    ]).then(([p, i, w, c, r, t, cur]) => {
      setParties(norm(p)); setItems(norm(i)); setWarehouses(norm(w));
      setCashAccounts(norm(c)); setReceipts(norm<Receipt>(r));
      const tax = norm<any>(t).find((x) => x.isDefault) ?? norm<any>(t)[0];
      if (tax?.rate !== undefined) setVatRate(Number(tax.rate));
      if (cur?.options?.length) { setBaseCurrency(cur.base); setCurrencyOptions(cur.options); }
    });
  }, []);

  const partySuggestions = supplierText.trim() && partyId === 0
    ? parties.filter((p) => String(p.name ?? '').includes(supplierText.trim()) || String(p.code ?? '').includes(supplierText.trim())).slice(0, 6)
    : [];

  function itemSuggestions(index: number) {
    const text = lines[index]?.itemText?.trim();
    if (!text || lines[index]?.itemId) return [];
    return items.filter((it) => String(it.name ?? '').includes(text) || String(it.code ?? '').includes(text)).slice(0, 6);
  }

  function patch(i: number, k: keyof Line, v: any) {
    setLines((ls) => ls.map((l, j) => j === i ? { ...l, [k]: v, ...(k === 'itemText' ? { itemId: 0 } : {}) } : l));
  }

  function toggleVat(next: boolean) {
    setHasVat(next);
    setLines((ls) => ls.map((l) => ({ ...l, taxPct: next ? vatRate : 0 })));
  }

  async function linkReceipt(id: number) {
    setError('');
    if (!id) { setLines((ls) => ls.map((l) => ({ ...l, receiptLineId: undefined }))); return; }
    try {
      const d = await apiFetch<any>(`/purchases/receipts/${id}`);
      const next: Line[] = (d.lines ?? []).map((l: any) => ({
        itemId: Number(l.itemId), itemText: String(l.itemName ?? ''), unitId: 1,
        quantity: Number(l.acceptedQty ?? l.quantity ?? 0),
        unitPrice: Number(l.unitCost ?? 0), taxPct: hasVat ? vatRate : 0,
        receiptLineId: Number(l.lineId),
      }));
      if (next.length) setLines(next);
      if (!partyId && d.partyId) { setPartyId(Number(d.partyId)); setSupplierText(String(d.partyName ?? parties.find((p) => p.partyId === Number(d.partyId))?.name ?? '')); }
      if (!warehouseId && d.warehouseId) setWarehouseId(Number(d.warehouseId));
      setToast(`تم تعبئة ${next.length} سطرًا من الاستلام — عند الحفظ سيُصفَّر رصيد GRNI`);
    } catch (e: any) { setError(e?.message ?? 'تعذّر تحميل سطور الاستلام'); }
  }

  async function createItem(line: Line, index: number): Promise<number> {
    try {
      const created = await apiFetch<any>('/items', { method: 'POST', body: {
        code: '', name: line.itemText.trim(), baseUnitId: 1,
        costPrice: Number(line.unitPrice), sellPrice: Number(line.unitPrice),
      } });
      return Number(created.itemId);
    } catch {
      const created = await apiFetch<any>('/items', { method: 'POST', body: {
        code: `NEW-${Date.now()}-${index + 1}`, name: line.itemText.trim(), baseUnitId: 1,
        costPrice: Number(line.unitPrice), sellPrice: Number(line.unitPrice),
      } });
      return Number(created.itemId);
    }
  }

  async function save(opts?: { party?: boolean; items?: boolean }) {
    setError(''); setToast('');
    const allowParty = opts?.party ?? confirmNewSupplier;
    const allowItems = opts?.items ?? confirmNewItems;
    if (!partyId && !supplierText.trim()) { setError('اكتب اسم المورد أو اختر من الترشيحات'); return; }
    if (lines.some((l) => !(l.quantity > 0))) { setError('الكمية يجب أن تكون أكبر من صفر'); return; }
    if (lines.some((l) => !l.itemId && !l.itemText.trim())) { setError('أدخل اسم الصنف لكل سطر'); return; }

    if (!partyId && !allowParty) { setConfirmNewSupplier(true); return; }
    if (lines.some((l) => !l.itemId) && !allowItems) { setConfirmNewItems(true); return; }

    setSaving(true);
    try {
      let finalPartyId = partyId;
      if (!finalPartyId) {
        const p = await apiFetch<any>('/parties', { method: 'POST', body: { name: supplierText.trim(), partyType: 2 } });
        finalPartyId = Number(p.partyId);
      }
      const finalLines: any[] = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        let id = l.itemId;
        if (!id) id = await createItem(l, i);
        finalLines.push({ itemId: id, unitId: l.unitId || 1, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxPct: Number(l.taxPct) });
      }
      const total = finalLines.reduce((s, l) => s + l.quantity * l.unitPrice * (1 + l.taxPct / 100), 0);
      const combinedNotes = [supplierInvoiceNo.trim() ? `رقم فاتورة المورد: ${supplierInvoiceNo.trim()}` : '', notes.trim()].filter(Boolean).join(' — ');
      await apiFetch('/sales/invoices', { method: 'POST', body: {
        invoiceType: 2, branchId: Number(activeBranchId ?? 1),
        warehouseId: Number(warehouseId) || undefined,
        partyId: finalPartyId, paymentType, paidAmount: paymentType === 1 ? total : 0,
        cashAccountId: paymentType === 1 && cashAccountId ? Number(cashAccountId) : undefined,
        invoiceDate, businessDate: invoiceDate,
        ...(isForeign ? { currencyCode: currencyCode.toUpperCase(), exchangeRate } : {}),
        notes: combinedNotes || undefined,
        lines: finalLines,
        receiptLinks: lines.filter((l) => l.receiptLineId).map((l) => ({ receiptLineId: Number(l.receiptLineId), qty: Number(l.quantity) })),
      } });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر حفظ فاتورة الشراء'); }
    finally { setSaving(false); }
  }

  function parkDraft() {
    const draft = { supplierText, partyId, warehouseId, invoiceDate, paymentType, cashAccountId, hasVat, supplierInvoiceNo, notes, lines };
    try {
      localStorage.setItem('wasel-purchase-draft', JSON.stringify(draft));
      setToast('تم تأجيل الفاتورة محليًا — ستُستعاد تلقائيًا عند فتح النموذج');
    } catch { setError('تعذر حفظ المسودة في المتصفح'); }
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem('wasel-purchase-draft');
      if (!raw) return;
      const d = JSON.parse(raw);
      setSupplierText(d.supplierText ?? ''); setPartyId(d.partyId ?? 0);
      setWarehouseId(d.warehouseId ?? 0); setInvoiceDate(d.invoiceDate ?? todayISO());
      setPaymentType(d.paymentType ?? 2); setCashAccountId(d.cashAccountId ?? 0);
      setHasVat(d.hasVat ?? true); setSupplierInvoiceNo(d.supplierInvoiceNo ?? '');
      setNotes(d.notes ?? ''); if (Array.isArray(d.lines) && d.lines.length) setLines(d.lines);
      localStorage.removeItem('wasel-purchase-draft');
      setToast('تمت استعادة المسودة المحلية');
    } catch {}
  }, []);

  const total = lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice) * (1 + Number(l.taxPct) / 100), 0);

  // ---- F4 — currency of this purchase --------------------------------
  const isForeign = !!currencyCode && currencyCode.toUpperCase() !== baseCurrency.toUpperCase();
  const baseTotal = isForeign ? toBaseAmount(total, exchangeRate) : total;
  const drawerAccounts = isForeign
    ? cashAccounts.filter((c) => String(c.currencyCode ?? 'EGP').toUpperCase() === currencyCode.toUpperCase())
    : cashAccounts;

  async function pickCurrency(code: string) {
    setCurrencyCode(code);
    if (!code || code.toUpperCase() === baseCurrency.toUpperCase()) { setExchangeRate(1); return; }
    const option = currencyOptions.find((c) => c.currencyCode === code.toUpperCase());
    const rates = await loadRates(code).catch(() => []);
    setExchangeRate(rateForDate(rates, option, invoiceDate || todayISO()));
  }
  const vatTotal = lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice) * Number(l.taxPct) / 100, 0);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto" data-testid="purchase-invoice-modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-extrabold">فاتورة مشتريات جديدة</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>
        {error && <p className="text-sm text-rose-600 mb-3" data-testid="pi-error">{error}</p>}
        {toast && <p className="text-sm text-emerald-600 mb-3" data-testid="pi-toast">{toast}</p>}

        {/* 1,2,3,4,8 — header fields */}
        <div className="grid sm:grid-cols-2 gap-3 mb-3">
          <div className="relative">
            <label className="text-sm">اسم المورد (اكتب ليظهر الترشيح)
              <input className="input w-full mt-1" data-testid="pi-supplier-input" value={supplierText}
                onChange={(e) => { setSupplierText(e.target.value); setPartyId(0); setConfirmNewSupplier(false); }}
                placeholder="ابدأ بكتابة حرف…" />
            </label>
            {partySuggestions.length > 0 && (
              <div className="absolute z-10 w-full bg-white border border-slate-200 rounded-lg shadow-lg mt-1" data-testid="pi-supplier-suggestions">
                {partySuggestions.map((p) => (
                  <button key={p.partyId} type="button" className="block w-full text-right px-3 py-2 text-sm hover:bg-slate-50" data-testid={`pi-supplier-option-${p.partyId}`}
                    onClick={() => { setPartyId(Number(p.partyId)); setSupplierText(String(p.name)); }}>
                    {p.name} <span className="text-slate-400 text-xs">{p.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <label className="text-sm">المخزن
            <select className="input w-full mt-1" data-testid="pi-warehouse" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
              <option value={0}>الافتراضي</option>{warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}
            </select></label>
          <label className="text-sm">التاريخ (اليوم افتراضيًا، قابل للتعديل)
            <input className="input w-full mt-1" type="date" data-testid="pi-date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></label>
          {currencyOptions.length > 1 && (
            <label className="text-sm">عملة الفاتورة
              <select className="input w-full mt-1" value={currencyCode || baseCurrency} onChange={(e) => pickCurrency(e.target.value)}>
                {currencyOptions.map((c) => (
                  <option key={c.currencyCode} value={c.currencyCode}>{c.currencyCode} — {c.name}{c.isBase ? ' (الأساسية)' : ''}</option>
                ))}
              </select></label>
          )}
          {isForeign && (
            <label className="text-sm">سعر الصرف مقابل {baseCurrency}
              <input className="input w-full mt-1" type="number" step="0.0001" min="0" dir="ltr"
                value={exchangeRate} onChange={(e) => setExchangeRate(Number(e.target.value))} /></label>
          )}
          {isForeign && (
            <div className="col-span-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
              الإجمالي بالعملة الأساسية: <b>{formatMoney(baseTotal)}</b>
              <span className="text-slate-400"> — هذا ما يدخل المخزون والأستاذ، والفاتورة تُطبع بـ {currencyCode}</span>
              {paymentType === 1 && !drawerAccounts.length && (
                <div className="mt-1 text-rose-600">لا توجد خزينة بعملة {currencyCode} — افتح خزينة بهذه العملة أو سجّل الفاتورة آجلة.</div>
              )}
            </div>
          )}
          <label className="text-sm">الدفع
            <select className="input w-full mt-1" data-testid="pi-payment-type" value={paymentType} onChange={(e) => setPaymentType(Number(e.target.value))}>
              <option value={1}>نقدي</option><option value={2}>آجل</option>
            </select></label>
          {paymentType === 1 && (
            <label className="text-sm">الحساب المرتبط بالدفع (الخزينة/البنك)
              <select className="input w-full mt-1" data-testid="pi-cash-account" value={cashAccountId} onChange={(e) => setCashAccountId(Number(e.target.value))}>
                <option value={0}>—</option>{drawerAccounts.map((c) => <option key={c.cashAccountId} value={c.cashAccountId}>{c.name}</option>)}
              </select></label>
          )}
          <label className="text-sm">رقم فاتورة المورد (اختياري)
            <input className="input w-full mt-1" dir="ltr" data-testid="pi-supplier-invoice-no" value={supplierInvoiceNo} onChange={(e) => setSupplierInvoiceNo(e.target.value)} placeholder="رقم الفاتورة الورقية" /></label>
        </div>

        {/* 8 — VAT + notes */}
        <div className="flex flex-wrap items-center gap-4 mb-3">
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" data-testid="pi-vat" checked={hasVat} onChange={(e) => toggleVat(e.target.checked)} className="w-4 h-4 accent-emerald-600" />
            توجد ضريبة ({vatRate}%)
          </label>
          <span className="text-xs text-slate-400">عند إلغاء العلامة تُحسب الفاتورة بدون ضريبة تمامًا.</span>
        </div>

        {/* 4 — optional receipt */}
        <div className="mb-3">
          <label className="text-sm">استلام البضاعة (GRN) — اختياري
            <select className="input w-80 mt-1" data-testid="pi-receipt" onChange={(e) => linkReceipt(Number(e.target.value))} defaultValue="0">
              <option value={0}>بدون ربط — إدخال يدوي</option>
              {receipts.map((r) => <option key={r.receiptId} value={r.receiptId}>{r.receiptNo} {r.partyName ? `— ${r.partyName}` : ''}</option>)}
            </select></label>
          <p className="text-[11px] text-slate-400 mt-1">الاستلام = سند يثبت وصول البضاعة قبل الفاتورة. ربطه بالفاتورة يعبّئ الأسطر تلقائيًا ويُصفّر حساب GRNI (2107) عند الحفظ — بدون ربط تُضاف الفاتورة للمخزون مباشرة.</p>
        </div>

        {/* 5,6,7 — lines */}
        <div className="table-wrap"><table className="table w-full">
          <thead><tr><th>الصنف (اكتب ليظهر الترشيح)</th><th>الكمية</th><th>سعر الشراء</th><th>ضريبة %</th><th>مرتبط باستلام</th><th></th></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td className="relative">
                <input className="input py-1 text-xs w-full" data-testid={`pi-item-input-${i}`} value={l.itemText}
                  onChange={(e) => patch(i, 'itemText', e.target.value)}
                  onBlur={() => { const it = items.find((x) => String(x.name) === l.itemText.trim() || String(x.code) === l.itemText.trim()); if (it) patch(i, 'itemId', Number(it.itemId)); }}
                  placeholder="اسم الصنف أو الكود" />
                {itemSuggestions(i).length > 0 && (
                  <div className="absolute z-10 w-full bg-white border border-slate-200 rounded-lg shadow-lg" data-testid={`pi-item-suggestions-${i}`}>
                    {itemSuggestions(i).map((it) => (
                      <button key={it.itemId} type="button" className="block w-full text-right px-3 py-1.5 text-xs hover:bg-slate-50" data-testid={`pi-item-option-${i}-${it.itemId}`}
                        onClick={() => setLines((ls) => ls.map((l, j) => j === i ? {
                          ...l,
                          itemId: Number(it.itemId),
                          itemText: String(it.name),
                          ...(Number(it.costPrice) > 0 ? { unitPrice: Number(it.costPrice) } : {}),
                        } : l))}>
                        {it.name} <span className="text-slate-400">{it.code}</span>
                      </button>
                    ))}
                  </div>
                )}
              </td>
              <td>
                <div className="flex items-center gap-1">
                  <button type="button" className="btn-soft px-2 py-0.5" data-testid={`pi-qty-dec-${i}`} onClick={() => patch(i, 'quantity', Math.max(0, Number(l.quantity) - 1))}>−</button>
                  <input className="input py-1 text-xs w-20" type="number" step="any" min="0" data-testid={`pi-qty-${i}`} value={l.quantity} onChange={(e) => patch(i, 'quantity', Number(e.target.value))} />
                  <button type="button" className="btn-soft px-2 py-0.5" data-testid={`pi-qty-inc-${i}`} onClick={() => patch(i, 'quantity', Number(l.quantity) + 1)}>+</button>
                </div>
              </td>
              <td>
                <div className="flex items-center gap-1">
                  <button type="button" className="btn-soft px-2 py-0.5" data-testid={`pi-price-dec-${i}`} onClick={() => patch(i, 'unitPrice', Math.max(0, Number(l.unitPrice) - 1))}>−</button>
                  <input className="input py-1 text-xs w-24" type="number" step="any" min="0" data-testid={`pi-price-${i}`} value={l.unitPrice} onChange={(e) => patch(i, 'unitPrice', Number(e.target.value))} />
                  <button type="button" className="btn-soft px-2 py-0.5" data-testid={`pi-price-inc-${i}`} onClick={() => patch(i, 'unitPrice', Number(l.unitPrice) + 1)}>+</button>
                </div>
              </td>
              <td><input className="input py-1 text-xs w-20" type="number" step="0.01" disabled={!hasVat} data-testid={`pi-tax-${i}`} value={l.taxPct} onChange={(e) => patch(i, 'taxPct', Number(e.target.value))} /></td>
              <td className="text-xs font-mono">{l.receiptLineId ?? '—'}</td>
              <td><button type="button" className="text-rose-600 text-xs" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>حذف</button></td>
            </tr>
          ))}</tbody>
        </table></div>
        <div className="flex items-center gap-2 mt-3">
          <button type="button" className="btn-soft text-xs" data-testid="pi-add-line" onClick={() => setLines((ls) => [...ls, { itemId: 0, itemText: '', unitId: 1, quantity: 1, unitPrice: 0, taxPct: hasVat ? vatRate : 0 }])}>+ سطر</button>
          <label className="text-xs text-slate-500 flex-1">ملاحظات <input className="input py-1 text-xs flex-1" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        </div>

        {/* confirmations */}
        {confirmNewSupplier && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="pi-new-supplier-confirm">
            المورد «{supplierText}» غير موجود. هل تريد إضافته لقائمة الموردين وحفظ الفاتورة؟
            <div className="flex gap-2 mt-2">
              <button type="button" className="btn-primary" data-testid="pi-new-supplier-yes" onClick={() => { setConfirmNewSupplier(false); void save({ party: true }); }}>نعم، أضف المورد</button>
              <button type="button" className="btn-soft" onClick={() => setConfirmNewSupplier(false)}>إلغاء</button>
            </div>
          </div>
        )}
        {confirmNewItems && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="pi-new-items-confirm">
            فيه أصناف غير موجودة — سيتم إنشاؤها تلقائيًا بتكلفة السطر. هل تتابع؟
            <div className="flex gap-2 mt-2">
              <button type="button" className="btn-primary" data-testid="pi-new-items-yes" onClick={() => { setConfirmNewItems(false); void save({ party: true, items: true }); }}>نعم، أنشئ الأصناف</button>
              <button type="button" className="btn-soft" onClick={() => setConfirmNewItems(false)}>إلغاء</button>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <div className="text-sm">
            <div>المجموع قبل الضريبة: <b>{formatMoney(total - vatTotal)}</b></div>
            <div>الضريبة: <b>{formatMoney(vatTotal)}</b></div>
            <div className="font-extrabold text-base">الإجمالي شامل الضريبة: {formatMoney(total)}</div>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn-soft" data-testid="pi-park" onClick={parkDraft}>تأجيل (حفظ محلي)</button>
            <button type="button" className="btn-primary" data-testid="pi-save" disabled={saving} onClick={() => void save()}>{saving ? 'جارٍ الحفظ…' : 'حفظ الفاتورة'}</button>
            <button type="button" className="btn-soft" onClick={onClose}>إلغاء</button>
          </div>
        </div>
      </div>
    </div>
  );
}
