'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { apiFetch, formatMoney } from '@/lib/api';

const norm = <T,>(r: any): T[] => (Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])) as T[];

function Modal({ title, onClose, children, testid }: { title: string; onClose: () => void; children: ReactNode; testid?: string }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-2xl p-5 max-h-[90vh] overflow-y-auto" data-testid={testid} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-extrabold">{title}</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function useLoad<T>(path: string): { rows: T[]; error: string } {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { apiFetch<any>(path).then((r) => setRows(norm<T>(r))).catch((e: any) => setError(e?.message ?? 'تعذّر التحميل')); }, [path]);
  return { rows, error };
}

/* ── G2: إشعار دائن مبيعات ── */
export function CreditNoteModal({ invoice, onClose, onDone }: { invoice: any; onClose: () => void; onDone: () => void }) {
  const { rows: warehouses } = useLoad<any>('/catalog/warehouses');
  const h = invoice.header ?? {};
  const [warehouseId, setWarehouseId] = useState(Number(h.warehouseId ?? 0));
  const [paymentType, setPaymentType] = useState(2);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const lines = (invoice.lines ?? []).map((l: any) => ({
    itemId: Number(l.itemId), unitId: Number(l.unitId ?? 1),
    quantity: Number(l.quantity ?? 0), unitPrice: Number(l.unitPrice ?? 0), taxPct: Number(l.taxPct ?? 0),
  }));
  async function save() {
    setError('');
    if (!lines.length) { setError('لا توجد سطور للمرتجع'); return; }
    setSaving(true);
    try {
      await apiFetch('/sales/credit-notes', { method: 'POST', body: {
        invoiceType: 6, warehouseId, partyId: h.partyId ?? undefined,
        paymentType, paidAmount: 0, notes: reason || undefined, lines,
      } });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر إنشاء إشعار الدائن'); }
    finally { setSaving(false); }
  }
  return <Modal title={`إشعار دائن للفاتورة ${h.invoiceNo ?? ''}`} onClose={onClose} testid="credit-note-modal">
    {error && <p className="text-sm text-rose-600 mb-2" data-testid="cn-error">{error}</p>}
    <div className="grid sm:grid-cols-3 gap-3 mb-3">
      <label className="text-sm">المخزن<select className="input w-full mt-1" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
        {warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}
      </select></label>
      <label className="text-sm">السداد<select className="input w-full mt-1" value={paymentType} onChange={(e) => setPaymentType(Number(e.target.value))}>
        <option value={1}>نقدي</option><option value={2}>آجل</option>
      </select></label>
      <label className="text-sm">السبب<input className="input w-full mt-1" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="سبب المرتجع" /></label>
    </div>
    <table className="table w-full"><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>ضريبة %</th></tr></thead>
      <tbody>{lines.map((l, i) => <tr key={i}><td>#{l.itemId}</td><td>{l.quantity}</td><td>{formatMoney(l.unitPrice)}</td><td>{l.taxPct}%</td></tr>)}</tbody></table>
    <button className="btn-primary mt-4" data-testid="cn-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'إنشاء إشعار دائن'}</button>
  </Modal>;
}

/* ── G3: إصدارات قوائم الأسعار ── */
export function PricingVersionsPanel() {
  const { rows: lists } = useLoad<any>('/pricing/lists');
  const { rows: items } = useLoad<any>('/items?pageSize=500');
  const [listId, setListId] = useState(0);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [versionItems, setVersionItems] = useState<{ itemId: number; price: number }[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { if (listId) apiFetch<any>(`/pricing/versions?price_list_id=${listId}`).then((r) => setVersions(norm<any>(r))).catch(() => setVersions([])); }, [listId]);
  async function create() {
    setError('');
    try {
      await apiFetch('/pricing/versions', { method: 'POST', body: { priceListId: listId, effectiveFrom: date, items: versionItems } });
      const r = await apiFetch<any>(`/pricing/versions?price_list_id=${listId}`); setVersions(norm<any>(r));
    } catch (e: any) { setError(e?.message ?? 'تعذر إنشاء الإصدار'); }
  }
  async function approve(id: number) {
    try { await apiFetch(`/pricing/versions/${id}/approve`, { method: 'POST' });
      const r = await apiFetch<any>(`/pricing/versions?price_list_id=${listId}`); setVersions(norm<any>(r)); }
    catch (e: any) { setError(e?.message ?? 'تعذر اعتماد الإصدار'); }
  }
  return <div className="card p-4 mt-4" data-testid="pricing-versions">
    <div className="card-title"><span>إصدارات قوائم الأسعار</span></div>
    {error && <p className="text-sm text-rose-600">{error}</p>}
    <div className="flex flex-wrap gap-2 items-end mb-3">
      <label className="text-sm">القائمة<select className="input w-56" value={listId} data-testid="pv-list" onChange={(e) => setListId(Number(e.target.value))}>
        <option value={0}>—</option>{lists.map((l) => <option key={l.priceListId} value={l.priceListId}>{l.name}</option>)}
      </select></label>
      <label className="text-sm">تاريخ البداية<input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="text-sm">الصنف<select className="input w-48" data-testid="pv-item" onChange={(e) => {
        const id = Number(e.target.value); if (id && !versionItems.some((x) => x.itemId === id)) setVersionItems((v) => [...v, { itemId: id, price: 0 }]);
      }}><option value={0}>+ صنف</option>{items.map((it) => <option key={it.itemId} value={it.itemId}>{it.name}</option>)}</select></label>
      <button className="btn-primary" data-testid="pv-create" onClick={create}>إنشاء إصدار</button>
    </div>
    <div className="flex flex-wrap gap-3 mb-2">{versionItems.map((v, i) => (
      <span key={i} className="text-xs">#{v.itemId} <input className="input w-20 py-1" type="number" value={v.price}
        onChange={(e) => setVersionItems((all) => all.map((x, j) => j === i ? { ...x, price: Number(e.target.value) } : x))} /></span>
    ))}</div>
    <table className="table w-full"><thead><tr><th>الإصدار</th><th>التاريخ</th><th>الحالة</th><th></th></tr></thead><tbody>
      {versions.map((v) => <tr key={v.versionId}><td>#{v.versionId}</td><td>{v.effectiveFrom}</td><td>{v.status === 2 ? 'معتمد' : 'مسودة'}</td>
        <td>{v.status !== 2 && <button className="btn-soft text-xs" data-testid={`pv-approve-${v.versionId}`} onClick={() => approve(v.versionId)}>اعتماد</button>}</td></tr>)}
    </tbody></table>
  </div>;
}

/* ── G5: طرق وأسعار الشحن ── */
export function ShippingSetupScreen() {
  const { rows: methods } = useLoad<any>('/shipping/methods');
  const { rows: cities } = useLoad<any>('/shipping/cities');
  const { rows: rates, error } = useLoad<any>('/shipping/rates');
  const [mName, setMName] = useState(''); const [mCode, setMCode] = useState('');
  const [mId, setMId] = useState(0); const [from, setFrom] = useState(0); const [to, setTo] = useState(0);
  const [rate, setRate] = useState(0); const [msg, setMsg] = useState('');
  const [extraMethods, setExtraMethods] = useState<any[]>([]);
  async function addMethod() {
    try { await apiFetch('/shipping/methods', { method: 'POST', body: { code: mCode, name: mName, isActive: true } });
      setExtraMethods((a) => [...a, { shippingMethodId: 900 + a.length, name: mName }]);
      setMsg('تمت إضافة طريقة الشحن'); setMName(''); setMCode('');
    } catch (e: any) { setMsg(e?.message ?? 'فشل'); }
  }
  async function addRate() {
    try { await apiFetch('/shipping/rates', { method: 'POST', body: { shippingMethodId: mId, fromCityId: from, toCityId: to, rate } }); setMsg('تمت إضافة السعر'); }
    catch (e: any) { setMsg(e?.message ?? 'فشل'); }
  }
  return <div className="card p-4" data-testid="shipping-setup">
    <h3 className="font-extrabold mb-3">طرق الشحن</h3>
    {error && <p className="text-sm text-rose-600">{error}</p>}{msg && <p className="text-sm text-emerald-600">{msg}</p>}
    <div className="flex gap-2 mb-3"><input className="input w-32" placeholder="الكود" value={mCode} onChange={(e) => setMCode(e.target.value)} />
      <input className="input w-48" placeholder="الاسم" value={mName} onChange={(e) => setMName(e.target.value)} />
      <button className="btn-primary" data-testid="ship-method-save" onClick={addMethod}>إضافة طريقة</button></div>
    <div className="grid sm:grid-cols-5 gap-2 mb-3">
      <select className="input" value={mId} onChange={(e) => setMId(Number(e.target.value))}><option value={0}>الطريقة</option>{[...methods, ...extraMethods].map((m) => <option key={m.shippingMethodId} value={m.shippingMethodId}>{m.name}</option>)}</select>
      <select className="input" value={from} onChange={(e) => setFrom(Number(e.target.value))}><option value={0}>من مدينة</option>{cities.map((c) => <option key={c.cityId} value={c.cityId}>{c.name}</option>)}</select>
      <select className="input" value={to} onChange={(e) => setTo(Number(e.target.value))}><option value={0}>إلى مدينة</option>{cities.map((c) => <option key={c.cityId} value={c.cityId}>{c.name}</option>)}</select>
      <input className="input" type="number" value={rate} onChange={(e) => setRate(Number(e.target.value))} placeholder="السعر" />
      <button className="btn-primary" data-testid="ship-rate-save" onClick={addRate}>إضافة سعر</button>
    </div>
    <table className="table w-full"><thead><tr><th>الطريقة</th><th>من</th><th>إلى</th><th>السعر</th></tr></thead><tbody>
      {rates.map((r) => <tr key={r.shippingRateId}><td>{r.methodName}</td><td>{r.fromCityName}</td><td>{r.toCityName}</td><td>{formatMoney(r.rate)}</td></tr>)}
    </tbody></table>
  </div>;
}

/* ── G7: استثناء مطابقة فاتورة شراء ── */
export function ExceptionModal({ invoiceId, onClose, onDone }: { invoiceId: number; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(''); const [links, setLinks] = useState([{ receiptLineId: 0, qty: 1 }]);
  const [error, setError] = useState(''); const [saving, setSaving] = useState(false);
  async function save() {
    setError('');
    if (!reason.trim()) { setError('سبب الاستثناء إلزامي'); return; }
    setSaving(true);
    try { await apiFetch(`/purchases/invoices/${invoiceId}/exception`, { method: 'POST', body: { reason, links } }); onDone(); onClose(); }
    catch (e: any) { setError(e?.message ?? 'تعذر اعتماد الاستثناء'); }
    finally { setSaving(false); }
  }
  return <Modal title={`استثناء مطابقة الفاتورة #${invoiceId}`} onClose={onClose} testid="exception-modal">
    {error && <p className="text-sm text-rose-600" data-testid="ex-error">{error}</p>}
    <label className="text-sm">السبب<input className="input w-full mt-1" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="ex-reason" /></label>
    <table className="table w-full mt-3"><thead><tr><th>رقم سطر الاستلام</th><th>الكمية</th><th></th></tr></thead><tbody>
      {links.map((l, i) => <tr key={i}><td><input className="input w-32" type="number" value={l.receiptLineId} onChange={(e) => setLinks((a) => a.map((x, j) => j === i ? { ...x, receiptLineId: Number(e.target.value) } : x))} /></td>
        <td><input className="input w-24" type="number" step="0.001" value={l.qty} onChange={(e) => setLinks((a) => a.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) } : x))} /></td>
        <td><button className="text-rose-600 text-xs" onClick={() => setLinks((a) => a.filter((_, j) => j !== i))}>حذف</button></td></tr>)}
    </tbody></table>
    <button className="btn-soft mt-2 text-xs" onClick={() => setLinks((a) => [...a, { receiptLineId: 0, qty: 1 }])}>+ سطر</button>
    <div className="flex gap-2 mt-4"><button className="btn-primary" data-testid="ex-save" disabled={saving} onClick={save}>اعتماد الاستثناء</button><button className="btn-soft" onClick={onClose}>إلغاء</button></div>
  </Modal>;
}

/* ── G8: تحويل بين حسابات الخزينة ── */
export function TreasuryTransferModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { rows: accounts } = useLoad<any>('/treasury/accounts');
  const [from, setFrom] = useState(0); const [to, setTo] = useState(0); const [amount, setAmount] = useState(0);
  const [desc, setDesc] = useState(''); const [error, setError] = useState(''); const [saving, setSaving] = useState(false);
  async function save() {
    setError('');
    if (!from || !to || from === to || !(amount > 0)) { setError('اختر حسابين مختلفين ومبلغًا صحيحًا'); return; }
    setSaving(true);
    try { await apiFetch('/treasury/transfer', { method: 'POST', body: { fromAccountId: from, toAccountId: to, amount, description: desc } }); onDone(); onClose(); }
    catch (e: any) { setError(e?.message ?? 'تعذر التحويل'); }
    finally { setSaving(false); }
  }
  const sel = (v: number, set: (n: number) => void, tid: string) => <select className="input w-full mt-1" data-testid={tid} value={v} onChange={(e) => set(Number(e.target.value))}>
    <option value={0}>—</option>{accounts.map((a) => <option key={a.cashAccountId} value={a.cashAccountId}>{a.name}</option>)}</select>;
  return <Modal title="تحويل بين حسابات الخزينة" onClose={onClose} testid="transfer-modal">
    {error && <p className="text-sm text-rose-600" data-testid="tr-error">{error}</p>}
    <div className="grid sm:grid-cols-2 gap-3">
      <label className="text-sm">من<>{sel(from, setFrom, 'tr-from')}</></label>
      <label className="text-sm">إلى<>{sel(to, setTo, 'tr-to')}</></label>
      <label className="text-sm">المبلغ<input className="input w-full mt-1" type="number" step="0.01" data-testid="tr-amount" value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></label>
      <label className="text-sm">البيان<input className="input w-full mt-1" value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
    </div>
    <button className="btn-primary mt-4" data-testid="tr-save" disabled={saving} onClick={save}>{saving ? 'جارٍ التحويل…' : 'تسجيل التحويل'}</button>
  </Modal>;
}

/* ── G10: راتب مفرد ── */
export function SalaryModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { rows: employees } = useLoad<any>('/hr/employees');
  const [f, setF] = useState<any>({ employeeId: 0, periodMonth: new Date().toISOString().slice(0, 7), basicSalary: 0, allowances: 0, overtimeAmount: 0, bonus: 0, deductions: 0, insuranceEmployee: 0, insuranceEmployer: 0, advanceDeduction: 0 });
  const [error, setError] = useState(''); const [saving, setSaving] = useState(false);
  const put = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  async function save() {
    setError('');
    if (!f.employeeId || !/^\d{4}-\d{2}$/.test(f.periodMonth)) { setError('اختر الموظف والشهر'); return; }
    setSaving(true);
    try { await apiFetch('/hr/salary', { method: 'POST', body: f }); onDone(); onClose(); }
    catch (e: any) { setError(e?.message ?? 'تعذر تسجيل الراتب'); }
    finally { setSaving(false); }
  }
  return <Modal title="صرف راتب مفرد" onClose={onClose} testid="salary-modal">
    {error && <p className="text-sm text-rose-600" data-testid="sal-error">{error}</p>}
    <div className="grid sm:grid-cols-2 gap-3">
      <label className="text-sm">الموظف<select className="input w-full mt-1" data-testid="sal-employee" value={f.employeeId} onChange={(e) => put('employeeId', Number(e.target.value))}>
        <option value={0}>—</option>{employees.map((e) => <option key={e.employeeId} value={e.employeeId}>{e.fullName ?? e.name}</option>)}</select></label>
      <label className="text-sm">الشهر<input className="input w-full mt-1" type="month" value={f.periodMonth} onChange={(e) => put('periodMonth', e.target.value)} /></label>
      {['basicSalary', 'allowances', 'overtimeAmount', 'bonus', 'deductions', 'insuranceEmployee', 'insuranceEmployer', 'advanceDeduction'].map((k) => (
        <label key={k} className="text-sm">{k}<input className="input w-full mt-1" type="number" step="0.01" value={f[k]} onChange={(e) => put(k, Number(e.target.value))} /></label>
      ))}
    </div>
    <button className="btn-primary mt-4" data-testid="sal-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'تسجيل الراتب'}</button>
  </Modal>;
}

/* ── G1: إنشاء عرض سعر / أمر بيع ── */
export function DocumentCreateModal({ kind, onClose, onDone }: { kind: 'quotations' | 'orders'; onClose: () => void; onDone: () => void }) {
  const { rows: parties } = useLoad<any>('/parties?type=1&pageSize=500');
  const { rows: items } = useLoad<any>('/items?pageSize=500');
  const { rows: warehouses } = useLoad<any>('/catalog/warehouses');
  const [partyId, setPartyId] = useState(0);
  const [warehouseId, setWarehouseId] = useState(0);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState([{ itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }]);
  const [error, setError] = useState(''); const [saving, setSaving] = useState(false);
  const patch = (i: number, k: string, v: any) => setLines((a) => a.map((l, j) => j === i ? { ...l, [k]: v } : l));
  async function save() {
    setError('');
    if (!partyId) { setError('اختر العميل'); return; }
    if (lines.some((l) => !l.itemId || !(l.quantity > 0))) { setError('أضف صنفًا بكمية صحيحة'); return; }
    setSaving(true);
    try {
      const body: any = { partyId, lines: lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxPct: Number(l.taxPct) })) };
      if (kind === 'orders') { body.orderType = 1; body.warehouseId = warehouseId || undefined; body.orderDate = date; }
      else { body.quotationDate = date; }
      await apiFetch('/' + kind, { method: 'POST', body });
      onDone(); onClose();
    } catch (e: any) { setError(e?.message ?? 'تعذر حفظ المستند'); }
    finally { setSaving(false); }
  }
  return <Modal title={kind === 'orders' ? 'أمر بيع جديد' : 'عرض سعر جديد'} onClose={onClose} testid="document-create-modal">
    {error && <p className="text-sm text-rose-600" data-testid="dc-error">{error}</p>}
    <div className="grid sm:grid-cols-3 gap-3 mb-3">
      <label className="text-sm">العميل<select className="input w-full mt-1" data-testid="dc-party" value={partyId} onChange={(e) => setPartyId(Number(e.target.value))}>
        <option value={0}>—</option>{parties.map((p) => <option key={p.partyId} value={p.partyId}>{p.name}</option>)}</select></label>
      {kind === 'orders' && <label className="text-sm">المخزن<select className="input w-full mt-1" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}>
        <option value={0}>الافتراضي</option>{warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}</select></label>}
      <label className="text-sm">التاريخ<input className="input w-full mt-1" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
    </div>
    <table className="table w-full"><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>ضريبة %</th><th></th></tr></thead><tbody>
      {lines.map((l, i) => <tr key={i}>
        <td><select className="input py-1 text-xs w-full" data-testid={'dc-item-' + i} value={l.itemId} onChange={(e) => { const it = items.find((x) => x.itemId === Number(e.target.value)); patch(i, 'itemId', Number(e.target.value)); if (it) patch(i, 'unitPrice', Number(it.sellPrice ?? 0)); }}>
          <option value={0}>—</option>{items.map((it) => <option key={it.itemId} value={it.itemId}>{it.name} ({it.code})</option>)}</select></td>
        <td><input className="input py-1 text-xs w-24" type="number" step="0.001" value={l.quantity} onChange={(e) => patch(i, 'quantity', Number(e.target.value))} /></td>
        <td><input className="input py-1 text-xs w-28" type="number" step="0.01" value={l.unitPrice} onChange={(e) => patch(i, 'unitPrice', Number(e.target.value))} /></td>
        <td><input className="input py-1 text-xs w-20" type="number" step="0.01" value={l.taxPct} onChange={(e) => patch(i, 'taxPct', Number(e.target.value))} /></td>
        <td><button className="text-rose-600 text-xs" onClick={() => setLines((a) => a.filter((_, j) => j !== i))}>حذف</button></td>
      </tr>)}</tbody></table>
    <button className="btn-soft mt-3 text-xs" onClick={() => setLines((a) => [...a, { itemId: 0, unitId: 1, quantity: 1, unitPrice: 0, taxPct: 14 }])}>+ سطر</button>
    <div className="flex gap-2 mt-4"><button className="btn-primary" data-testid="dc-save" disabled={saving} onClick={save}>{saving ? 'جارٍ الحفظ…' : 'حفظ'}</button><button className="btn-soft" onClick={onClose}>إلغاء</button></div>
  </Modal>;
}

/* ── G4: استيراد أذون المخازن / سندات الجرد ── */
export function ImportPanel({ mode, voucherId, onDone }: { mode: 'voucher' | 'count'; voucherId?: number; onDone?: () => void }) {
  const { rows: warehouses } = useLoad<any>('/catalog/warehouses');
  const [warehouseId, setWarehouseId] = useState(0);
  const [voucherType, setVoucherType] = useState(3);
  const [text, setText] = useState(''); const [fileName, setFileName] = useState('');
  const [countId, setCountId] = useState(voucherId ?? 0);
  const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  async function pick(e: any) {
    const file = e.target.files?.[0]; if (!file) return;
    setFileName(file.name); setText(await file.text());
  }
  async function run() {
    setMsg('');
    if (!text.trim() || (mode === 'voucher' && !warehouseId)) { setMsg('اختر ملفًا' + (mode === 'voucher' ? ' ومخزنًا' : '')); return; }
    setBusy(true);
    try {
      if (mode === 'voucher') await apiFetch('/stock-vouchers/import-csv', { method: 'POST', body: { warehouseId, voucherType, csv: text } });
      else await apiFetch(`/stock-counts/${countId}/import`, { method: 'POST', body: { rows: text.trim().split(/\r?\n/).slice(1).map((l: string) => l.split(',')).filter((r: string[]) => r.length > 1).map((r: string[]) => ({ item_code: r[0]?.trim(), expected_qty: Number(r[1] ?? 0), actual_qty: Number(r[2] ?? r[1] ?? 0), unit_cost: Number(r[3] ?? 0) })) } });
      setMsg('تم الاستيراد بنجاح'); setText(''); onDone?.();
    } catch (e: any) { setMsg(e?.message ?? 'فشل الاستيراد'); }
    finally { setBusy(false); }
  }
  return <div className="card p-4 mt-4" data-testid={'import-' + mode}>
    <div className="card-title"><span>{mode === 'voucher' ? 'استيراد أذون مخزن (CSV)' : 'استيراد سطور سند الجرد (Excel/CSV)'}</span></div>
    {mode === 'voucher' && <div className="flex gap-2 mb-2">
      <select className="input w-44" data-testid="import-warehouse" value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))}><option value={0}>المخزن</option>{warehouses.map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.name}</option>)}</select>
      <select className="input w-44" value={voucherType} onChange={(e) => setVoucherType(Number(e.target.value))}><option value={1}>وارد</option><option value={2}>صادر</option><option value={3}>تالف</option><option value={4}>افتتاحي</option></select>
    </div>}
    {mode === 'count' && !voucherId && <label className="text-sm block mb-2">رقم سند الجرد<input className="input w-32" type="number" value={countId} onChange={(e) => setCountId(Number(e.target.value))} data-testid="import-count-id" /></label>}
    <input type="file" accept=".csv,.txt,.xlsx" onChange={pick} data-testid={'import-file-' + mode} className="text-xs mb-2" />
    {fileName && <span className="text-xs text-slate-500 mr-2">{fileName}</span>}
    <button className="btn-primary" data-testid={'import-run-' + mode} disabled={busy} onClick={run}>{busy ? 'جارٍ الاستيراد…' : 'استيراد'}</button>
    {msg && <p className={'text-sm mt-2 ' + (msg.includes('نجاح') ? 'text-emerald-600' : 'text-rose-600')} data-testid={'import-msg-' + mode}>{msg}</p>}
    {mode === 'voucher' && <p className="text-[11px] text-slate-400 mt-2">الرأس: item_code,quantity,unit_cost,serial_no,expiry_date</p>}
  </div>;
}
