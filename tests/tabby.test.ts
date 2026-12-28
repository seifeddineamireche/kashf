import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KashfError, readTabbyCsv, readTabbyRows, reconcile } from '../src/index.js';

// The sample payout of https://docs.tabby.ai/merchant-dashboard/payouts-and-settlements/settlement-reports,
// in the layout before January 2027 and in the one after it.
const OLD = ['Order Number', 'Sale/Refund Date', 'Merchant Name', 'Merchant Code', 'Product Type', 'Type', 'Currency', 'Order Amount', 'Commission Rate', 'Refundable Commission', 'Non Refundable Commission', 'Fixed Fee', 'Total Fee', 'VAT Amount', 'VAT Rate', 'Total Deduction', 'Transferred amount', 'Transfer Date'];
const NEW = OLD.flatMap((name) => (name === 'Order Number' ? [name, 'Payment ID'] : name === 'Merchant Name' ? ['Store'] : [name]));
type Row = Record<string, string | number | Date>;
const TX: Row[] = (
  [
    ['PS-100231', '9013f692-aa4a-59ea-ad87-ca4b466d1f3b', '01/11/2026 10:00', 'Installments: 3 Months', 'sale', 1000, 25, 10, 1, 36, 1.8, 37.8, 962.2],
    ['PS-100232', 'e161fb5a-43b7-50af-9086-ce9f69842d3e', '01/11/2026 10:00', 'Installments: 2 Months', 'sale', 425.85, 10.65, 4.26, 1, 15.91, 0.8, 16.71, 409.14],
    ['PS-100233', '29f45ce4-bb12-5b67-9a32-b9002c84c47e', '31/10/2026 10:00', 'Installments: 11 Months', 'sale', 2400, 60, 24, 1, 85, 4.25, 89.25, 2310.75],
    ['PS-100234', '720cb4ed-d4a0-5d9a-8875-3f50f44fa26d', '31/10/2026 10:00', 'Installments', 'sale', 310, 7.75, 3.1, 1, 11.85, 0.59, 12.44, 297.56],
    ['PS-100235', 'b852d369-95fd-55b5-bb28-680f4289ca2c', '30/10/2026 10:00', 'Pay later', 'sale', 750, 18.75, 7.5, 1, 27.25, 1.36, 28.61, 721.39],
    ['PS-100198', '2ff310c7-271d-505f-83af-55f9ffe73cbd', '30/10/2026 10:00', 'Installments: 3 Months', 'partial refund', -200, -5, 0, 0, -5, -0.25, -5.25, -194.75]
  ] as const
).map(([ref, id, date, product, type, amount, refundable, kept, fixed, fee, vat, deduction, net]) => ({
  'Order Number': ref, 'Payment ID': id, 'Sale/Refund Date': date, Store: 'Sample Store', 'Merchant Name': 'Sample Store', 'Merchant Code': 'ae', 'Product Type': product, Type: type, Currency: 'AED', 'Order Amount': amount, 'Commission Rate': 3.5, 'Refundable Commission': refundable, 'Non Refundable Commission': kept, 'Fixed Fee': fixed, 'Total Fee': fee, 'VAT Amount': vat, 'VAT Rate': 0.05, 'Total Deduction': deduction, 'Transferred amount': net, 'Transfer Date': '03/11/2026 10:00'
}));
const PAYOUT_FEE: Row = { 'Product Type': 'Payout fee', 'Total Fee': 10, 'VAT Amount': 0.5, 'VAT Rate': 0.05, 'Transferred amount': -10.5 };
const TOTALS: Row = { 'Order Amount': 4685.85, 'Refundable Commission': 117.15, 'Non Refundable Commission': 48.86, 'Fixed Fee': 5, 'Total Fee': 171.01, 'VAT Amount': 8.55, 'Total Deduction': 179.56, 'Transferred amount': 4495.79 };
const HEAD = [['', 'tabby'], ['', 'Settlement Report'], [], ['', 'Merchant details'], ['', 'Date', '02/11/2026'], ['', 'Statement #', 'Tabby20261102AED'], ['', 'Company Name', 'Sample Trading LLC'], [], [], []];
const NOTE = [[], ['', 'Note: This is not an official tax invoice, you will receive your tax invoice after the end of the month.']];
const sheet = (columns: string[], rows: Row[]): unknown[][] => [...HEAD, ['', ...columns], ...rows.map((row) => ['', ...columns.map((name) => row[name] ?? '')]), ...NOTE];
const without = (columns: string[], ...names: string[]) => columns.filter((name) => !names.includes(name));

const ORDERS = [
  { ref: 'PS-100231', amount: 100000 },
  { ref: 'PS-100232', amount: 42585 },
  { ref: 'PS-100233', amount: 240000 },
  { ref: 'PS-100234', amount: 31000 },
  { ref: 'PS-100235', amount: 75000 },
  { ref: 'PS-100198', amount: -20000 }
];
const RATES = { percent: 3.5, fixed: 100, vatPercent: 5, refundPercent: 2.5 };

for (const [name, columns] of [['before', OLD], ['after', NEW]] as const) {
  test(`the sample report of Tabby is right to the last fils, layout ${name} January 2027`, () => {
    const report = readTabbyRows(sheet(columns, [...TX, PAYOUT_FEE, TOTALS]));
    assert.equal(report.currency, 'AED');
    assert.equal(report.total, 449579);
    assert.equal(report.lines.length, 7);
    assert.deepEqual(report.lines[1], {
      ref: 'PS-100232',
      ...(name === 'after' && { id: 'e161fb5a-43b7-50af-9086-ce9f69842d3e' }),
      kind: 'sale', type: 'sale', method: 'Installments: 2 Months', amount: 42585, fee: 1591, vat: 80, net: 40914,
      date: '2026-11-01T10:00:00.000Z', payoutDate: '2026-11-03T10:00:00.000Z'
    });
    assert.deepEqual(report.lines[6], { kind: 'other', type: 'Payout fee', amount: 0, fee: 1000, vat: 50, net: -1050 });
    const result = reconcile({ report, orders: ORDERS, rates: RATES, received: 449579 });
    assert.deepEqual(result.issues, []);
    assert.equal(result.ok, true);
    assert.deepEqual(result.totals, { sales: 488585, refunds: -20000, chargebacks: 0, fees: 17101, vat: 855, held: 0, others: -1050, net: 449579 });
  });
}

test('cells may be text, numbers with rounding noise, dates and day numbers', () => {
  const rows: Row[] = [
    { ...TX[0]!, 'Order Number': 100231, 'Order Amount': '1,000.00', 'Transferred amount': 962.2000000000003, 'Sale/Refund Date': new Date('2026-11-01T10:00:00Z'), 'Transfer Date': 46329.416666666664 },
    { ...TX[5]!, 'Order Amount': '\u2212200.00' }
  ];
  const [sale, refund] = readTabbyRows(sheet(NEW, rows)).lines;
  assert.equal(sale!.ref, '100231');
  assert.equal(sale!.amount, 100000);
  assert.equal(sale!.net, 96220);
  assert.equal(sale!.date, '2026-11-01T10:00:00.000Z');
  assert.equal(sale!.payoutDate, '2026-11-03T10:00:00.000Z');
  assert.equal(refund!.amount, -20000);
});

test('a reserve period: the reserved amount is held, and the Capital rows count in both layouts', () => {
  const columns = NEW.flatMap((name) => (name === 'Transferred amount' ? ['Reserved amount', name] : [name]));
  const sale: Row = { ...TX[0]!, 'Reserved amount': 100, 'Transferred amount': 862.2 };
  const capital = (column: string): Row[] => [
    { 'Product Type': 'Capital Principle', [column]: -500 },
    { 'Product Type': 'Capital Fee', 'Total Fee': 45, 'VAT Amount': 2.25, 'VAT Rate': 0.05, [column]: -47.25 },
    { 'Product Type': 'Capital Advance', [column]: 5000 }
  ];
  const released: Row = { 'Product Type': 'Released reserved amount', 'Transferred amount': 30 };
  const after = readTabbyRows(sheet(columns, [sale, ...capital('Transferred amount'), released, { 'Order Amount': 1000, 'Transferred amount': 5344.95 }]));
  assert.equal(after.total, 534495);
  assert.equal(after.lines[0]!.held, 10000);
  assert.deepEqual(after.lines.map((line) => line.net), [86220, -50000, -4725, 500000, 3000]);
  assert.deepEqual(reconcile({ report: after, orders: [ORDERS[0]!], rates: RATES, received: 534495 }).issues, []);

  const before = readTabbyRows(sheet(columns, [sale, ...capital('Reserved amount'), released, { 'Order Amount': 1000, 'Transferred amount': 892.2 }]));
  assert.deepEqual(before.lines, after.lines);
  assert.equal(before.total, undefined, 'the totals row of the old layout is not used when amounts stand in another column');
});

test('the report of one store: the rows that were one column too far left are read', () => {
  const columns = OLD.flatMap((name) => (name === 'Sale/Refund Date' ? [name, 'Merchant ID'] : [name]));
  const shifted: Row = { 'Merchant Code': 'Payout fee', 'Fixed Fee': 10, 'Total Fee': 0.5, 'VAT Amount': 0.05, 'Total Deduction': -10.5 };
  for (const fee of [shifted, PAYOUT_FEE]) {
    const report = readTabbyRows(sheet(columns, [...TX, fee, TOTALS]));
    assert.deepEqual(report.lines[6], { kind: 'other', type: 'Payout fee', amount: 0, fee: 1000, vat: 50, net: -1050 });
    assert.equal(reconcile({ report, orders: ORDERS, rates: RATES, received: 449579 }).ok, true);
  }
});

test('other charges, a summary row without a known name and other transaction types belong to no order', () => {
  const report = readTabbyRows(sheet(NEW, [
    TX[0]!,
    { ...TX[0]!, Type: 'adjustment', 'Order Amount': 5, 'Total Fee': 0, 'VAT Amount': 0, 'Transferred amount': 5 },
    { ...TX[0]!, Type: 'direct transfer', 'Payment ID': '00000000-0000-0000-0000-000000000000', 'Order Amount': 7, 'Total Fee': 0, 'VAT Amount': 0, 'Transferred amount': 7 },
    { ...TX[0]!, Type: 'Chargeback', 'Order Amount': -50, 'Total Fee': 0, 'VAT Amount': 0, 'Transferred amount': -50 },
    { Store: 'Other Charges', 'Transferred amount': -12 },
    { 'Product Type': 'Something new', 'Transferred amount': -3 }
  ]));
  assert.deepEqual(report.lines.map((line) => [line.kind, line.type, line.net]), [
    ['sale', 'sale', 96220], ['other', 'adjustment', 500], ['other', 'direct transfer', 700], ['chargeback', 'Chargeback', -5000], ['other', 'Other Charges', -1200], ['other', 'Something new', -300]
  ]);
  assert.equal(report.lines[2]!.id, undefined);
  assert.equal(report.total, undefined);
});

const CSV_COLUMNS = ['Order Number', 'Sale/Refund Date', 'Merchant Name', 'Merchant Code', 'Product Type', 'Type', 'Currency', 'Order Amount', 'Refundable Commission', 'Non Refundable Commission', 'Fixed Fee', 'Total Fee', 'VAT Amount', 'Vat Rate', 'Total Deduction', 'Transferred amount', 'Transfer Date', 'Number of instalments'];
const csv = (rows: string[]) => ['', '', ',Settlement Report', '', ',Date range,01/10/2026 - 30/11/2026', '', `,${CSV_COLUMNS.join(',')}`, '', ...rows, '', ',"Note: this is not a tax invoice, you will receive it later."'].join('\r\n');

test('the CSV file of many payouts: other columns, and the month comes first in its dates', () => {
  const row = ',PS-1,11/01/2026,"Store, ""Dubai""",ae,installments,sale,AED,"1,000.00",25.00,10.00,1.00,36.00,1.80,0.05,37.80,962.20,11/03/2026,4';
  const report = readTabbyCsv(`\uFEFF${csv([row])}`);
  assert.deepEqual(report, { currency: 'AED', lines: [{ ref: 'PS-1', kind: 'sale', type: 'sale', method: 'installments', amount: 100000, fee: 3600, vat: 180, net: 96220, date: '2026-11-01', payoutDate: '2026-11-03' }] });
});

test('a CSV file with two currencies is read one currency at a time', () => {
  const row = (ref: string, currency: string) => `,${ref},11/01/2026,Store,ae,installments,sale,${currency},100.00,2.50,1.00,1.00,4.50,0.23,0.05,4.73,95.27,11/03/2026,4`;
  const text = csv([row('A', 'AED'), row('B', 'SAR')]);
  assert.throws(() => readTabbyCsv(text), /AED and SAR/);
  assert.deepEqual(readTabbyCsv(text, { currency: 'SAR' }).lines.map((line) => line.ref), ['B']);
  assert.throws(() => readTabbyCsv(text, { currency: 'KWD' }), /not KWD/);
});

test('a file that is not understood is refused, with the row and the column', () => {
  assert.throws(() => readTabbyRows([['a', 'b']]), KashfError);
  assert.throws(() => readTabbyCsv(''), KashfError);
  assert.throws(() => readTabbyRows(sheet(without(NEW, 'VAT Amount'), TX)), /no column "vat amount"/);
  assert.throws(() => readTabbyRows(sheet(NEW, [{ ...TX[0]!, 'Transferred amount': '' }])), /row 12 of the Tabby report: Transferred amount is empty/);
  assert.throws(() => readTabbyRows(sheet(NEW, [TX[0]!, TX[1]!, { ...TX[2]!, 'Total Fee': '1.234' }])), /row 14 of the Tabby report: Total Fee is "1\.234"/);
  assert.throws(() => readTabbyRows(sheet(NEW, [TX[0]!, { 'Product Type': 'Payout fee' }])), /"Payout fee" has no amount/);
  assert.throws(() => readTabbyRows(sheet(NEW, [TX[0]!, TOTALS, TOTALS])), /already a row with totals/);
  assert.throws(() => readTabbyRows(sheet(NEW, [{ ...TX[0]!, 'Order Number': 100231, Type: '' }])), /row 12 of the Tabby report: Type is empty/);
  assert.throws(() => readTabbyCsv(',"open'), /quoted/);
});

test('a report without transactions takes its currency from the statement number', () => {
  const report = readTabbyRows(sheet(NEW, [PAYOUT_FEE, { 'Total Fee': 10, 'Transferred amount': -10.5 }]));
  assert.equal(report.currency, 'AED');
  assert.equal(report.total, -1050);
  assert.throws(() => readTabbyRows(sheet(NEW, [PAYOUT_FEE]).slice(10)), /pass \{ currency \}/);
});
