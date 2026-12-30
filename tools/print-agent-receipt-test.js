/*
 * The 80mm / 58mm receipt layout, checked without a printer.
 *
 * The layout lives in apps/print-agent/receipt.js and returns the exact lines a
 * thermal printer receives, so these checks prove what the paper path builds:
 * nothing wider than the paper, no clipped item name, aligned columns, and the
 * tax / change lines the cashier reads. No network, no database, no printer.
 */
const path = require('node:path');
const { receiptLines, wrap, clampWidth } = require(path.join(__dirname, '..', 'apps', 'print-agent', 'receipt.js'));

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const WIDTHS = { '80mm': 42, '58mm': 32, 'wide 80mm': 48 };

const longName = 'مروحة سقف كاريير ثلاث سرعات بالريموت كنترول أبيض';
const receipt = {
  store: {
    name: 'شركة التجربة للتجارة والتوزيع',
    address: 'شارع الجمهورية، الغردقة، البحر الأحمر',
    phone: '0100000000',
    taxNumber: '300000000000003',
  },
  header: {
    invoiceNo: 'S-2026-000123',
    partyName: 'عميل اختبار بالاسم الطويل جدًا',
    branchName: 'الفرع الرئيسي',
    subTotal: 1234567.89,
    discountAmount: 10,
    taxAmount: 185185.18,
    totalAmount: 1419743.07,
    paidAmount: 1420000,
  },
  lines: [
    { itemName: longName, quantity: 2, unitPrice: 617283.95, lineTotal: 1234567.9 },
    { itemName: 'كابل نحاس 2 مم', quantity: 0.5, unitPrice: 40, lineTotal: 20 },
    { itemName: 'تركيب', quantity: 1, unitPrice: 0, lineTotal: 0 },
  ],
  footer: 'شكراً لتعاملكم معنا — الاستبدال خلال 14 يوم بشرط الفاتورة',
  taxName: 'ضريبة القيمة المضافة',
  stamp: '30/12/2026, 12:30:00',
};

console.log('=== width clamp ===');
check('42 stays 42', clampWidth(42) === 42);
check('7 is lifted to 20', clampWidth(7) === 20);
check('999 is capped at 64', clampWidth(999) === 64);
check('a missing width falls back to 42', clampWidth(undefined) === 42);

console.log('=== word wrap ===');
check('short text is one line', wrap('كابل نحاس', 20).length === 1);
check('long text wraps at spaces', wrap(longName, 20).every((line) => line.length <= 20));
check('a word wider than the paper is split', wrap('abcdefghijklmnop', 5).join('').replace(/ /g, '') === 'abcdefghijklmnop');

for (const [label, width] of Object.entries(WIDTHS)) {
  console.log(`=== ${label} (${width} chars) ===`);
  const lines = receiptLines(receipt, width);
  const text = lines.map((row) => row.text);

  const tooWide = lines.filter((row) => row.text.length > (row.double ? Math.max(10, Math.floor(width / 2)) : width));
  check('no line is wider than the paper', tooWide.length === 0, tooWide.map((r) => r.text).join(' | '));

  // Nothing the cashier must read may be cut off.
  const flat = text.join(' ');
  const nameWords = longName.split(' ');
  const missing = nameWords.filter((word) => !flat.includes(word));
  check('every word of a long item name is printed', missing.length === 0, missing.join(','));

  check('company name is on the receipt', flat.includes('شركة التجربة'));
  check('invoice number is on the receipt', flat.includes('S-2026-000123'));
  check('date is on the receipt', flat.includes('30/12/2026'));
  check('the tax line carries its own name', flat.includes('ضريبة القيمة المضافة: 185185.18'));
  check('the amount due is printed', flat.includes('المطلوب: 1419743.07'));
  check('the change is printed (paid − total)', flat.includes('الباقي: 256.93'));
  check('each line total is printed', flat.includes('1234567.90') && flat.includes('20.00'));
  check('quantities are printed', flat.includes('0.5'));

  // Column arithmetic: quantity, price and total share the row, right-aligned.
  const itemRow = text.find((line) => line.trim().endsWith('1234567.90'));
  check('the item row ends with its line total', !!itemRow);
  check('the item row is padded to the paper width', itemRow ? itemRow.length === width : false, itemRow ? String(itemRow.length) : 'no row');

  console.log(`--- ${label} as it would print ---`);
  for (const row of lines) console.log(`|${row.text}|`);
}

console.log('=== switches ===');
const noTax = receiptLines({ ...receipt, showTax: false }, 42).map((r) => r.text).join('\n');
check('showTax:false drops the tax line', !noTax.includes('ضريبة القيمة المضافة'));
const noTotals = receiptLines({ ...receipt, showTotals: false }, 42).map((r) => r.text).join('\n');
check('showTotals:false drops subtotal and discount', !noTotals.includes('الإجمالي:') && !noTotals.includes('الخصم:'));
check('showTotals:false still prints what is due', noTotals.includes('المطلوب:'));
const noParty = receiptLines({ ...receipt, showParty: false, showBranch: false }, 42).map((r) => r.text).join('\n');
check('showParty:false drops the customer', !noParty.includes('عميل اختبار'));
check('showBranch:false drops the branch', !noParty.includes('الفرع الرئيسي'));
const exactPaid = receiptLines({ ...receipt, header: { ...receipt.header, paidAmount: 1419743.07 } }, 42).map((r) => r.text).join('\n');
check('no change line when the customer paid exactly', !exactPaid.includes('الباقي'));
const unpaid = receiptLines({ ...receipt, header: { ...receipt.header, paidAmount: 0 } }, 42).map((r) => r.text).join('\n');
check('no change line on a credit sale', !unpaid.includes('الباقي'));
const empty = receiptLines({}, 42);
check('an empty receipt still builds', empty.length > 0);

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall receipt layout checks passed');
