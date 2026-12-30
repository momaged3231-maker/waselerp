'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

/**
 * Currencies — the company's currency, and the rate history it kept.
 *
 * F9 — the currency belongs to the COMPANY. It is chosen once, before the
 * first document, and everything the company does (prices, drawers, invoices,
 * reports) is in it. A company that trades in another currency runs another
 * company, so this screen shows one currency and, when it can no longer be
 * changed, the reason — not a per-document picker.
 */
export default function CurrenciesScreen() {
  const [company, setCompany] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [rates, setRates] = useState<any[]>([]);
  const [pick, setPick] = useState('');
  const [form, setForm] = useState({ currencyCode: '', name: '', symbol: '' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [info, list, history] = await Promise.all([
        apiFetch<any>('/accounting/company-currency').catch(() => null),
        apiFetch<any[]>('/accounting/currencies'),
        apiFetch<any>('/accounting/currency-rates').catch(() => ({ rates: [] })),
      ]);
      setRows(list ?? []);
      setRates(history?.rates ?? []);
      // A screen that cannot read the lock keeps working: the API still
      // refuses the change, and its message explains why.
      setCompany(info ?? (list ?? []).find((row) => row.isBase) ?? null);
      setError('');
    } catch (e: any) {
      setError(e?.message ?? 'تعذر التحميل');
    }
  }

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function setAsCompanyCurrency() {
    const code = pick.trim().toUpperCase();
    if (!code) { setError('اختر العملة أولًا'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch('/accounting/currencies', {
        method: 'POST',
        body: { currencyCode: code, name: (rows.find((r) => r.currencyCode === code)?.name) ?? code, isBase: true },
      });
      setMessage(`تم تعيين ${code} عملةً للشركة — كل الأسعار والخزائن والمستندات ستكون بها`);
      setPick('');
      await load();
    } catch (e: any) {
      setError(e?.message ?? 'تعذر تغيير عملة الشركة');
    } finally { setBusy(false); }
  }

  async function addCurrency(event: React.FormEvent) {
    event.preventDefault();
    const code = form.currencyCode.trim().toUpperCase();
    if (!code) { setError('كود العملة مطلوب'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch('/accounting/currencies', {
        method: 'POST',
        body: { currencyCode: code, name: form.name.trim() || code, symbol: form.symbol.trim() || null },
      });
      setMessage(`تمت إضافة ${code} إلى قائمة العملات`);
      setForm({ currencyCode: '', name: '', symbol: '' });
      await load();
    } catch (e: any) {
      setError(e?.message ?? 'تعذر إضافة العملة');
    } finally { setBusy(false); }
  }

  const locked = !!company?.locked;
  const companyCode = String(company?.currencyCode ?? 'EGP').toUpperCase();
  const others = rows.filter((row) => String(row.currencyCode).toUpperCase() !== companyCode);

  return (
    <div className="space-y-4">
      <div className="card p-5" data-testid="company-currency">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="text-xs font-extrabold text-slate-500 mb-1">عملة الشركة</div>
            <div className="flex items-baseline gap-3">
              <span className="font-mono text-2xl font-extrabold text-brand-700" dir="ltr">{companyCode}</span>
              <span className="text-slate-600">{company?.name ?? ''}</span>
              {company?.symbol && <span className="text-slate-400" dir="ltr">{company.symbol}</span>}
            </div>
            <div className="text-xs text-slate-500 mt-2 leading-6">
              كل الأسعار والخزائن والفواتير والتقارير بعملة الشركة. تُختار قبل أول مستند، ولا تُغيَّر بعده.
            </div>
          </div>
          <div className="min-w-[260px]">
            {locked ? (
              <div className="rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-6 px-3 py-2" data-testid="company-currency-locked">
                عملة الشركة مقفلة — لا يمكن تغييرها بعد وجود مستندات (فواتير أو سندات أو حركات خزينة)، لأن كل المبالغ محفوظة بالعملة الحالية.
                <div className="font-bold mt-1">الشركة التي تعمل بعملة أخرى تُفتح كشركة منفصلة.</div>
              </div>
            ) : (
              <div className="space-y-2">
                <label className="label">تغيير عملة الشركة (متاح قبل أول مستند)</label>
                <select className="input" value={pick} onChange={(e) => setPick(e.target.value)} data-testid="company-currency-pick">
                  <option value="">— اختر —</option>
                  {others.map((row) => (
                    <option key={row.currencyCode} value={row.currencyCode}>{row.currencyCode} — {row.name}</option>
                  ))}
                </select>
                <button type="button" className="btn-primary w-full" onClick={setAsCompanyCurrency} disabled={busy || !pick}>
                  تعيين كعملة الشركة
                </button>
              </div>
            )}
          </div>
        </div>
        {error && <div className="text-xs text-rose-600 mt-3">{error}</div>}
        {message && <div className="text-xs text-emerald-700 mt-3">{message}</div>}
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <div className="card lg:col-span-2">
          <div className="card-title">
            <span>العملات المسجّلة ({rows.length})</span>
            <span className="text-xs font-normal text-slate-500">القائمة مرجعية — العملة المستخدمة هي عملة الشركة أعلاه</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>الكود</th><th>الاسم</th><th>الرمز</th><th>عملة الشركة</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.currencyCode}>
                    <td className="font-mono text-xs font-bold">{row.currencyCode}</td>
                    <td>{row.name}</td>
                    <td dir="ltr" className="text-right">{row.symbol ?? '—'}</td>
                    <td>{String(row.currencyCode).toUpperCase() === companyCode
                      ? <span className="badge bg-emerald-50 text-emerald-700">عملة الشركة</span>
                      : '—'}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={4} className="text-center text-slate-400 py-8">لا توجد عملات مسجّلة بعد</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <form className="card p-5 space-y-3 h-fit" onSubmit={addCurrency}>
          <div className="font-bold">إضافة عملة إلى القائمة</div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">الكود</label><input className="input font-mono" required dir="ltr" maxLength={8} placeholder="USD" value={form.currencyCode} onChange={(e) => setForm({ ...form, currencyCode: e.target.value.toUpperCase() })} /></div>
            <div><label className="label">الرمز</label><input className="input" dir="ltr" placeholder="$" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })} /></div>
          </div>
          <div><label className="label">الاسم</label><input className="input" placeholder="دولار أمريكي" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <button type="submit" className="btn-primary w-full" disabled={busy}>إضافة</button>
          <div className="text-[11px] text-slate-400 leading-5">إضافة عملة لا تغيّر عملة الشركة — التغيير يتم من أعلى الشاشة، وقبل أول مستند فقط.</div>
        </form>
      </div>

      <div className="card">
        <div className="card-title">
          <span>سجل أسعار الصرف</span>
          <span className="text-xs font-normal text-slate-500">سجل مرجعي لما سُجّل سابقًا — لا يدخل في أي مستند جديد</span>
        </div>
        <div className="table-wrap max-h-[420px] overflow-auto">
          <table className="table">
            <thead><tr><th>العملة</th><th>التاريخ</th><th>السعر مقابل {companyCode}</th><th>المصدر</th><th>سجّله</th></tr></thead>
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
              {rates.length === 0 && <tr><td colSpan={5} className="text-center text-slate-400 py-8">لا يوجد سجل أسعار</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
