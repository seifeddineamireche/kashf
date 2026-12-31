import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CURRENCY_DECIMALS, KashfError, readOrderRows, readOrdersCsv } from '../src/index.js';

test('reads sales, refunds and payment IDs', () => {
  assert.deepEqual(readOrdersCsv('Order,Date,Amount,Refund,Payment_ID\r\n1001,2026-11-01,"1,000.50",,abc\r\n1002,2026-11-01,200,50,\r\n1003,2026-11-02,-30.00,,\r\n', 'SAR'), [
    { ref: '1001', id: 'abc', amount: 100050 },
    { ref: '1002', amount: 20000 },
    { ref: '1002', amount: -5000 },
    { ref: '1003', amount: -3000 }
  ]);
});

test('semicolons and tabs separate fields too', () => {
  const expected = [{ ref: '1,5', amount: 1500 }];
  assert.deepEqual(readOrdersCsv('order;amount\n1,5;1.500\n', 'KWD'), expected);
  assert.deepEqual(readOrdersCsv('order\tamount\n1,5\t1.500\n', 'KWD'), expected);
});

test('the columns can have other names, also in Arabic, below a title', () => {
  const rows = [['تقرير الطلبات'], [], ['رقم الطلب', 'العميل', 'إجمالي  الطلب', 'المسترجع'], [1001, 'x', 99.5, -10]];
  assert.deepEqual(readOrderRows(rows, 'SAR', { ref: 'رقم الطلب', amount: 'إجمالي الطلب', refund: 'المسترجع' }), [
    { ref: '1001', amount: 9950 },
    { ref: '1001', amount: -1000 }
  ]);
});

test('an order with several products has its amount in the first row only', () => {
  assert.deepEqual(readOrdersCsv('order,amount,product\n1,30.00,a\n1,,b\n1,,c\n\n2,0.00,free\n', 'SAR'), [{ ref: '1', amount: 3000 }]);
});

test('an amount can have its currency beside it, as a code or a sign', () => {
  const read = (amount: string, currency = 'SAR') => readOrderRows([['order', 'amount'], ['1', amount]], currency)[0]!.amount;
  for (const amount of ['SAR 1,200.50', '1,200.50 sar', '1,200.50 ر.س', '1,200.50 ر.س.\u200F', '\u200Fر.س.\u200F ١٬٢٠٠٫٥٠', '1200.50 ريال', 'SR 1200.50', 'SR1200.50', '\uFDFC1200.50', '\u20C1 1200.50']) {
    assert.equal(read(amount), 120050, amount);
  }
  for (const amount of ['-SAR 50.00', 'SAR -50.00', '50.00- SAR', '50.00 SAR-', '(SAR 50.00)', 'SAR (50.00)', '(50.00 ر.س)']) assert.equal(read(amount), -5000, amount);
  // The sign of another currency is refused, and so is one without an amount.
  for (const amount of ['100.00 ر.ق', 'USD 100.00', '$100.00', 'SAR', 'SAR 100.00 SAR', '100.00 SARS']) assert.throws(() => read(amount), KashfError, amount);
  // Every currency, as Arabic and English pages show it.
  for (const [currency, decimals] of Object.entries(CURRENCY_DECIMALS)) {
    for (const locale of ['ar-SA', 'ar-AE', 'ar-EG', 'en-US', 'en-GB']) {
      for (const currencySign of ['standard', 'accounting'] as const) {
        const amount = new Intl.NumberFormat(locale, { style: 'currency', currency, currencySign, minimumFractionDigits: decimals }).format(-1234.5);
        assert.equal(read(amount, currency), -1234.5 * 10 ** decimals, `${locale} ${JSON.stringify(amount)}`);
      }
    }
  }
});

test('the row with the sums is not an order', () => {
  const expected = [{ ref: '1', amount: 1000 }, { ref: '2', amount: 500 }];
  for (const sums of ['Total,,15.00', ',Total:,15.00', 'المجموع,,15.00', 'Subtotal,,15.00\nGrand total,,15.00']) {
    assert.deepEqual(readOrdersCsv(`order,date,amount\n1,2026-11-01,10.00\n2,2026-11-01,5.00\n${sums}\n`, 'SAR'), expected, sums);
  }
  // In a row with an order number, the word is part of something else.
  assert.deepEqual(readOrdersCsv('order,product,amount\n1,Total Care,10.00\n', 'SAR'), [{ ref: '1', amount: 1000 }]);
});

test('says which row is wrong instead of skipping it', () => {
  const refused = (text: string, message: RegExp, columns = {}) => assert.throws(() => readOrdersCsv(text, 'SAR', columns), (error) => error instanceof KashfError && message.test(error.message));
  refused('order,amount\n1,10\n2,\n', /row 3 of the orders: order 2 has no amount/);
  refused('order,amount\n,10\n', /row 2 of the orders: there is an amount, but no order number/);
  refused('order;amount\n1;12,50\n', /row 2 of the orders: "12,50" is not an amount in SAR/);
  refused('Name,Total\n1,10\n', /no row of the orders has the columns "order" and "amount"\. The first row has: "Name", "Total"/);
  refused('order,amount\n1,10\n', /the columns "order" and "amount" and "Refunded"/, { refund: 'Refunded' });
  refused('', /The first row has: nothing/);
  refused('order,amount,Amount\n1,10,99\n', /the file of the orders has the column "amount" twice/);
});
