import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currencyDecimals, expectedFee, formatAmount, KashfError, parseAmount, parseCsv } from '../src/index.js';

test('amounts are read and written with the decimals of the currency', () => {
  for (const [text, currency, minor] of [
    ['1,200.50', 'SAR', 120050], ['1200.5', 'SAR', 120050], ['0.05', 'SAR', 5], ['-0.05', 'SAR', -5], ['\u22121,000', 'AED', -100000],
    ['1.500', 'KWD', 1500], ['1.5', 'KWD', 1500], ['12.300', 'SAR', 1230], ['0', 'SAR', 0], ['-0.00', 'SAR', 0], [' 7 ', 'SAR', 700], ['12,345,678.90', 'SAR', 1234567890]
  ] as const) assert.ok(Object.is(parseAmount(text, currency), minor), `${text} ${currency}`);
  for (const [value, minor] of [[1.005, 101], [4495.790000000001, 449579], [-194.75, -19475], [0.1 + 0.2, 30], [-0, 0], [8.55, 855]] as const) {
    assert.ok(Object.is(parseAmount(value, 'SAR'), minor), String(value));
  }
  for (const bad of ['', 'x', '1.234', '1,20.50', '12,34', '1.', '.5', '--1', '1e3', '99999999999999999', NaN, Infinity, 1e300]) {
    assert.throws(() => parseAmount(bad, 'SAR'), KashfError, String(bad));
  }
  assert.equal(formatAmount(120050, 'SAR'), '1200.50');
  assert.equal(formatAmount(-5, 'SAR'), '-0.05');
  assert.equal(formatAmount(1500, 'KWD'), '1.500');
  assert.equal(formatAmount(0, 'SAR'), '0.00');
  assert.throws(() => formatAmount(1.5, 'SAR'), KashfError);
});

test('negative amounts are written in several ways', () => {
  for (const text of ['-50.00', '- 50.00', '50.00-', '50.00 -', '50.00\u2212', '(50.00)', '( 50.00 )', '(٥٠٫٠٠)']) assert.equal(parseAmount(text, 'SAR'), -5000, text);
  for (const bad of ['(50.00', '50.00)', '(-50.00)', '-50.00-', '((50.00))', '()', '-']) assert.throws(() => parseAmount(bad, 'SAR'), KashfError, bad);
});

test('a comma can stand before the decimals, when you say so', () => {
  const read = (text: string, currency = 'DZD') => parseAmount(text, currency, { decimalComma: true });
  for (const text of ['1200,50', '1.200,50', '1 200,50', '1\u00A0200,50', '1\u202F200,5']) assert.equal(read(text), 120050, text);
  assert.equal(read('1.200'), 120000);
  assert.equal(read('1,200', 'TND'), 1200);
  assert.equal(read('(12 345 678,90)'), -1234567890);
  for (const bad of ['1,200.50', '1200.50', '12,345', '1 2,50', '1  200']) assert.throws(() => read(bad), KashfError, bad);
  assert.throws(() => parseAmount('1200,50', 'DZD'), KashfError);
  for (const locale of ['fr-DZ', 'fr-FR', 'de-DE', 'ar-DZ', 'ar-TN']) assert.equal(read(new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(-1234567.8)), -123456780, locale);
});

test('amounts with Arabic or Persian digits are read too', () => {
  for (const [text, minor] of [['١٬٢٠٠٫٥٠', 120050], ['١٢٠٠.٥', 120050], ['۱۲۳', 12300], ['\u061C-٥٠٫٠٠', -5000], ['\u200E-50.00\u200F', -5000]] as const) {
    assert.equal(parseAmount(text, 'SAR'), minor, text);
  }
  for (const bad of ['١٬٢٠٫٥٠', '١٢،٥٠', '٫٥', '\u200F']) assert.throws(() => parseAmount(bad, 'SAR'), KashfError, bad);
  for (const minor of [5, 123456789, -120050]) {
    assert.equal(parseAmount(new Intl.NumberFormat('ar-SA', { minimumFractionDigits: 2 }).format(minor / 100), 'SAR'), minor);
  }
});

test('an unknown currency is refused, also when it is the name of an object method', () => {
  for (const currency of ['XXX', 'sar', '', 'toString']) assert.throws(() => currencyDecimals(currency), KashfError);
});

test('the fee and its VAT are rounded half up, each on its own', () => {
  assert.deepEqual(expectedFee(100000, { percent: 1.5, vatPercent: 15 }), { fee: 1500, vat: 225 });
  assert.deepEqual(expectedFee(100000, { percent: 2.75, fixed: 300, vatPercent: 14 }), { fee: 3050, vat: 427 });
  assert.deepEqual(expectedFee(50, { percent: 1, vatPercent: 0 }), { fee: 1, vat: 0 });
  assert.deepEqual(expectedFee(49, { percent: 1, vatPercent: 0 }), { fee: 0, vat: 0 });
  assert.deepEqual(expectedFee(100000, { percent: 5.99, fixed: 150, vatPercent: 15 }), { fee: 6140, vat: 921 });
  assert.deepEqual(expectedFee(10_000_000, { percent: 1, fixed: 100, max: 20000, vatPercent: 15 }), { fee: 20000, vat: 3000 });
  assert.deepEqual(expectedFee(-20000, { percent: 3.5, fixed: 100, vatPercent: 5, refundPercent: 2.5 }), { fee: -500, vat: -25 });
  assert.deepEqual(expectedFee(-20000, { percent: 3.5, fixed: 100, vatPercent: 5 }), { fee: 0, vat: 0 });
  // 2.2999% of a large amount, exact: a floating point product would be off
  assert.equal(expectedFee(9_007_199_254_740_991, { percent: 2.2999, vatPercent: 0 }).fee, Number((9_007_199_254_740_991n * 22999n + 500_000n) / 1_000_000n));
});

test('rates that make no sense are refused', () => {
  for (const rates of [
    { percent: -1, vatPercent: 15 }, { percent: 101, vatPercent: 15 }, { percent: 1.23456, vatPercent: 15 }, { percent: NaN, vatPercent: 15 },
    { percent: 1, vatPercent: undefined as unknown as number }, { percent: '2' as unknown as number, vatPercent: 15 },
    { percent: 1, vatPercent: 15, fixed: 1.5 }, { percent: 1, vatPercent: 15, max: -1 }, { percent: 1, vatPercent: 15, refundPercent: 200 }
  ]) assert.throws(() => expectedFee(100, rates), KashfError, JSON.stringify(rates));
});

test('CSV: quotes, line breaks, empty fields and a byte order mark', () => {
  assert.deepEqual(parseCsv('\uFEFFa,"b ""c"", d"\r\n,\n"x\ny",\r\nz'), [['a', 'b "c", d'], ['', ''], ['x\ny', ''], ['z']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('a\rb\n\nc'), [['a'], ['b'], [''], ['c']]);
  assert.throws(() => parseCsv('a,"b'), KashfError);
});
