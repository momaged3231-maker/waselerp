'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api';

const empty = { currencyCode: '', name: '', symbol: '', rate: 1, isBase: false };

/**
 * Currencies + exchange rates — moved here from accounting (definitions hub).
 *
 * A rate is a fact with a date: a document is converted at the rate of ITS
 * date, so the screen keeps the history and not only one number. The single
 * number on the currency row is just the newest of them.
 */
export default function CurrenciesScreen() {
  const [rows, setRows] = useState<any[]>([]);
  const [form, setForm] = useState<any>(empty);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [rates, setRates] = useState<any[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('EGP');
  const [rateForm, setRateForm] = useState<any>({ currencyCode: '', rateDate: new Date().toISOString().slice(0, 10), rate: '' });
  const [rateError, setRateError] = useState('');
  const [rateMessage, setRateMessage] = useState('');

  async function load() {
    try { setRows(await apiFetch('/accounting/currencies')); setError(''); }
    catch (e: any) { setError(e?.message ?? 'تعذر التحميل'); }
  }
  async function loadRates(code?: string) {
    try {
      const result = await apiFetch(`/accounting/currency-rates${code ? `?currencyCode=${encodeURIComponent(code)}` : ''}`);
      setRates(result?.rates ?? []);
      setBaseCurrency(result?.baseCurrency ?? 'EGP');
      setRateError('');
    } catch (e: any) { setRateError(e?.message ?? 'تعذر تحميل أسعار الصرف'); }
  }
  useEffect(() => { load(); loadRates(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setMessage('');
    const code = String(form.currencyCode ?? '').trim().toUpperCase();
    if (!code) { setError('كود العملة مطلوب'); return; }
    if (!Number(form.rate) || Number(form.rate) <= 0) { setError('سعر الصرف يجب أن يكون أكبر من صفر'); return; }
    try {
      await apiFetch('/accounting/currencies', {
        method: 'POST',
        body: {
          currencyCode: code,
          name: form.name?.trim() || code,
          symbol: form.symbol?.trim() || null,
          rate: Number(form.rate),
          isBase: !!form.isBase,
        },
      });
      setMessage('تم الحفظ (العملة تُنشأ أو تُحدَّث بنفس الكود، والسعر يُضاف بتاريخ اليوم)');
      setForm(empty);
      await load();
      await loadRates();
    } catch (err: any) {
      setError(err?.message ?? 'تعذر الحفظ');
    }
  }

  async function saveRate(event: React.FormEvent) {
    event.preventDefault();
    setRateError('');
    setRateMessage('');
    const code = String(rateForm.currencyCode ?? '').trim().toUpperCase();
    if (!code) { setRateError('اختر العملة'); return; }
    if (!Number(rateForm.rate) || Number(rateForm.rate) <= 0) { setRateError('سعر الصرف يجب أن يكون أكبر من صفر'); return; }
    try {
      await apiFetch('/accounting/currency-rates', {
        method: 'POST',
        body: { currencyCode: code, rateDate: rateForm.rateDate, rate: Number(rateForm.rate) },
      });
      setRateMessage(`تم تسجيل سعر ${code} بتاريخ ${rateForm.rateDate}`);
      setRateForm({ ...rateForm, rate: '' });
      await loadRates(code);
      await load();
    } catch (err: any) {
      setRateError(err?.message ?? 'تعذر حفظ السعر');
    }
  }

  const base = rows.find((row) => row.isBase);
  const foreign = useMemo(() => rows.filter((row) => !row.isBase), [rows]);

  return (
    <div className="space-y-4">
      <div className="grid lg:grid-cols-3 gap-4">
        <div className="card lg:col-span-2">
          <div className="card-title">
            <span>العملات ({rows.length})</span>
            {base && <span className="text-xs font-normal text-slate-500">العملة الأساسية: {base.currencyCode} — كل القيود والأرصدة بهذه العملة</span>}
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الكود</th><th>الاسم</th><th>الرمز</th><th>السعر مقابل الأساس</th><th>الأساسية</th><th></th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.currencyCode}>
                    <td className="font-mono text-xs font-bold">{row.currencyCode}</td>
                    <td>{row.name}</td>
                    <td dir="ltr" className="text-right">{row.symbol ?? '—'}</td>
                    <td className="font-semibold">{Number(row.rate).toFixed(4)}</td>
                    <td>{row.isBase ? <span className="badge bg-emerald-50 text-emerald-700">أساسية</span> : '—'}</td>
                    <td>
                      <button className="text-brand-600 text-xs font-semibold" onClick={() => setForm({ currencyCode: row.currencyCode, name: row.name, symbol: row.symbol ?? '', rate: row.rate, isBase: !!row.isBase })}>تعديل</button>
                      {!row.isBase && (
                        <button className="text-brand-600 text-xs font-semibold mr-3" onClick={() => { setRateForm({ ...rateForm, currencyCode: row.currencyCode }); loadRates(row.currencyCode); }}>الأسعار</button>
                      )}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={6} className="text-center text-slate-400 py-8">لا توجد عملات — أضف عملة الأساس (EGP) أولًا</td></tr>}
              </tbody>
            </table>
          </div>
          {error && <div className="text-xs text-rose-600 px-4 pb-3">{error}</div>}
          {message && <div className="text-xs text-emerald-700 px-4 pb-3">{message}</div>}
        </div>
        <form className="card p-5 space-y-3 h-fit" onSubmit={save}>
          <div className="font-bold">عملة جديدة / تعديل بنفس الكود</div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">الكود</label><input className="input font-mono" required dir="ltr" maxLength={8} placeholder="USD" value={form.currencyCode} onChange={(e) => setForm({ ...form, currencyCode: e.target.value.toUpperCase() })} /></div>
            <div><label className="label">الرمز</label><input className="input" dir="ltr" placeholder="$" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })} /></div>
          </div>
          <div><label className="label">الاسم</label><input className="input" placeholder="دولار أمريكي" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="label">سعر الصرف اليوم (مقابل {baseCurrency})</label><input className="input" type="number" step="0.0001" min="0" dir="ltr" value={form.rate} onChange={(e) => setForm({ ...form, rate: Number(e.target.value) })} /></div>
          <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-brand-600" checked={!!form.isBase} onChange={(e) => setForm({ ...form, isBase: e.target.checked })} />العملة الأساسية للنظام</label>
          <div className="text-[11px] text-slate-400 leading-5">حفظ بنفس الكود يُحدّث الاسم/الرمز/السعر ويضيف السعر بتاريخ اليوم إلى السجل. لا يمكن تغيير العملة الأساسية بعد وجود قيود مرحّلة.</div>
          <button type="submit" className="btn-primary w-full">حفظ</button>
          {form.currencyCode && <button type="button" className="btn-soft w-full" onClick={() => setForm(empty)}>إلغاء</button>}
        </form>
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <div className="card lg:col-span-2">
          <div className="card-title">
            <span>سجل أسعار الصرف</span>
            <span className="text-xs font-normal text-slate-500">الفاتورة تُحوَّل بسعر تاريخها — لا بسعر اليوم</span>
          </div>
          <div className="table-wrap max-h-[420px] overflow-auto">
            <table className="table">
              <thead><tr><th>العملة</th><th>التاريخ</th><th>السعر مقابل {baseCurrency}</th><th>المصدر</th><th>سجّله</th></tr></thead>
              <tbody>
                {rates.map((row) => (
                  <tr key={`${row.currencyCode}-${row.rateDate}`}>
                    <td className="font-mono text-xs font-bold">{row.currencyCode}</td>
                    <td dir="ltr" className="text-right">{row.rateDate}</td>
                    <td className="font-semibold">{Number(row.rate).toFixed(4)}</td>
                    <td className="text-xs text-slate-500">{row.source === 'screen' ? 'شاشة العملات' : row.source === 'seed' ? 'ترحيل' : row.source ?? '—'}</td>
                    <td className="text-xs text-slate-500">{row.createdByName ?? '—'}</td>
                  </tr>
                ))}
                {rates.length === 0 && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا يوجد سجل أسعار بعد</td></tr>}
              </tbody>
            </table>
          </div>
          {rateError && <div className="text-xs text-rose-600 px-4 pb-3">{rateError}</div>}
          {rateMessage && <div className="text-xs text-emerald-700 px-4 pb-3">{rateMessage}</div>}
        </div>
        <form className="card p-5 space-y-3 h-fit" onSubmit={saveRate}>
          <div className="font-bold">إضافة سعر بتاريخ</div>
          <div>
            <label className="label">العملة</label>
            <select className="input" value={rateForm.currencyCode} onChange={(e) => { setRateForm({ ...rateForm, currencyCode: e.target.value }); loadRates(e.target.value); }}>
              <option value="">— اختر —</option>
              {foreign.map((row) => <option key={row.currencyCode} value={row.currencyCode}>{row.currencyCode} — {row.name}</option>)}
            </select>
          </div>
          <div><label className="label">التاريخ</label><input className="input" type="date" dir="ltr" value={rateForm.rateDate} onChange={(e) => setRateForm({ ...rateForm, rateDate: e.target.value })} /></div>
          <div><label className="label">السعر (1 {rateForm.currencyCode || 'عملة'} = ؟ {baseCurrency})</label><input className="input" type="number" step="0.0001" min="0" dir="ltr" value={rateForm.rate} onChange={(e) => setRateForm({ ...rateForm, rate: e.target.value })} /></div>
          <button type="submit" className="btn-primary w-full">تسجيل السعر</button>
          <div className="text-[11px] text-slate-400 leading-5">تسجيل سعر جديد لا يغيّر فاتورة صادرة: كل مستند يحتفظ بسعر تاريخه، وتعديل السعر يؤثر على المستندات الجديدة فقط.</div>
        </form>
      </div>
    </div>
  );
}
