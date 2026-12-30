'use client';

import { useState } from 'react';
import { formatMoney } from '@/lib/api';

/**
 * The receipt as it prints on a thermal roll (80mm or 58mm) when the browser is
 * the printer — i.e. when the local print agent is not running.
 *
 * It is a receipt, not a shrunken invoice: the paper width is the page, item
 * names wrap instead of clipping, every line carries quantity × price and its
 * total, and the tax and the change are on their own rows.
 *
 * The same fields the ESC/POS path sends to the print agent, so the paper and
 * the screen never disagree about what the receipt says.
 */
export type ThermalReceiptData = {
  store: { name?: string; address?: string; phone?: string; taxNumber?: string };
  /** The company/station logo as a data URI. Absent or broken: text only. */
  logo?: string;
  header: any;
  lines: any[];
  footer?: string;
  showTax?: boolean;
  taxName?: string;
  showBranch?: boolean;
  showParty?: boolean;
  showTotals?: boolean;
  dateText?: string;
  paperSize?: string;
};

const money = (value: any, currency?: string) => formatMoney(value, currency || 'ج.م');

export default function ThermalReceipt({ receipt }: { receipt: ThermalReceiptData }) {
  const { store, header, lines } = receipt;
  const narrow = receipt.paperSize === 'thermal58';
  const width = narrow ? '58mm' : '80mm';
  const font = narrow ? 10 : 11;
  const [logoBroken, setLogoBroken] = useState(false);
  const logo = receipt.logo && !logoBroken ? receipt.logo : null;
  const showTax = receipt.showTax !== false;
  const showTotals = receipt.showTotals !== false;
  const taxName = receipt.taxName || 'الضريبة';
  // A foreign-currency document prints the amount the customer owes, in its currency.
  const foreign = Number(header?.exchangeRate ?? 1) !== 1;
  const currency = foreign ? header?.currencyCode : undefined;
  const total = foreign ? header?.foreignTotalAmount : header?.totalAmount;
  const paid = Number(header?.paidAmount ?? 0);
  const change = paid - Number(header?.totalAmount ?? 0);

  return (
    <div
      className="thermal-receipt"
      dir="rtl"
      style={{
        width,
        maxWidth: width,
        padding: '3mm 4mm 5mm',
        margin: '0 auto',
        background: '#fff',
        color: '#000',
        fontFamily: 'Tahoma, "Segoe UI", Arial, sans-serif',
        fontVariantNumeric: 'tabular-nums',
        fontSize: `${font}px`,
        lineHeight: 1.45,
      }}
    >
      <div style={{ textAlign: 'center' }}>
        {/* The logo prints at the paper width, never wider, and a logo that
            will not load leaves the receipt exactly as it was without one. */}
        {logo && (
          <img
            src={logo}
            alt=""
            onError={() => setLogoBroken(true)}
            style={{ display: 'block', margin: '0 auto 2mm', maxWidth: '100%', maxHeight: '18mm', width: 'auto', objectFit: 'contain' }}
          />
        )}
        <div style={{ fontSize: `${font + 4}px`, fontWeight: 800 }}>{store?.name || 'واصل ERP'}</div>
        {store?.address && <div style={{ fontSize: `${font - 1}px` }}>{store.address}</div>}
        {store?.phone && <div style={{ fontSize: `${font - 1}px` }}>هاتف: <span dir="ltr">{store.phone}</span></div>}
        {store?.taxNumber && <div style={{ fontSize: `${font - 1}px` }}>الرقم الضريبي: <span dir="ltr">{store.taxNumber}</span></div>}
      </div>

      <div style={{ borderTop: '1px dashed #000', margin: '2mm 0' }} />

      <div>فاتورة: <span dir="ltr">{header?.invoiceNo}</span></div>
      {receipt.dateText && <div>التاريخ: {receipt.dateText}</div>}
      {receipt.showParty !== false && header?.partyName && <div>العميل: {header.partyName}</div>}
      {receipt.showBranch !== false && header?.branchName && <div>الفرع: {header.branchName}</div>}

      <div style={{ borderTop: '1px dashed #000', margin: '2mm 0' }} />

      <div style={{ fontWeight: 700 }}>الصنف</div>
      {(lines ?? []).map((line: any, index: number) => (
        <div key={line.invoiceLineId ?? index} style={{ marginTop: '1.2mm' }}>
          {/* The name wraps: a long item name is never cut on paper. */}
          <div style={{ wordBreak: 'break-word' }}>{line.itemName}</div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '2mm' }}>
            <span dir="ltr">{Number(line.quantity)} × {money(line.unitPrice, currency)}</span>
            <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }} dir="ltr">{money(line.lineTotal, currency)}</span>
          </div>
        </div>
      ))}

      <div style={{ borderTop: '1px dashed #000', margin: '2mm 0' }} />

      {showTotals && (
        <>
          <Row label="الإجمالي" value={money(header?.subTotal, currency)} />
          {Number(header?.discountAmount ?? 0) !== 0 && (
            <Row label="الخصم" value={money(header.discountAmount, currency)} />
          )}
        </>
      )}
      {showTax && Number(header?.taxAmount ?? 0) !== 0 && (
        <Row label={taxName} value={money(header.taxAmount, currency)} />
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: `${font + 3}px`, fontWeight: 800, marginTop: '1mm' }}>
        <span>المطلوب</span>
        <span dir="ltr">{money(total, currency)}</span>
      </div>
      {header?.paidAmount !== null && header?.paidAmount !== undefined && (
        <>
          <Row label="المدفوع" value={money(header.paidAmount, currency)} />
          {change > 0.004 && <Row label="الباقي" value={money(change, currency)} />}
        </>
      )}
      {foreign && (
        <div style={{ fontSize: `${font - 1}px`, marginTop: '1mm' }}>
          سعر الصرف {Number(header.exchangeRate).toFixed(4)} — القيد {money(header.totalAmount)}
        </div>
      )}

      {receipt.footer && (
        <>
          <div style={{ borderTop: '1px dashed #000', margin: '2mm 0' }} />
          <div style={{ textAlign: 'center', fontSize: `${font - 1}px` }}>{receipt.footer}</div>
        </>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
      <span>{label}</span>
      <span dir="ltr">{value}</span>
    </div>
  );
}
