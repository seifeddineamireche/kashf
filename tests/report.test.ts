import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmount, KashfError, readReportCsv, readReportRows, reconcile, type ReportOptions, type SettlementLine } from '../src/index.js';

const csv = (...rows: string[]) => `${rows.join('\n')}\n`;
const numbers = (lines: readonly SettlementLine[]) => lines.map(({ ref, id, amount, fee, vat, held = 0, net }) => [ref ?? id ?? '', amount, fee, vat, held, net]);

test('reads a report whose columns have the names of the documentation', () => {
  const report = readReportCsv(csv('order,payment_id,type,amount,fee,vat,held,net', '1001,p1,Sale,100.00,2.50,0.38,5.00,92.12', '1001,p2,Refund,-40.00,-1.00,-0.15,,-38.85'), 'SAR');
  assert.deepEqual(report, {
    currency: 'SAR',
    lines: [
      { ref: '1001', id: 'p1', kind: 'sale', type: 'Sale', amount: 10000, fee: 250, vat: 38, held: 500, net: 9212 },
      { ref: '1001', id: 'p2', kind: 'refund', type: 'Refund', amount: -4000, fee: -100, vat: -15, net: -3885 }
    ]
  });
});

test('the columns can have other names, below a title, with a line of totals', () => {
  const rows = [
    ['كشف التسوية'],
    ['التاجر', 'متجر'],
    [],
    ['رقم الطلب', 'المبلغ', 'العمولة', 'الضريبة', 'الصافي'],
    [1001, 200, 6, 0.9, 193.1],
    [1002, 100, 3, 0.45, 96.55],
    ['المجموع الفرعي', 300, 9, 1.35, 289.65],
    ['رسوم التحويل', '', 5, 0.75, -5.75],
    ['الإجمالي', 300, 14, 2.1, 283.9]
  ];
  const report = readReportRows(rows, 'SAR', { columns: { ref: 'رقم الطلب', amount: 'المبلغ', fee: 'العمولة', vat: 'الضريبة', net: 'الصافي' } });
  assert.equal(report.total, 28390);
  assert.deepEqual(numbers(report.lines), [
    ['1001', 20000, 600, 90, 0, 19310],
    ['1002', 10000, 300, 45, 0, 9655],
    ['', 0, 500, 75, 0, -575]
  ]);
  assert.equal(report.lines[2]!.type, 'رسوم التحويل');
});

test('a line without an order number belongs to no order', () => {
  const report = readReportCsv(csv('order,description,amount,fee,vat,net', '1,Sale,100,3,0.45,96.55', ',Transfer fee,,5,0.75,-5.75', ',Correction,-2,,,-2', ',Loan,,,,-50', ',Total,98,8,1.20,38.80', ',Paid on Sunday,,,,'), 'SAR');
  assert.equal(report.total, 3880);
  assert.deepEqual(report.lines.slice(1), [
    { kind: 'other', type: 'Transfer fee', amount: 0, fee: 500, vat: 75, net: -575 },
    { kind: 'other', type: 'Correction', amount: -200, fee: 0, vat: 0, net: -200 },
    { kind: 'other', type: 'Loan', amount: -5000, fee: 0, vat: 0, net: -5000 }
  ]);
  const result = reconcile({ report, orders: [{ ref: '1', amount: 10000 }], received: 3880 });
  assert.equal(result.ok, true);
  assert.equal(result.totals.others, -5775);
});

test('a last line with nothing but sums is the total, also with the currency in it', () => {
  assert.equal(readReportCsv(csv('order,amount,net', '1,100,97', '2,50,48.5', ',150,145.5'), 'SAR').total, 14550);
  const report = readReportCsv(csv('order,amount,net', '1,SAR 100.00,97.00 sar', ',SAR 100.00,SAR 97.00'), 'SAR');
  assert.deepEqual([report.total, report.lines.length, report.lines[0]!.net], [9700, 1, 9700]);
});

test('a customer whose name starts with "Total" is not a line of totals', () => {
  const report = readReportCsv(csv('order,customer,amount,net', '7,Total Energies,100,97', 'Total,,100,97'), 'SAR');
  assert.deepEqual([report.lines.length, report.total], [1, 9700]);
});

test('fees that are written with a minus, and refunds without one', () => {
  assert.deepEqual(numbers(readReportCsv(csv('order,amount,fee,vat,net', '1,100,-3,-0.45,96.55', '1,-100,3,0.45,-96.55'), 'SAR').lines), [
    ['1', 10000, 300, 45, 0, 9655],
    ['1', -10000, -300, -45, 0, -9655]
  ]);
  const unsigned = csv('order,type,amount,fee,vat,net', '1,sale,100,3,0.45,96.55', '1,refund,100,3,0.45,96.55', '2,sale,50,1.50,0.23,48.27', '2,refund,50,1,0.15,51.15');
  assert.deepEqual(numbers(readReportCsv(unsigned, 'SAR').lines), [
    ['1', 10000, 300, 45, 0, 9655],
    ['1', -10000, -300, -45, 0, -9655], // the fee came back
    ['2', 5000, 150, 23, 0, 4827],
    ['2', -5000, 100, 15, 0, -5115] // the refund cost a fee
  ]);
  assert.throws(() => readReportCsv(csv('order,type,amount,fee', '1,refund,100,3'), 'SAR'), /row 2 of the report: it does not say whether the fee of this refund came back/);
});

test('a fee that adds up in neither direction stays as it is, and is an issue', () => {
  const report = readReportCsv(csv('order,amount,fee,vat,net', '1,100,3,0.45,90', '1,-100,-3,-0.45,-90'), 'SAR');
  assert.deepEqual(numbers(report.lines), [['1', 10000, 300, 45, 0, 9000], ['1', -10000, -300, -45, 0, -9000]]);
  assert.deepEqual(reconcile({ report, orders: [{ ref: '1', amount: 10000 }, { ref: '1', amount: -10000 }] }).issues.map((issue) => issue.type), ['line_sum', 'line_sum']);
});

test('one sale whose fee was paid back does not turn the other fees around', () => {
  const report = readReportCsv(csv('order,amount,fee,vat', '1,100,3,0.45', '2,100,-1,-0.15', '3,50,0,0'), 'SAR');
  assert.deepEqual(numbers(report.lines), [['1', 10000, 300, 45, 0, 9655], ['2', 10000, -100, -15, 0, 10115], ['3', 5000, 0, 0, 0, 5000]]);
});

test('a chargeback takes money or returns it, as the net says', () => {
  assert.deepEqual(numbers(readReportCsv(csv('net,order,type,amount', '-100,1,Chargeback,100', '100,1,chargeback,100', '-100,1,Chargeback,-100', '-115,2,Chargeback,100'), 'SAR').lines), [
    ['1', -10000, 0, 0, 0, -10000],
    ['1', 10000, 0, 0, 0, 10000],
    ['1', -10000, 0, 0, 0, -10000],
    ['2', -10000, 1500, 0, 0, -11500]
  ]);
  assert.deepEqual(numbers(readReportCsv(csv('order,type,amount,fee', '1,Chargeback,-100,15'), 'SAR').lines), [['1', -10000, 1500, 0, 0, -11500]]);
});

test('charges in a report without a net', () => {
  const report = readReportCsv(csv('order,what,amount,fee,vat,held', '1,,100,3,0.45,10', ',Transfer fee,,5,0.75,', ',Correction,-20,1,0.15,2'), 'SAR');
  assert.deepEqual(numbers(report.lines), [['1', 10000, 300, 45, 1000, 8655], ['', 0, 500, 75, 0, -575], ['', -2000, 100, 15, 200, -2315]]);
  assert.equal(readReportCsv(csv('order,date,what,amount,net', '1,1 Nov,,100,97', ',2 Nov,Total,100,97'), 'SAR').total, 9700);
  assert.deepEqual(readReportCsv(csv('order,amount,net'), 'SAR'), { currency: 'SAR', lines: [] });
});

test('a refund whose fee has no minus, with a part that is held', () => {
  const report = readReportCsv(csv('order,amount,fee,vat,held,net', '1,-100,3,0.45,-10,-86.55', '1,-100,3,0.45,-10,-93.45'), 'SAR');
  assert.deepEqual(numbers(report.lines), [['1', -10000, -300, -45, -1000, -8655], ['1', -10000, 300, 45, -1000, -9345]]);
});

test('what is missing between the fee, the VAT and the net is worked out', () => {
  const line = (header: string, row: string, options: ReportOptions = {}) => numbers(readReportCsv(csv(`order,${header}`, `1,${row}`), 'SAR', options).lines)[0]!.slice(1);
  const expected = [10000, 300, 45, 0, 9655];
  assert.deepEqual(line('amount,fee,vat', '100,3,0.45'), expected);
  assert.deepEqual(line('amount,vat,net', '100,0.45,96.55'), expected);
  assert.deepEqual(line('amount,net', '100,96.55', { feeIncludesVat: 15 }), expected);
  assert.deepEqual(line('amount,fee', '100,3.45', { feeIncludesVat: 15 }), expected);
  assert.deepEqual(line('amount,fee,vat', '100,3.45,0.45', { feeIncludesVat: 15 }), expected);
  assert.deepEqual(line('amount,net', '100,96.55'), [10000, 345, 0, 0, 9655]);
  // The column says how much VAT is in the fee, also when it is not the percentage.
  assert.deepEqual(numbers(readReportCsv(csv('vat,order,amount,fee', '0.40,1,100,3.45'), 'SAR', { feeIncludesVat: 15 }).lines), [['1', 10000, 305, 40, 0, 9655]]);
  assert.deepEqual(numbers(readReportCsv(csv('vat,order,amount,net', '0.40,1,100,96.55'), 'SAR', { feeIncludesVat: 15 }).lines), [['1', 10000, 305, 40, 0, 9655]]);
  assert.deepEqual(line('amount,fee,vat,net', '10000,300,45,"9,655"', { minorUnits: true }), expected);
});

test('only the lines in one currency are read', () => {
  const both = csv('order,currency,amount,net', '1,SAR,100,97', '2,AED,50,48', ',,150,145');
  assert.deepEqual(readReportCsv(both, 'SAR'), { currency: 'SAR', lines: [{ ref: '1', amount: 10000, fee: 300, vat: 0, net: 9700 }] });
  assert.throws(() => readReportCsv(both, 'KWD'), /the report holds SAR and AED, not KWD/);
});

test('words in the type column have to be known', () => {
  const text = csv('order,type,amount,net', '1,Captured,100,97', '2,Visa,100,97', '3,Sale,100,97');
  assert.throws(() => readReportCsv(text, 'SAR'), /the column "type" of the report has words that kashf does not know: "Captured", "Visa"\./);
  assert.deepEqual(readReportCsv(text, 'SAR', { kinds: { captured: 'sale', VISA: 'other' } }).lines.map((line) => line.kind), ['sale', 'other', 'sale']);
  assert.deepEqual(readReportCsv(text, 'SAR', { columns: { type: '' } }).lines.map((line) => line.kind), [undefined, undefined, undefined]);
});

test('says what is wrong instead of guessing', () => {
  const refused = (text: string, message: RegExp, options: ReportOptions = {}) => assert.throws(() => readReportCsv(text, 'SAR', options), (error) => error instanceof KashfError && message.test(error.message));
  refused(csv('Report of November', 'Order No;Gross;MDR', '1;100;3'), /^the report has no column "order" or "payment_id", and none "amount", and none "fee" or "net"\. Its columns are: "Order No", "Gross", "MDR"$/);
  refused(csv('order,amount,net', '1,100,97'), /^the report has no column "MDR"\. Its columns are: "order", "amount", "net"$/, { columns: { fee: 'MDR' } });
  refused('', /Its columns are: none, the file is empty$/);
  refused(csv('order,amount,amount,net', '1,100,90,97'), /the report has the column "amount" twice/);
  refused(csv('order,amount,net', '1,,97'), /row 2 of the report: the amount is empty/);
  refused(csv('order,amount,net', '1,100,'), /row 2 of the report: the net is empty/);
  refused(csv('net,order,amount,fee', ',1,100,3'), /row 2 of the report: the net is empty/);
  refused(csv('order,amount,net', '1,100,97', '', '2,1.234,1'), /row 4 of the report: "1\.234" is not an amount in SAR/);
  refused(csv('order,amount,net', '1,100.5,97'), /row 2 of the report: "100\.5" is not a whole number/, { minorUnits: true });
  refused(csv('order,amount,net', '1,1,1', 'Total,1,1', 'Grand total,1,2'), /row 4 of the report: there is already a line with another total/);
  refused(csv('order,amount,net', '1,1,1'), /feeIncludesVat must be the VAT in percent, got 150/, { feeIncludesVat: 150 });
});

// Writes the same payout in the way of many different providers. Whatever the file looks like, the lines have to be the same.
test('3000 random reports are read as what they say', () => {
  let seed = 20261230;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const some = (percent: number) => random(100) < percent;
  for (let round = 0; round < 3000; round++) {
    const currency = ['SAR', 'AED', 'KWD'][random(3)]!;
    const vatPercent = [0, 5, 15][random(3)]!;
    const withHeld = some(20);
    const lines: SettlementLine[] = [];
    for (let i = random(6) + 1; i > 0; i--) {
      const sale = lines.length === 0 || some(65);
      const size = random(200000) + 1000;
      const deduction = (percent: number) => Math.round((size * percent) / 1000);
      // On a refund, the fee comes back (negative), stays, or a new one is taken.
      const fee = sale ? deduction(random(60) + 5) : [-deduction(random(40) + 1), 0, deduction(random(20) + 1)][random(3)]!;
      const vat = Math.sign(fee) * Math.round((Math.abs(fee) * vatPercent) / 100) || 0;
      const amount = sale ? size : -size;
      const held = withHeld && sale ? deduction(50) : 0;
      lines.push({ ref: `A${1000 + lines.length}`, kind: sale ? 'sale' : 'refund', amount, fee, vat, held, net: amount - fee - vat - held });
    }

    const hasNet = some(70);
    const hasFee = !hasNet || some(80);
    const vatIncluded = some(40);
    const hasVat = !vatIncluded || some(50);
    const unsignedRefunds = hasNet && some(40);
    const hasType = unsignedRefunds || some(40);
    const feeSign = some(30) ? -1 : 1;
    const minorUnits = some(20);
    const write = (value: number) => (minorUnits ? String(value) : some(50) ? formatAmount(value, currency) : `${currency} ${formatAmount(value, currency)}`);
    const cell = (line: SettlementLine, column: string): string => {
      const refund = line.kind === 'refund';
      const plain = (value: number) => (unsignedRefunds && refund ? Math.abs(value) : value);
      const fee = vatIncluded ? line.fee + line.vat : line.fee;
      if (column === 'No') return line.ref!;
      if (column === 'What') return refund ? 'Returned' : 'Captured';
      if (column === 'Gross') return write(plain(line.amount));
      if (column === 'MDR') return write(unsignedRefunds ? Math.abs(fee) : fee * feeSign || 0);
      if (column === 'Tax') return write(unsignedRefunds ? Math.abs(line.vat) : line.vat * feeSign || 0);
      if (column === 'Reserve') return write(line.held!);
      return column === 'Net' ? write(plain(line.net)) : 'Visa, "Gold"';
    };
    const header = ['No', 'Gross', 'Card', ...(hasType ? ['What'] : []), ...(hasFee ? ['MDR'] : []), ...(hasVat ? ['Tax'] : []), ...(withHeld ? ['Reserve'] : []), ...(hasNet ? ['Net'] : [])].sort(() => random(3) - 1);
    const delimiter = [',', ';', '\t'][random(3)]!;
    const row = (cells: string[]) => cells.map((value) => (/[",;\t]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)).join(delimiter);
    const total = lines.reduce((sum, line) => sum + line.net, 0);
    const text = csv(...(some(50) ? ['Payout of November', ''] : []), row(header), ...lines.map((line) => row(header.map((column) => cell(line, column)))), ...(hasNet ? [row(header.map((column) => (column === 'Net' ? write(total) : column === 'No' ? 'Total' : '')))] : []));

    const report = readReportCsv(text, currency, {
      columns: { ref: 'No', amount: 'gross', ...(hasType && { type: 'What' }), ...(hasFee && { fee: 'MDR' }), ...(hasVat && { vat: 'Tax' }), ...(withHeld && { held: 'Reserve' }), ...(hasNet && { net: 'Net' }) },
      kinds: { captured: 'sale', returned: 'refund' },
      ...(vatIncluded && { feeIncludesVat: vatPercent }),
      minorUnits
    });
    assert.deepEqual(numbers(report.lines), numbers(lines), text);
    assert.equal(report.total, hasNet ? total : undefined);
  }
});

test('the sign of the currency beside an amount is not the name of a line', () => {
  const report = readReportCsv('order,amount,fee,net,note\n1,100.00 ر.س,2.00 ر.س,98.00 ر.س,\n,,,5.00- ر.س,Transfer fee\n,100.00 ر.س,2.00 ر.س,93.00 ر.س,\n', 'SAR');
  assert.deepEqual(report.lines.map(({ type, net }) => [type, net]), [[undefined, 9800], ['Transfer fee', -500]]);
  assert.equal(report.total, 9300);
});
