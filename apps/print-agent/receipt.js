/*
 * Receipt layout for the 80mm / 58mm paper path.
 *
 * Pure: no HTTP, no printer, no encoding. `receiptLines()` returns the exact
 * lines a thermal printer will receive — text, alignment and emphasis — so the
 * layout can be checked without a printer in front of you (tools/print-agent-receipt-test.js),
 * and so a real receipt can be rendered from the same model.
 *
 * Rules the layout keeps:
 *   - no line is ever wider than the paper (chars per line), so nothing clips;
 *   - a long item name wraps onto more lines instead of being cut;
 *   - the quantity / price / total columns always add up to the paper width;
 *   - a double-width line (the company name) is limited to half the width,
 *     because each of its characters takes two columns on the paper.
 */

const DEFAULT_WIDTH = 42;

/** Chars per line for a paper width: 80mm ≈ 42, 58mm ≈ 32. Clamped to sane. */
function clampWidth(width) {
  const n = Number(width);
  if (!Number.isFinite(n)) return DEFAULT_WIDTH;
  return Math.min(64, Math.max(20, Math.trunc(n)));
}

/** Money as the receipt prints it: 2 decimals, no currency symbol. */
function money(value) {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}

/** Quantity without trailing zeros (2 not 2.00, 0.5 stays 0.5). */
function qty(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
}

/** Word-wrap to `width` chars; a single word longer than the line is split. */
function wrap(text, width) {
  const limit = Math.max(1, width);
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ');
  const out = [];
  let current = '';
  for (const word of words) {
    if (!word) continue;
    if (!current) {
      if (word.length <= limit) current = word;
      else {
        // A single word wider than the paper: break it, never let it clip.
        for (let i = 0; i < word.length; i += limit) out.push(word.slice(i, i + limit));
      }
      continue;
    }
    if (current.length + 1 + word.length <= limit) current = `${current} ${word}`;
    else {
      out.push(current);
      current = word.length <= limit ? word : '';
      if (!current) {
        for (let i = 0; i < word.length; i += limit) out.push(word.slice(i, i + limit));
      }
    }
  }
  if (current) out.push(current);
  return out.length ? out : [''];
}

/** Right-align inside `width`; a value too long is returned whole (caller must fit it). */
function right(text, width) {
  const value = String(text ?? '');
  return value.length >= width ? value : ' '.repeat(width - value.length) + value;
}

/** Left-align inside `width`. */
function left(text, width) {
  const value = String(text ?? '');
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

/**
 * An item's numbers, on the row under its name:
 *
 *     2 × 617283.95                       1234567.90
 *
 * quantity × unit price on the left, the line total against the paper edge.
 * When the two halves cannot share a row (58mm, large amounts) the total moves
 * to its own right-aligned line — never clipped, never wrapped mid-number.
 */
function itemRows(item, width) {
  const total = money(item.lineTotal);
  const head = `  ${qty(item.quantity)} × ${money(item.unitPrice)}`;
  const totalW = Math.max(8, total.length);
  const headW = width - totalW - 1;
  if (head.length <= headW) return [`${left(head, headW)} ${right(total, totalW)}`];
  return [head.slice(0, width), right(total, Math.min(width, totalW))];
}

/**
 * Builds the receipt as printable lines.
 * @returns {{text:string, align:'left'|'center'|'right', bold?:boolean, double?:boolean}[]}
 */
function receiptLines(receipt, paperWidth = DEFAULT_WIDTH) {
  const width = clampWidth(paperWidth);
  const wide = Math.max(10, Math.floor(width / 2)); // double-width chars take 2 columns
  const out = [];
  /** A pre-laid-out row: already padded to the paper width, never re-wrapped. */
  const pushRow = (text, opts = {}) => {
    out.push({ text: String(text ?? ''), align: opts.align ?? 'left', bold: opts.bold, double: !!opts.double });
  };
  const push = (text, opts = {}) => {
    const align = opts.align ?? 'left';
    const double = !!opts.double;
    const limit = double ? wide : width;
    const value = String(text ?? '');
    // Centred/right-aligned text still has to fit: wrap it instead of clipping.
    if (align === 'left') {
      for (const part of wrap(value, limit)) out.push({ text: part, align, bold: opts.bold, double });
      return;
    }
    const parts = wrap(value, limit);
    for (const part of parts) out.push({ text: part, align, bold: opts.bold, double });
  };
  const rule = (char = '-') => pushRow(char.repeat(width));

  const store = receipt.store ?? {};
  const header = receipt.header ?? {};
  const showBranch = receipt.showBranch !== false;
  const showParty = receipt.showParty !== false;
  const showTotals = receipt.showTotals !== false;
  const showTax = receipt.showTax !== false;
  const taxName = String(receipt.taxName ?? 'الضريبة');

  // ---- Who is selling ----
  // A logo arrives already packed for the printer (see logo.js). When it is
  // missing or unreadable there is simply no image row: the receipt prints.
  if (receipt.logo && receipt.logo.data && receipt.logo.widthBytes && receipt.logo.heightDots) {
    out.push({ image: receipt.logo, align: 'center' });
  }
  push(store.name ?? 'WaselERP', { align: 'center', bold: true, double: true });
  if (store.address) push(store.address, { align: 'center' });
  if (store.phone) push(`هاتف: ${store.phone}`, { align: 'center' });
  if (store.taxNumber) push(`الرقم الضريبي: ${store.taxNumber}`, { align: 'center' });
  rule('=');

  // ---- Which invoice ----
  push(`فاتورة: ${header.invoiceNo ?? ''}`);
  push(`التاريخ: ${receipt.stamp ?? ''}`);
  if (showParty && header.partyName) push(`العميل: ${header.partyName}`);
  if (showBranch && header.branchName) push(`الفرع: ${header.branchName}`);
  rule();

  // ---- What was sold ----
  const items = Array.isArray(receipt.lines) ? receipt.lines : [];
  push('الصنف', { bold: true });
  for (const item of items) {
    // Name wraps instead of being cut: every word the cashier sees is printed.
    push(item.itemName ?? '');
    for (const row of itemRows(item, width)) pushRow(row);
  }
  rule();

  // ---- What is owed ----
  if (showTotals) {
    pushRow(right(`الإجمالي: ${money(header.subTotal)}`, width));
    if (Number(header.discountAmount ?? 0) !== 0) {
      pushRow(right(`الخصم: ${money(header.discountAmount)}`, width));
    }
  }
  if (showTax && Number(header.taxAmount ?? 0) !== 0) {
    pushRow(right(`${taxName}: ${money(header.taxAmount)}`, width));
  }
  const due = `المطلوب: ${money(header.totalAmount)}`;
  // Double width halves the line: fall back to bold when the amount is too long.
  if (due.length <= wide) pushRow(right(due, wide), { bold: true, double: true });
  else pushRow(right(due, width), { bold: true });
  if (header.paidAmount !== null && header.paidAmount !== undefined) {
    pushRow(right(`المدفوع: ${money(header.paidAmount)}`, width));
    const change = Number(header.paidAmount ?? 0) - Number(header.totalAmount ?? 0);
    if (change > 0.004) pushRow(right(`الباقي: ${money(change)}`, width));
  }
  if (receipt.footer) {
    rule();
    push(receipt.footer, { align: 'center' });
  }
  return out;
}

module.exports = { receiptLines, wrap, clampWidth, money, qty, itemRows, DEFAULT_WIDTH };
