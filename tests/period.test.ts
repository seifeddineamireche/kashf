import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { KashfError, readOrderRows, readOrdersCsv, reconcile, type Order, type Period, type SettlementLine } from '../src/index.js';
import { run } from '../src/run.js';
import { sheetData, xlsx } from './xlsx-file.js';

const folder = mkdtempSync(join(tmpdir(), 'kashf-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const line = (ref: string, amount: number): SettlementLine => ({ ref, amount, fee: 0, vat: 0, net: amount });
const order = (ref: string, amount: number, day: number): Order => ({ ref, amount, date: `2026-11-${String(day).padStart(2, '0')}` });
const WEEK: Period = { from: '2026-11-08', to: '2026-11-14' };
const check = (orders: Order[], lines: SettlementLine[], period: Period | null = WEEK) => {
  const result = reconcile({ report: { currency: 'SAR', lines }, orders, ...(period && { period }) });
  return { issues: result.issues.map(({ type, ref, short }) => [type, ref, short]), outside: result.outsidePeriod };
};
const days = (...dates: unknown[]) => readOrderRows([['order', 'amount', 'Created at'], ...dates.map((date, i) => [i + 1, 10, date])], 'SAR', { date: 'created at' }).map(({ date }) => date);

test('an order of another day is no issue when the report does not have it', () => {
  const orders = [order('1', 100, 7), order('2', 200, 8), order('3', 300, 14), order('4', 400, 15)];
  assert.deepEqual(check(orders, [line('2', 200)]), { issues: [['missing_sale', '3', 300]], outside: 2 });
  assert.deepEqual(check(orders, [line('2', 200)], { from: '2026-11-08' }), { issues: [['missing_sale', '3', 300], ['missing_sale', '4', 400]], outside: 1 });
  assert.deepEqual(check(orders, [line('2', 200)], { to: '2026-11-08' }), { issues: [['missing_sale', '1', 100]], outside: 2 });
  for (const period of [null, {}]) assert.equal(check(orders, [], period).issues.length, 4);
});

test('an order of another day is compared when the report has it', () => {
  const orders = [order('1', 100, 7), order('2', 200, 20)];
  assert.deepEqual(check(orders, [line('1', 100), line('2', 200)]), { issues: [], outside: 0 });
  assert.deepEqual(check(orders, [line('1', 90)]), { issues: [['sale_amount', '1', 10]], outside: 1 });
});

test('a sale and a refund of one order can fall in different periods', () => {
  const orders = [order('1', 100, 2), order('1', -40, 10), order('2', 50, 10), order('2', -50, 16)];
  assert.deepEqual(check(orders, [line('1', -40), line('2', 50)]), { issues: [], outside: 2 });
  assert.deepEqual(check(orders, [line('2', 50)]), { issues: [['missing_refund', '1', -40]], outside: 2 });
});

test('an order that was paid in two parts may have one of them in the period', () => {
  const orders = [order('1', 60, 10), order('1', 40, 16)];
  assert.deepEqual(check(orders, [line('1', 60)]), { issues: [], outside: 1 });
  assert.deepEqual(check(orders, [line('1', 60), line('1', 40)]), { issues: [], outside: 0 });
  assert.deepEqual(check(orders, [line('1', 50)]), { issues: [['sale_amount', '1', 50]], outside: 0 });
  assert.deepEqual(check(orders, []), { issues: [['missing_sale', '1', 60]], outside: 1 });
});

test('a wrong period, or an order without a day, is refused', () => {
  const orders = [order('1', 100, 7)];
  for (const period of [{ from: '2026-11-31' }, { to: '01/11/2026' }, { from: '2026-11-08', to: '2026-11-07' }]) assert.throws(() => check(orders, [], period), KashfError);
  assert.throws(() => check([{ ref: '1', amount: 100 }], []), /orders\[0\]\.date must start with a day/);
  assert.throws(() => check([{ ref: '1', amount: 100, date: '7 Nov' }], []), KashfError);
  // A date with a time is what toISOString() gives.
  assert.deepEqual(check([{ ref: '1', amount: 100, date: '2026-11-14T23:59:59.000Z' }], []).issues, [['missing_sale', '1', 100]]);
});

test('reads the dates that shops and spreadsheets write', () => {
  const same = ['2026-11-03', '2026-11-03 23:30:00 +0300', '2026-11-03T10:00:00Z', '2026/11/3', '3 Nov 2026', '03-Nov-2026 10:00', 'November 3, 2026 9:15 am', 'Nov 3, 2026', '٢٠٢٦-١١-٠٣', 46329, 46329.99];
  assert.deepEqual(days(...same), same.map(() => '2026-11-03'));
  for (const wrong of ['2026-02-30', '2026-13-01', '03/11/26', 'yesterday', '', undefined, 20261103, 1793700000]) assert.throws(() => days(wrong), KashfError, String(wrong));
  assert.throws(() => days('2026-11-03', ''), /row 3 of the orders: order 2: there is no date/);
});

test('sees in the other dates whether the day or the month comes first', () => {
  assert.deepEqual(days('03/11/2026', '25/11/2026 10:00'), ['2026-11-03', '2026-11-25']);
  assert.deepEqual(days('11/03/2026', '11/25/2026 10:00'), ['2026-11-03', '2026-11-25']);
  assert.deepEqual(days('3.3.2026'), ['2026-03-03']);
  assert.throws(() => days('03/11/2026', '04/11/2026'), /can start with the day or with the month/);
  assert.throws(() => days('25/11/2026', '11/25/2026'), /some dates start with the day and others with the month/);
  const read = (dateOrder: 'dmy' | 'mdy') => readOrdersCsv('order,amount,day\n1,10.00,03/11/2026\n', 'SAR', { date: 'day' }, { dateOrder })[0]!.date;
  assert.equal(read('dmy'), '2026-11-03');
  assert.equal(read('mdy'), '2026-03-11');
});

test('the dates are not read unless their column is named', () => {
  assert.deepEqual(readOrdersCsv('order,date,date,amount\n1,soon,never,10.00\n', 'SAR'), [{ ref: '1', amount: 1000 }]);
  // A row with another product of the order, without an amount, needs no date.
  assert.deepEqual(readOrdersCsv('order,date,amount\n1,2026-11-03,10.00\n1,,\nTotal,,10.00\n', 'SAR', { date: 'date' }), [{ ref: '1', amount: 1000, date: '2026-11-03' }]);
});

test('kashf compares the orders of some days', () => {
  const put = (name: string, content: string | Uint8Array) => writeFileSync(join(folder, name), content);
  put('report.csv', 'order,amount,fee,net\n2,200.00,0.00,200.00\n');
  put('orders.csv', 'order,amount,date\n1,100.00,07/11/2026\n2,200.00,08/11/2026\n3,300.00,15/11/2026\n');
  put('unclear.csv', 'order,amount,date\n1,100.00,07/11/2026\n2,200.00,08/11/2026\n');
  put('orders.xlsx', xlsx({ Orders: sheetData([['order', 'amount', 'Created at'], ['1', 100, 46333], ['2', 200, 46334.5], ['3', 300, 46341]]) }));
  const kashf = (file: string, ...args: string[]) => {
    let out = '';
    const code = run(['report', 'report.csv', '--orders', file, '--currency', 'SAR', ...args], { cwd: folder, out: (text) => (out += text), err: (text) => (out += text) });
    return { code, out };
  };
  assert.equal(kashf('orders.csv').code, 1);
  const { code, out } = kashf('orders.csv', '--from', '2026-11-08', '--to', '2026-11-14');
  assert.equal(code, 0);
  assert.match(out, /No issues\.\n\n2 orders of other days are not in the report, which is no issue\./);
  assert.match(kashf('orders.csv', '--to', '2026-11-14', '--from', '2026-11-08', '--lang', 'ar').out, /طلبات من أيام أخرى غير موجودة في التقرير: 2\./);
  assert.equal(kashf('orders.xlsx', '--from', '2026-11-08', '--to', '2026-11-14', '--date-column', 'Created at').code, 0);

  for (const [args, message] of [
    [['--from', '8/11/2026'], /--from 8\/11\/2026 is not a day such as 2026-11-03/],
    [['--from', '2026-11-08', '--to', '2026-11-01'], /--to 2026-11-01 is before --from 2026-11-08/],
    [['--date-column', 'date'], /--date-column needs --from or --to/],
    [['--to', '2026-11-08', '--date-order', 'day'], /--date-order is dmy/],
    [['--to', '2026-11-08', '--date-column', 'Day'], /and "Day".*the one with the day with --date-column/]
  ] as const) {
    const result = kashf('orders.csv', ...args);
    assert.equal(result.code, 2);
    assert.match(result.out, message);
  }
  assert.match(kashf('unclear.csv', '--from', '2026-11-08').out, /^kashf: unclear\.csv: the dates can start with the day or with the month: for 25\/11\/2026 add --date-order dmy/);
  assert.equal(kashf('unclear.csv', '--from', '2026-11-08', '--date-order', 'dmy').code, 0);
});
