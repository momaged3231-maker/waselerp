'use client';

import { useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import AttachmentsPanel from '@/components/AttachmentsPanel';
import NewPurchaseInvoiceModal from '@/components/purchases/NewPurchaseInvoiceModal';
import { printReceipt, agentHealth } from '@/lib/print';
import ThermalReceipt, { ThermalReceiptData } from '@/components/ThermalReceipt';
import { CreditNoteModal, ExceptionModal } from '@/components/GapForms';
import { apiFetch, formatMoney } from '@/lib/api';
import { formatDocumentDateTime, useDisplayTimezone } from '@/lib/time';

const TYPES = [
  { value: 0, label: 'الكل' },
  { value: 1, label: 'مبيعات' },
  { value: 2, label: 'مشتريات' },
  { value: 3, label: 'مرتجع مبيعات' },
  { value: 4, label: 'مرتجع مشتريات' },
];

export default function InvoicesPage() {
  const [rows, setRows] = useState<any[]>([]);
  const [totals, setTotals] = useState<any>(null);
  // Deep link: /invoices?type=3 opens the sales-return view. Read it into the
  // initial state, not in an effect: an effect runs after the first load and
  // only moved the dropdown while the table still listed every invoice.
  const [type, setType] = useState<number>(() => {
    if (typeof window === 'undefined') return 1;
    const raw = new URLSearchParams(window.location.search).get('type');
    const parsed = Number(raw);
    return raw !== null && TYPES.some((row) => row.value === parsed) ? parsed : 1;
  });
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [match, setMatch] = useState<any>(null);
  const [matchBusy, setMatchBusy] = useState(false);
  const [matchError, setMatchError] = useState('');
  const [editing, setEditing] = useState(false);
  const [editLines, setEditLines] = useState<any[]>([]);
  const [editError, setEditError] = useState('');
  const [zatca, setZatca] = useState<any>(null);
  const [zatcaMessage, setZatcaMessage] = useState('');
  const [creatingPurchase, setCreatingPurchase] = useState(false);
  const [creditNote, setCreditNote] = useState<any>(null);
  const [exceptionFor, setExceptionFor] = useState<number | null>(null);
  const [loadError, setLoadError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [printDoc, setPrintDoc] = useState<any>(null);
  // F10 — the images the printed invoice carries (company default or the
  // station's own). Both may be empty: then the page prints exactly as before.
  const [printCtx, setPrintCtx] = useState<any>(null);
  // The 80mm/58mm receipt: the browser is the printer when the agent is offline.
  const [thermalDoc, setThermalDoc] = useState<ThermalReceiptData | null>(null);
  const [printNote, setPrintNote] = useState('');
  const timeZone = useDisplayTimezone();

  // F4 — a foreign-currency invoice keeps its own amounts for the customer.
  // The API stores the books in the base currency, so the screen shows the
  // document figures (and the rate) whenever the document was issued in
  // another currency, and the base figures stay visible underneath.
  const fxHeader = detail?.header;
  const isFx = Number(fxHeader?.exchangeRate ?? 1) !== 1;
  const fxMoney = (base: any, foreign: any) => (
    isFx ? formatMoney(foreign ?? base, fxHeader?.currencyCode) : formatMoney(base)
  );

  async function load(overrideType?: number) {
    try {
      const query = new URLSearchParams({ type: String(overrideType ?? type), pageSize: '100' });
      if (search) query.set('search', search);
      if (from) query.set('from', from);
      if (to) query.set('to', to);
      const data = await apiFetch<any>(`/sales/invoices?${query.toString()}`);
      setRows(data.items ?? []);
      setTotals(data.totals ?? null);
      setLoadError('');
    } catch (e: any) {
      setLoadError(e?.message ?? 'تعذر تحميل الفواتير');
    }
  }

  useEffect(() => { load(); }, []);

  async function open(id: number) {
    const loaded = await apiFetch(`/sales/invoices/${id}`);
    setDetail(loaded);
    setZatca(null);
    setZatcaMessage('');
    setEditing(false);
    setEditError('');
    setEditLines((loaded.lines ?? []).map((line: any) => ({
      itemId: line.itemId,
      unitId: line.unitId,
      quantity: Number(line.quantity),
      unitPrice: Number(line.unitPrice),
      discountPct: Number(line.discountPct),
      taxPct: Number(line.taxPct),
    })));
  }

  async function saveEdit() {
    if (!detail) return;
    setEditError('');
    try {
      await apiFetch(`/sales/invoices/${detail.header.invoiceId}`, {
        method: 'PUT',
        body: {
          invoiceType: detail.header.invoiceType,
          branchId: detail.header.branchId,
          warehouseId: detail.header.warehouseId,
          partyId: detail.header.partyId ?? undefined,
          paymentType: detail.header.paymentType,
          cashAccountId: detail.header.cashAccountId ?? undefined,
          paidAmount: Number(detail.header.paidAmount),
          payments: (detail.payments ?? []).map((payment: any) => ({
            method: payment.method,
            amount: Number(payment.amount),
            cashAccountId: payment.cashAccountId,
            referenceNo: payment.referenceNo ?? undefined,
          })),
          couponCode: detail.header.couponCode ?? undefined,
          notes: detail.header.notes ?? undefined,
          lines: editLines,
        },
      });
      await open(detail.header.invoiceId);
      await load();
    } catch (error: any) {
      setEditError(error?.message ?? 'تعذر حفظ التعديل');
    }
  }

  async function loadMatch(id: number) {
    setMatchError(''); setMatchBusy(true);
    try {
      setMatch(await apiFetch(`/purchases/invoices/${id}/match`));
    } catch (e: any) {
      setMatchError(e?.message ?? 'تعذر تحميل المطابقة');
    } finally {
      setMatchBusy(false);
    }
  }

  async function editInvoice(id: number) {
    await open(id);
    setEditing(true);
  }

  async function printInvoice(id: number) {
    setPrintNote('');
    try {
      const detail = await apiFetch<any>(`/sales/invoices/${id}`);
      const ctx = await apiFetch<any>('/sales/print-context');
      const paper = ctx?.receiptPaperSize ?? 'thermal80';
      const thermal = paper !== 'a4' && paper !== 'a5';
      const health = thermal ? await agentHealth() : null;
      if (thermal && health?.ok) {
        await printReceipt({
          store: { name: ctx.companyName || 'واصل ERP', address: ctx.companyAddress ?? '', phone: ctx.companyPhone ?? '', taxNumber: ctx.taxNumber ?? '' },
          header: detail.header, lines: detail.lines,
          footer: ctx.invoiceFooter || 'شكراً لتعاملكم معنا',
          logo: ctx.logoUrl || undefined,
          showTax: ctx.showTaxOnReceipt !== false, taxName: ctx.taxName || 'الضريبة',
          showBranch: ctx.receiptShowBranchName !== false, showParty: ctx.receiptShowPartyName !== false,
          showTotals: ctx.receiptShowTotals !== false,
        }, ctx.defaultPrinter ? { type: 'windows' as const, name: ctx.defaultPrinter } : undefined,
        { width: Number(ctx.receiptWidth) || (paper === 'thermal58' ? 32 : 42), copies: Number(ctx.receiptCopies ?? 1) });
        setPrintNote('تم إرسال الفاتورة للطباعة');
        return;
      }
      if (thermal) {
        // 80mm/58mm paper: the browser prints a receipt, never an A4 page.
        setPrintDoc(null);
        setPrintCtx(null);
        setThermalDoc({
          store: {
            name: ctx.companyName || 'واصل ERP',
            address: ctx.companyAddress ?? '',
            phone: ctx.companyPhone ?? '',
            taxNumber: ctx.taxNumber ?? '',
          },
          logo: ctx.logoUrl || undefined,
          header: detail.header,
          lines: detail.lines,
          footer: ctx.invoiceFooter || 'شكراً لتعاملكم معنا',
          showTax: ctx.showTaxOnReceipt !== false,
          taxName: ctx.taxName || 'الضريبة',
          showBranch: ctx.receiptShowBranchName !== false,
          showParty: ctx.receiptShowPartyName !== false,
          showTotals: ctx.receiptShowTotals !== false,
          dateText: formatDocumentDateTime(detail.header.invoiceDate, detail.header.createdAt, timeZone),
          paperSize: paper,
        });
        setTimeout(() => window.print(), 80);
        return;
      }
      setThermalDoc(null);
      setPrintCtx(ctx);
      setPrintDoc(detail);
      setTimeout(() => window.print(), 80);
    } catch (e: any) { setPrintNote(e?.message ?? 'تعذر طباعة الفاتورة'); }
  }

  async function cancelInvoice() {
    if (!detail) return;
    setCancelBusy(true); setCancelError('');
    try {
      const path = detail.header.invoiceType === 2
        ? `/purchases/invoices/${detail.header.invoiceId}/cancel`
        : `/sales/invoices/${detail.header.invoiceId}/cancel`;
      await apiFetch(path, { method: 'POST' });
      setConfirmCancel(false);
      const fresh = await apiFetch<any>(`/sales/invoices/${detail.header.invoiceId}`);
      setDetail(fresh);
      await load();
    } catch (e: any) { setCancelError(e?.message ?? 'تعذر إلغاء الفاتورة'); }
    finally { setCancelBusy(false); }
  }

  async function zatcaGenerate(invoiceType: 1 | 2) {
    if (!detail) return;
    setZatcaMessage('');
    try {
      const result = await apiFetch(`/zatca/invoices/${detail.header.invoiceId}/generate`, {
        method: 'POST',
        body: { invoiceType },
      });
      setZatca(result);
    } catch (error: any) {
      setZatcaMessage(error?.message ?? 'تعذر توليد المستند');
    }
  }

  async function zatcaSubmit() {
    if (!detail) return;
    setZatcaMessage('');
    try {
      const result = await apiFetch(`/zatca/invoices/${detail.header.invoiceId}/submit`, { method: 'POST' });
      setZatcaMessage(result.ok ? 'تم الإرسال والموافقة من ZATCA' : `تم الإرسال — الرد: ${JSON.stringify(result.response)}`);
    } catch (error: any) {
      setZatcaMessage(error?.message ?? 'تعذر الإرسال');
    }
  }

  return (
    <AppShell title="الفواتير">
      <div className="card">
        <div className="card-title flex-wrap gap-2">
          <span>الفواتير ({rows.length})</span>
          <button className="btn-primary" data-testid="new-purchase-invoice" onClick={() => setCreatingPurchase(true)}>+ فاتورة مشتريات جديدة</button>
          <div className="flex flex-wrap gap-2">
            <select data-testid="invoice-type" className="input w-36 py-1.5" value={type} onChange={(e) => { const v = Number(e.target.value); setType(v); void load(v); }}>
              {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <input className="input w-40 py-1.5" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input className="input w-40 py-1.5" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            <input className="input w-40 py-1.5" placeholder="رقم / عميل" value={search}
              onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} />
            <button className="btn-soft" onClick={() => void load()}>بحث</button>
          </div>
        </div>

        {loadError && <div className="px-5 py-3 bg-rose-50 text-rose-700 text-sm border-b border-rose-200" data-testid="inv-load-error">{loadError}</div>}
        {totals && (
          <div className="px-5 py-3 bg-slate-50 flex gap-6 text-sm font-semibold text-slate-600">
            <span>الإجمالي: {formatMoney(totals.total)}</span>
            <span>المحصّل: {formatMoney(totals.paid)}</span>
            <span>المتبقي: {formatMoney(Number(totals.total) - Number(totals.paid))}</span>
          </div>
        )}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>رقم الفاتورة</th><th>النوع</th><th>التاريخ والوقت</th><th>العميل</th>
                <th>الفرع</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.invoiceId}>
                  <td className="font-mono text-xs font-bold">{row.invoiceNo}</td>
                  <td>
                    <span className={`badge ${row.invoiceType === 1 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                      {TYPES.find((t) => t.value === row.invoiceType)?.label}
                    </span>
                  </td>
                  <td className="whitespace-nowrap">{formatDocumentDateTime(row.invoiceDate, row.createdAt, timeZone)}</td>
                  <td>{row.partyName ?? 'عميل نقدي'}</td>
                  <td className="text-slate-500">{row.branchName}</td>
                  <td className="font-bold">
                    {formatMoney(row.totalAmount)}
                    {Number(row.exchangeRate ?? 1) !== 1 && (
                      <div className="text-[10px] font-normal text-slate-500">{formatMoney(row.foreignTotalAmount, row.currencyCode)}</div>
                    )}
                  </td>
                  <td className="text-emerald-700">{formatMoney(row.paidAmount)}</td>
                  <td className={Number(row.totalAmount) - Number(row.paidAmount) > 0 ? 'text-rose-600 font-bold' : ''}>
                    {formatMoney(Number(row.totalAmount) - Number(row.paidAmount))}
                  </td>
                  <td className="whitespace-nowrap flex gap-2">
                    <button className="text-brand-600 text-xs font-semibold" data-testid={`inv-row-view-${row.invoiceId}`} onClick={() => open(row.invoiceId)}>عرض</button>
                    <button className="text-blue-600 text-xs font-semibold" data-testid={`inv-row-edit-${row.invoiceId}`} onClick={() => editInvoice(row.invoiceId)}>تعديل</button>
                    <button className="text-emerald-700 text-xs font-semibold" data-testid={`inv-row-print-${row.invoiceId}`} onClick={() => printInvoice(row.invoiceId)}>طباعة</button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={9} className="text-center text-slate-400 py-8">لا توجد فواتير</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {printNote && <div className="px-5 py-2 text-sm text-emerald-700" data-testid="inv-print-note">{printNote}</div>}
      {printDoc && <div className="inv-printable hidden print:block p-6">
        {printCtx?.logoUrl && (
          <img src={printCtx.logoUrl} alt="" className="block mb-3" style={{ height: 64, width: 'auto', maxWidth: 200, objectFit: 'contain' }} />
        )}
        <h1 className="text-xl font-extrabold">{printDoc.header.invoiceNo}</h1>
        <p dir="ltr" className="text-xs text-slate-500">{formatDocumentDateTime(printDoc.header.invoiceDate, printDoc.header.createdAt, timeZone)}</p>
        <table className="table w-full mt-4"><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الضريبة</th><th>الإجمالي</th></tr></thead><tbody>
          {(printDoc.lines ?? []).map((l: any) => <tr key={l.invoiceLineId}><td>{l.itemName}</td><td>{String(l.quantity)}</td><td>{formatMoney(l.unitPrice)}</td><td>{formatMoney(l.taxAmount)}</td><td>{formatMoney(l.lineTotal)}</td></tr>)}
        </tbody></table>
        <div className="mt-4 font-extrabold">الإجمالي: {Number(printDoc.header.exchangeRate ?? 1) !== 1 ? formatMoney(printDoc.header.foreignTotalAmount, printDoc.header.currencyCode) : formatMoney(printDoc.header.totalAmount)}</div>
        {Number(printDoc.header.exchangeRate ?? 1) !== 1 && (
          <div className="text-xs text-slate-500">سعر الصرف {Number(printDoc.header.exchangeRate).toFixed(4)} — القيد بالعملة الأساسية {formatMoney(printDoc.header.totalAmount)}</div>
        )}
        {printCtx?.signatureUrl && (
          <div className="mt-8">
            <img src={printCtx.signatureUrl} alt="" className="block" style={{ height: 56, width: 'auto', maxWidth: 180, objectFit: 'contain' }} />
            <div className="text-xs text-slate-500 mt-1">التوقيع</div>
          </div>
        )}
      </div>}
      <style jsx global>{`@media print { body * { visibility: hidden !important; } .inv-printable, .inv-printable * { visibility: visible !important; } .inv-printable { display: block !important; position: absolute; inset: 0; } @page { size: A4; margin: 12mm; } }`}</style>

      {/* 80mm/58mm: the receipt itself, printed at the paper width. The A4 block
          above stays untouched — it is not even rendered on thermal paper. */}
      {thermalDoc && <div className="thermal-print hidden print:block">
        <ThermalReceipt receipt={thermalDoc} />
      </div>}
      {thermalDoc && <style>{`@media print {
        body * { visibility: hidden !important; }
        .thermal-print, .thermal-print * { visibility: visible !important; }
        .thermal-print { display: block !important; position: absolute; inset: 0; }
        @page { size: ${thermalDoc.paperSize === 'thermal58' ? '58mm' : '80mm'} auto; margin: 0; }
      }`}</style>}

      {creatingPurchase && <NewPurchaseInvoiceModal
        onClose={() => setCreatingPurchase(false)}
        onDone={() => { setType(2); void load(2); }}
      />}

      {detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setDetail(null)}>
          <div className="card w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <div className="font-extrabold text-lg">{detail.header.invoiceNo}</div>
                <div className="text-xs text-slate-500">
                  {formatDocumentDateTime(detail.header.invoiceDate, detail.header.createdAt, timeZone)} · {detail.header.partyName ?? 'عميل نقدي'} · {detail.header.branchName}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!editing && [1, 2].includes(Number(detail.header.invoiceType)) && (
                  <button className="btn-soft text-rose-600" data-testid="inv-cancel" onClick={() => setConfirmCancel(true)}>إلغاء الفاتورة</button>
                )}
                {!editing && (
                  <button className="btn-soft" data-testid="inv-edit" onClick={() => setEditing(true)}>تعديل</button>
                )}
                <button className="btn-soft" data-testid="new-credit-note" onClick={() => setCreditNote(detail)}>إشعار دائن</button>
                {detail.header.invoiceType === 2 && (
                  <button className="btn-soft" data-testid="inv-match" disabled={matchBusy}
                    onClick={() => loadMatch(Number(detail.header.invoiceId))}>
                    {matchBusy ? 'جارٍ التحميل…' : 'المطابقة الثلاثية'}
                  </button>
                )}
                {detail.header.invoiceType === 2 && <button className="btn-soft" data-testid="new-exception" onClick={() => setExceptionFor(Number(detail.header.invoiceId))}>استثناء مطابقة</button>}
                <button className="btn-soft" onClick={() => setDetail(null)}>إغلاق</button>
              </div>
            </div>

            {editError && <div className="text-sm text-rose-600 mb-2" data-testid="inv-edit-error">{editError}</div>}

            {confirmCancel && (
              <div className="mt-3 rounded-xl bg-rose-50 border border-rose-200 p-3 text-sm text-rose-700" data-testid="inv-cancel-confirm">
                <p className="font-semibold">سيتم إنشاء قيد عكسي كامل وإصدار إشعار دائن. الفاتورة ستبقى في السجل بعلامة «ملغاة».</p>
                {cancelError && <p className="mt-1">{cancelError}</p>}
                <div className="flex gap-2 mt-2">
                  <button className="btn-primary" data-testid="inv-cancel-yes" disabled={cancelBusy} onClick={cancelInvoice}>{cancelBusy ? 'جارٍ الإلغاء…' : 'نعم، إلغاء الفاتورة'}</button>
                  <button className="btn-soft" onClick={() => setConfirmCancel(false)}>رجوع</button>
                </div>
              </div>
            )}

            {matchError && <div className="text-sm text-rose-600 mb-2" data-testid="inv-match-error">{matchError}</div>}

            {match && (
              <div className="mb-3 rounded-xl border border-slate-200 p-3" data-testid="inv-match-panel">
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="font-bold text-sm">المطابقة الثلاثية — {match.invoiceNo}</span>
                  <span className="badge bg-slate-100 text-slate-700">أسطر: {match.summary?.totalLines ?? 0}</span>
                  <span className="badge bg-emerald-50 text-emerald-700">مطابق: {match.summary?.matched ?? 0}</span>
                  {(match.summary?.qtyOver ?? 0) > 0 && <span className="badge bg-rose-50 text-rose-700">كمية زائدة: {match.summary.qtyOver}</span>}
                  {(match.summary?.priceOver ?? 0) > 0 && <span className="badge bg-amber-50 text-amber-700">سعر أعلى: {match.summary.priceOver}</span>}
                  {(match.summary?.noReceipt ?? 0) > 0 && <span className="badge bg-slate-100 text-slate-700">بلا استلام: {match.summary.noReceipt}</span>}
                  <div className="flex-1" />
                  <button className="text-xs text-slate-500" onClick={() => setMatch(null)}>إغلاق المطابقة</button>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>#</th><th>الصنف</th><th>أمر الشراء</th><th>الاستلام</th><th>كمية الفاتورة</th><th>الكمية المستلمة</th><th>سعر الفاتورة</th><th>تكلفة الاستلام</th><th>فرق الكمية</th><th>فرق السعر</th><th>الحالة</th></tr></thead>
                    <tbody>
                      {(match.lines ?? []).map((line: any) => (
                        <tr key={line.invoiceLineId}>
                          <td className="text-xs">{line.lineNumber}</td>
                          <td className="text-xs">{line.itemCode}</td>
                          <td className="font-mono text-xs">{line.poLine?.orderNo ?? '—'}</td>
                          <td className="font-mono text-xs">{line.grnLine?.receiptNo ?? '—'}</td>
                          <td className="text-xs">{Number(line.invoiceLine?.qty ?? 0).toFixed(2)}</td>
                          <td className="text-xs">{Number(line.grnLine?.acceptedQty ?? 0).toFixed(2)}</td>
                          <td className="text-xs">{formatMoney(line.invoiceLine?.price ?? 0)}</td>
                          <td className="text-xs">{line.grnLine ? formatMoney(line.grnLine.unitCost) : '—'}</td>
                          <td className={`text-xs ${Math.abs(Number(line.qtyVariance)) > 0.000001 ? 'text-rose-600 font-bold' : ''}`}>{Number(line.qtyVariance).toFixed(2)}</td>
                          <td className={`text-xs ${line.priceOver ? 'text-amber-600 font-bold' : ''}`}>{formatMoney(line.priceVariance)}</td>
                          <td className="text-xs">
                            {line.status === 'matched' ? 'مطابق' : line.status === 'qty_over' ? 'كمية زائدة' : 'بلا استلام'}
                          </td>
                        </tr>
                      ))}
                      {(match.lines ?? []).length === 0 && <tr><td colSpan={11} className="text-center text-slate-400 py-6">لا توجد أسطر</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <table className="table">
              <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>خصم</th><th>ضريبة</th><th>الإجمالي</th></tr></thead>
              <tbody>
                {detail.lines.map((line: any, index: number) => (
                  <tr key={line.invoiceLineId}>
                    <td className="font-semibold">{line.itemName}<div className="text-[10px] text-slate-400">{line.itemCode}</div></td>
                    <td>
                      {editing ? (
                        <input
                          className="input py-0.5 text-xs w-20" type="number" step="0.001"
                          data-testid={`inv-qty-${index}`}
                          value={editLines[index]?.quantity ?? 0}
                          onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === index ? { ...r, quantity: Number(e.target.value) } : r))}
                        />
                      ) : (
                        <>{Number(line.quantity).toFixed(2)} {line.unitName}</>
                      )}
                    </td>
                    <td>
                      {editing ? (
                        <input
                          className="input py-0.5 text-xs w-24" type="number" step="0.01"
                          value={editLines[index]?.unitPrice ?? 0}
                          onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === index ? { ...r, unitPrice: Number(e.target.value) } : r))}
                        />
                      ) : (
                        fxMoney(line.unitPrice, line.foreignUnitPrice)
                      )}
                    </td>
                    <td>
                      {editing ? (
                        <input
                          className="input py-0.5 text-xs w-16" type="number" step="0.01"
                          value={editLines[index]?.discountPct ?? 0}
                          onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === index ? { ...r, discountPct: Number(e.target.value) } : r))}
                        />
                      ) : (
                        <>{Number(line.discountPct)}%</>
                      )}
                    </td>
                    <td>
                      {editing ? (
                        <input
                          className="input py-0.5 text-xs w-16" type="number" step="0.01"
                          value={editLines[index]?.taxPct ?? 0}
                          onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === index ? { ...r, taxPct: Number(e.target.value) } : r))}
                        />
                      ) : (
                        fxMoney(line.taxAmount, line.foreignTaxAmount)
                      )}
                    </td>
                    <td className="font-bold">{fxMoney(line.lineTotal, line.foreignLineTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {editing && (
              <div className="flex items-center gap-2 mt-3">
                <button className="btn-primary" data-testid="inv-edit-save" onClick={saveEdit}>حفظ التعديل</button>
                <button className="btn-soft" onClick={() => setEditing(false)}>إلغاء</button>
                <span className="text-xs text-slate-500">
                  حفظ التعديل يعكس السطر القديم ويعيد ترحيل المخزون والقيد المحاسبي.
                </span>
              </div>
            )}

            <div className="mt-3 space-y-1 text-sm border-t border-dashed border-slate-300 pt-3">
              {isFx && (
                <div className="rounded-lg bg-slate-50 px-2 py-1 text-xs text-slate-600">
                  بعملة <b>{detail.header.currencyCode}</b> — سعر الصرف {Number(detail.header.exchangeRate).toFixed(4)} بتاريخ {String(detail.header.fxRateDate ?? '').slice(0, 10) || '—'}
                  <div className="text-[11px] text-slate-400">الأسعار معروضة بعملة المستند. القيود والأرصدة بالعملة الأساسية ({formatMoney(detail.header.totalAmount)}).</div>
                </div>
              )}
              <div className="flex justify-between"><span>الإجمالي</span><span>{fxMoney(detail.header.subTotal, detail.header.foreignSubTotal)}</span></div>
              <div className="flex justify-between"><span>الخصم</span><span>{fxMoney(detail.header.discountAmount, detail.header.foreignDiscountAmount)}</span></div>
              <div className="flex justify-between"><span>الضريبة</span><span>{fxMoney(detail.header.taxAmount, detail.header.foreignTaxAmount)}</span></div>
              <div className="flex justify-between font-extrabold text-base"><span>الصافي</span><span>{fxMoney(detail.header.totalAmount, detail.header.foreignTotalAmount)}</span></div>
              <div className="flex justify-between"><span>المدفوع</span><span>{fxMoney(detail.header.paidAmount, detail.header.foreignPaidAmount)}</span></div>
              {Number(detail.header.fxDifference ?? 0) !== 0 && (
                <div className="flex justify-between text-xs"><span>فرق عملة مرحّل</span><span className={Number(detail.header.fxDifference) > 0 ? 'text-emerald-700' : 'text-rose-600'}>{formatMoney(detail.header.fxDifference)}</span></div>
              )}
              {Number(detail.header.profitAmount) !== 0 && (
                <div className="flex justify-between"><span>الربح</span><span className="text-emerald-700 font-bold">{formatMoney(detail.header.profitAmount)}</span></div>
              )}
            </div>

            <div className="mt-4 border-t border-dashed border-slate-300 pt-3">
              <div className="text-sm font-bold mb-2">الفاتورة الإلكترونية (ZATCA)</div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-soft" onClick={() => zatcaGenerate(1)}>توليد فاتورة مبسطة</button>
                <button className="btn-soft" onClick={() => zatcaGenerate(2)}>توليد فاتورة ضريبية</button>
                <button className="btn-primary" onClick={zatcaSubmit}>إرسال / تخليص</button>
              </div>
              {zatcaMessage && <div className="text-xs text-slate-600 mt-2">{zatcaMessage}</div>}
              {zatca && (
                <div className="mt-3 flex gap-4 items-start">
                  <img src={zatca.qrPngBase64} alt="QR" className="w-40 h-40 rounded-lg border border-slate-200" />
                  <div className="text-[11px] text-slate-500 space-y-1 break-all">
                    <div>UUID: {zatca.uuid}</div>
                    <div>Hash: {zatca.invoiceHash?.slice(0, 48)}…</div>
                    <div>موقّع: {zatca.signed ? 'نعم (ECDSA + RSA)' : 'لا (بدون مفاتيح)'}</div>
                  </div>
                </div>
              )}
            </div>

            <AttachmentsPanel entityType="invoice" entityId={detail.header.invoiceId} />
          </div>
        </div>
      )}
      {creditNote && <CreditNoteModal invoice={creditNote} onClose={() => setCreditNote(null)} onDone={() => load()} />}
      {exceptionFor && <ExceptionModal invoiceId={exceptionFor} onClose={() => setExceptionFor(null)} onDone={() => { setDetail(null); load(); }} />}
    </AppShell>
  );
}
