import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { HELP, run } from '../src/run.js';
import { readXlsx } from '../src/xlsx.js';
import { sheetData, xlsx } from './xlsx-file.js';

const folder = mkdtempSync(join(tmpdir(), 'kashf-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const HEADER = ['Order Number', 'Payment ID', 'Sale/Refund Date', 'Store', 'Product Type', 'Type', 'Currency', 'Order Amount', 'Commission Rate', 'Total Fee', 'VAT Amount', 'Transferred amount', 'Transfer Date'];
const line = (ref: string, type: string, amount: number, fee: number, vat: number) => [ref, `id-${ref}`, '01/11/2026 10:00', 'S', 'Pay later', type, 'SAR', amount, 5, fee, vat, amount - fee - vat, '03/11/2026 10:00'];
// 5% and 15% VAT on it. The fee of order 1002 is 2.00 too high.
const REPORT = xlsx({ SR: sheetData([['', 'tabby'], HEADER, line('1001', 'sale', 100, 5, 0.75), line('1002', 'sale', 200, 12, 1.8), line('1001', 'refund', -40, 0, 0)]) });
// The CSV file of "Generate report" has no rates, and the month comes first.
const CSV_HEADER = HEADER.filter((name) => name !== 'Commission Rate').join(',');
const csvLine = (ref: string, day: string) => `${ref},id-${ref},11/01/2026 10:00,S,Pay later,sale,SAR,100.00,5.00,0.75,94.25,11/${day}/2026 10:00`;

const put = (name: string, content: string | Uint8Array) => writeFileSync(join(folder, name), content);
put('report.xlsx', REPORT);
put('two.csv', [CSV_HEADER, csvLine('1', '03'), csvLine('2', '10')].join('\n'));
put('orders.csv', 'order,amount,refund\n1001,100.00,40.00\n1002,200.00,\n1003,50.00,\n');
put('right.csv', 'order,amount,refund\n1001,100.00,40.00\n1002,200.00,\n');

function kashf(...args: string[]): { code: number; out: string; err: string } {
  let out = '';
  let err = '';
  const code = run(args, { cwd: folder, out: (text) => (out += `${text}\n`), err: (text) => (err += `${text}\n`) });
  return { code, out, err };
}

const RATES = ['--percent', '5', '--vat', '15%', '--refund-percent', '0'];

test('prints what is missing, line by line', () => {
  assert.deepEqual(kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--received', '240.45', ...RATES), {
    code: 1,
    out: `Sales: 300.00 SAR
Refunds: -40.00 SAR
Fees: -17.00 SAR
VAT on the fees: -2.55 SAR
Payout in the report: 240.45 SAR
Received in the bank: 240.45 SAR

2 issues:
- Order 1003: the sale of 50.00 SAR is not in the report.
- Order 1002: the fee is 12.00 SAR, your rates give 10.00 SAR. With VAT the difference is 2.30 SAR.

In total you got 52.30 SAR too little.
`,
    err: ''
  });
});

test('writes the same in Arabic, and the issues to a file that Excel can read', () => {
  const { code, out } = kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--lang', 'ar', '--out', 'issues.csv', ...RATES);
  assert.equal(code, 1);
  assert.match(out, /^المبيعات: 300\.00 SAR$/m);
  assert.match(out, /^عدد الملاحظات: 2$/m);
  assert.match(out, /^المجموع: وصلك أقل من حقك بمبلغ 52\.30 SAR\.$/m);
  const csv = readFileSync(join(folder, 'issues.csv'), 'utf8');
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /^missing_sale,1003,,50\.00,SAR,/m);
});

test('writes the issues to an Excel file, with the total', () => {
  assert.equal(kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--lang', 'ar', '--out', 'issues.xlsx', ...RATES).code, 1);
  const [sheet] = readXlsx(readFileSync(join(folder, 'issues.xlsx')));
  assert.deepEqual(sheet!.rows.map((row) => Array.from(row.slice(0, 5), (cell) => cell ?? '')), [
    ['الملاحظة', 'رقم الطلب', 'رقم عملية الدفع', 'المبلغ الناقص', 'العملة'],
    ['عملية بيع ناقصة', '1003', '', 50, 'SAR'],
    ['العمولة', '1002', 'id-1002', 2.3, 'SAR'],
    ['المجموع', '', '', 52.3, 'SAR']
  ]);
});

test('exit code 0 when all is right, and a note about fees that were not checked', () => {
  const { code, out } = kashf('tabby', 'report.xlsx', '--orders', 'right.csv');
  assert.equal(code, 0);
  assert.match(out, /No issues\.\n\nThe fees were not checked\. Give the rates/);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'right.csv', '--percent', '5', '--vat', '15').out, /The fees on refunds were not checked/);
});

test('says when you got too much, or when the issues cancel each other out', () => {
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'right.csv', '--received', '250.45').out, /In total you got 10\.00 SAR too much\./);
  put('swapped.csv', 'order,amount\n1001,60\n1002,200\n1001,-40\n1003,40\n');
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'swapped.csv').out, /2 issues:[^]*The issues cancel each other out\./);
});

test('--json prints the whole result', () => {
  const { code, out } = kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--json');
  assert.equal(code, 1);
  const result = JSON.parse(out);
  assert.equal(result.short, 5000);
  assert.equal(result.issues[0].type, 'missing_sale');
});

test('the orders can be an Excel file with other names of columns', () => {
  put('orders.xlsx', xlsx({ Orders: sheetData([['رقم الطلب', 'الإجمالي'], [1001, 100], [1002, 200], [1001, -40]]) }));
  assert.equal(kashf('tabby', 'report.xlsx', '--orders', 'orders.xlsx', '--order-column', 'رقم الطلب', '--amount-column', 'الإجمالي').code, 0);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'orders.xlsx').err, /orders\.xlsx: no row of the orders has the columns "order" and "amount".*--order-column/);
  put('sheets.xlsx', xlsx({ A: '', B: '' }));
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'sheets.xlsx').err, /has the sheets "A", "B"/);
});

test('one payout of a report with several', () => {
  put('first.csv', 'order,amount\n1,100\n');
  put('both.csv', 'order,amount\n1,100\n2,100\n');
  assert.equal(kashf('tabby', 'two.csv', '--orders', 'first.csv', '--payout-date', '2026-11-03', '--received', '94.25').code, 0);
  assert.equal(kashf('tabby', 'two.csv', '--orders', 'both.csv').code, 0);
  assert.match(kashf('tabby', 'two.csv', '--orders', 'both.csv', '--received', '94.25').err, /payouts of 2026-11-03, 2026-11-10: choose one with --payout-date/);
  assert.match(kashf('tabby', 'two.csv', '--orders', 'both.csv', '--payout-date', '2026-11-04').err, /no payout of 2026-11-04, only 2026-11-03, 2026-11-10/);
});

test('text files in UTF-16 are read, other encodings are refused', () => {
  put('utf16.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('order\tamount\n1001\t100\n1002\t200\n1001\t-40\n', 'utf16le')]));
  assert.equal(kashf('tabby', 'report.xlsx', '--orders', 'utf16.csv').code, 0);
  put('old.csv', Buffer.from([0xd8, 0xe1, 0xc8, 0x2c, 0x61]));
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'old.csv').err, /old\.csv is not in UTF-8/);
});

test('a mistake in the command gives one clear line and exit code 2', () => {
  const good = ['tabby', 'report.xlsx', '--orders', 'right.csv'];
  for (const [args, message] of [
    [['tamara', 'report.xlsx'], /unknown provider "tamara"/],
    [['tabby'], /which report\?/],
    [['tabby', 'my', 'report.xlsx', '--orders', 'right.csv'], /what is "report\.xlsx"\? A name with spaces needs quotes/],
    [['tabby', 'report.xlsx'], /--orders <file> is missing/],
    [['tabby', 'none.xlsx', '--orders', 'right.csv'], /there is no file none\.xlsx/],
    [['tabby', '.', '--orders', 'right.csv'], /\. cannot be read \(E/],
    [['tabby', 'right.csv', '--orders', 'right.csv'], /not a Tabby settlement report/],
    [[...good, '--percent', '5'], /give both --percent and --vat/],
    [[...good, '--percent', '3,5', '--vat', '15'], /--percent 3,5 is not a percentage/],
    [[...good, '--percent', '0.5', '--vat', '150'], /rates\.vatPercent must be a percentage/],
    [[...good, '--received', '1.234'], /--received 1\.234 is not an amount in SAR/],
    [[...good, '--currency', 'aed'], /holds SAR, not AED/],
    [[...good, '--lang', 'fr'], /--lang is en or ar/],
    [[...good, '--out', 'issues.pdf'], /--out needs a name that ends in \.xlsx or \.csv/],
    [[...good, '--fee', '5'], /Unknown option '--fee'/]
  ] as [string[], RegExp][]) {
    const { code, out, err } = kashf(...args);
    assert.equal(code, 2, args.join(' '));
    assert.equal(out, '');
    assert.match(err, message);
    assert.match(err, /^kashf: [^\n]+\n$/);
  }
});

test('--out never replaces a file', () => {
  const before = readFileSync(join(folder, 'orders.csv'), 'utf8');
  const { code, err } = kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--out', 'orders.csv');
  assert.equal(code, 2);
  assert.match(err, /orders\.csv exists already/);
  assert.equal(readFileSync(join(folder, 'orders.csv'), 'utf8'), before);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--out', 'none/issues.csv').err, /none\/issues\.csv cannot be written \(ENOENT\)/);
});

test('help', () => {
  assert.deepEqual(kashf('--help'), { code: 0, out: `${HELP}\n`, err: '' });
  assert.deepEqual(kashf(), { code: 2, out: `${HELP}\n`, err: '' });
});

const OTHER = `Order No,Status,Gross,MDR,Net Payable
1001,Settled,"1,000.00",28.75,971.25
1002,Settled,425.85,34.50,391.35
1001,Returned,200.00,0.00,200.00
Transfer fee,,,5.75,-5.75
Total,,,,1156.85
`;
const COLUMNS = ['--currency', 'sar', '--map', 'order=Order No', '--map', 'type=status', '--map', 'amount=Gross', '--map', 'fee=MDR', '--map', 'net=Net Payable', '--kind', 'sale=Settled', '--kind', 'refund=returned'];

test('the report of any provider, with the names of its columns', () => {
  put('other.csv', OTHER);
  put('sold.csv', 'order,amount,refund\n1001,1000,200\n1002,425.85,\n1003,75,\n');
  const { code, out, err } = kashf('report', 'other.csv', '--orders', 'sold.csv', ...COLUMNS, '--fee-includes-vat', '--percent', '2.5', '--vat', '15', '--received', '1150');
  assert.equal(err, '');
  assert.equal(code, 1);
  assert.equal(
    out,
    `Sales: 1425.85 SAR
Refunds: -200.00 SAR
Fees: -55.00 SAR
VAT on the fees: -8.25 SAR
Other lines: -5.75 SAR
Payout in the report: 1156.85 SAR
Received in the bank: 1150.00 SAR

3 issues:
- Order 1003: the sale of 75.00 SAR is not in the report.
- Order 1002: the fee is 30.00 SAR, your rates give 10.65 SAR. With VAT the difference is 22.25 SAR.
- The report says 1156.85 SAR, your bank received 1150.00 SAR.

In total you got 104.10 SAR too little.

The fees on refunds were not checked. Give the part that comes back with --refund-percent.
`
  );
});

test('the report can be an Excel file, and hold halalas', () => {
  put('other.xlsx', xlsx({ Payout: sheetData([['order', 'amount', 'net'], [1001, 10000, 9700], [1002, -4000, -4000]]) }));
  put('halalas.csv', 'order,amount\n1001,100\n1002,-40\n');
  assert.equal(kashf('report', 'other.xlsx', '--orders', 'halalas.csv', '--currency', 'SAR', '--minor-units', '--received', '57').code, 0);
  put('two.xlsx', xlsx({ A: '', B: '' }));
  assert.match(kashf('report', 'two.xlsx', '--orders', 'halalas.csv', '--currency', 'SAR').err, /two\.xlsx: the file has the sheets "A", "B": choose the one with the report with --report-sheet/);
});

test('a mistake in the names of the columns gives one clear line too', () => {
  put('other.csv', OTHER);
  const good = ['report', 'other.csv', '--orders', 'orders.csv', ...COLUMNS];
  const start = ['report', 'other.csv', '--orders', 'orders.csv', '--currency', 'SAR'];
  for (const [args, message] of [
    [['report'], /which report\? For example: kashf report/],
    [['report', 'other.csv', '--orders', 'orders.csv'], /--currency is missing, for example --currency SAR/],
    [start, /other\.csv: the report has no column "order" or "payment_id", and none "amount", and none "fee" or "net"\. Its columns are: "Order No", "Status", "Gross", "MDR", "Net Payable"\. Say which is which, for example --map "order=Order No"/],
    [[...start, '--map', 'order'], /--map "order": write one of order, id, amount, fee, vat, net, held, type, currency, then = and the name/],
    [[...start, '--map', 'price=Gross'], /--map "price=Gross": write one of/],
    [[...good, '--map', 'net=Net'], /--map names the column "net" twice/],
    [good.slice(0, -2), /words that kashf does not know: "Returned"\. .*: --kind "sale=Captured", or --map "type="/],
    [[...good, '--kind', 'paid=Settled'], /--kind "paid=Settled": write one of sale, refund, chargeback, other/],
    [[...good, '--percent', '2.5', '--vat', '15'], /the report has no VAT on the fees\. Name its column with --map "vat=\.\.\."/],
    [[...good, '--fee-includes-vat'], /--fee-includes-vat needs the VAT, for example --vat 15/],
    [[...good, '--payout-date', '2026-11-03'], /--payout-date is for "kashf tabby"/],
    [[...good, '--currency', 'XYZ'], /unknown currency "XYZ"/],
    [['tabby', 'report.xlsx', '--orders', 'orders.csv', '--map', 'order=x'], /--map is for "kashf report"/],
    [['tabby', 'report.xlsx', '--orders', 'orders.csv', '--minor-units'], /--minor-units is for "kashf report"/]
  ] as [string[], RegExp][]) {
    const { code, out, err } = kashf(...args);
    assert.equal(code, 2, args.join(' '));
    assert.equal(out, '');
    assert.match(err, message);
    assert.match(err, /^kashf: [^\n]+\n$/);
  }
  // Without the type column, the refund has no minus and looks like a second sale.
  assert.match(kashf(...start, '--map', 'order=Order No', '--map', 'amount=Gross', '--map', 'net=Net Payable').out, /Order 1001: /);
  assert.equal(kashf(...good, '--percent', '3', '--vat', '0').code, 1);
});

test('files whose amounts have a comma before the decimals', () => {
  put('comma.csv', 'order;amount\n1001;1 000,00\n1002;425,85\n');
  put('comma-report.csv', 'order;amount;fee;net\n1001;1.000,00;25,00;975,00\n1002;425,85;0,00;425,85\n');
  const args = ['report', 'comma-report.csv', '--orders', 'comma.csv', '--currency', 'DZD'];
  assert.match(kashf(...args).err, /"1\.000,00" is not an amount in DZD\. If the comma stands before the decimals, add --decimal-comma report/);
  assert.match(kashf(...args, '--decimal-comma', 'report').err, /comma\.csv: row 2 of the orders: .* add --decimal-comma orders/);
  const { code, out } = kashf(...args, '--decimal-comma', 'both');
  assert.equal(code, 0);
  assert.match(out, /^Payout in the report: 1400\.85 DZD$/m);
  assert.match(kashf(...args, '--decimal-comma', 'yes').err, /--decimal-comma is orders, report, both/);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'comma.csv', '--decimal-comma', 'both').err, /only one for "kashf tabby"/);
});

test('one sheet of an Excel file with several can be chosen', () => {
  put('sheets.xlsx', xlsx({ Info: sheetData([['x', 1]]), 'My orders': sheetData([['order', 'amount'], ['1001', 100]]), Payout: sheetData([['order', 'amount', 'fee'], ['1001', 100, 0]]) }));
  const args = ['report', 'sheets.xlsx', '--orders', 'sheets.xlsx', '--currency', 'SAR'];
  assert.match(kashf(...args).err, /the file has the sheets "Info", "My orders", "Payout": choose the one with the report with --report-sheet/);
  assert.match(kashf(...args, '--report-sheet', 'Payout').err, /choose the one with the orders with --orders-sheet/);
  assert.equal(kashf(...args, '--report-sheet', 'payout', '--orders-sheet', 'My orders').code, 0);
  assert.match(kashf(...args, '--report-sheet', 'Pay').err, /there is no sheet "Pay", only "Info", "My orders", "Payout"/);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--orders-sheet', 'x').err, /--orders-sheet is for an Excel file: a CSV file has no sheets/);
  assert.match(kashf('tabby', 'report.xlsx', '--orders', 'orders.csv', '--report-sheet', 'x').err, /--report-sheet is for "kashf report"/);
});
