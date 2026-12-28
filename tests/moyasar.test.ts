import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMoyasarSettlement, reconcile, type MoyasarLine } from '../src/index.js';

// The amounts of the examples in https://docs.moyasar.com/api/settlements/01-list-settlements and 03-list-settlement-lines.
const SETTLEMENT = { currency: 'SAR', amount: 24209, fee: 46, tax: 6 };
const line = (change: Partial<MoyasarLine> = {}): MoyasarLine => ({
  payment_id: 'pay-1', type: 'payment', currency: 'SAR', amount: 24209, fee: 791, tax: 103,
  transacted_at: '2026-12-20T10:00:00Z', source: { type: 'creditcard', company: 'mada' }, metadata: { cart_id: 'C-1' }, ...change
});

test('the example of Moyasar: the VAT is split from the fee, and the transfer fee is a line', () => {
  const report = readMoyasarSettlement(SETTLEMENT, [line()], { orderKey: 'cart_id' });
  assert.equal(report.total, 24163);
  assert.deepEqual(report.lines[0], {
    ref: 'C-1', id: 'pay-1', kind: 'sale', type: 'payment', method: 'mada', amount: 25000, fee: 688, vat: 103, net: 24209, date: '2026-12-20T10:00:00Z', raw: line()
  });
  assert.deepEqual(report.lines[1], { kind: 'other', type: 'settlement_fee', amount: 0, fee: 40, vat: 6, net: -46 });
  const result = reconcile({ report, orders: [{ ref: 'C-1', amount: 25000 }], rates: { percent: 2.35, fixed: 100, vatPercent: 15 }, received: 24163 });
  assert.deepEqual(result.issues, []);
});

test('refund, void, chargeback, penalty and VAT correction', () => {
  const report = readMoyasarSettlement({ currency: 'SAR', amount: 1, fee: 0, tax: 0 }, [
    line(),
    line({ type: 'refund', amount: -10000, fee: 0, tax: 0 }),
    line({ type: 'void', payment_id: 'pay-2', amount: -5000, fee: 0, tax: 0, metadata: null, source: null }),
    line({ type: 'chargeback', amount: -3000, fee: 0, tax: 0 }),
    line({ type: 'chargeback_penalty', amount: -1000, fee: 0, tax: 0 }),
    // "amount is the refunded VAT, and fee and tax are the same value as a negative"
    line({ type: 'vat_correction', amount: 2, fee: -2, tax: -2 })
  ], { orderKey: 'cart_id' });
  assert.deepEqual(report.lines.map((l) => [l.kind, l.amount, l.fee, l.vat, l.net]), [
    ['sale', 25000, 688, 103, 24209], ['refund', -10000, 0, 0, -10000], ['refund', -5000, 0, 0, -5000],
    ['chargeback', -3000, 0, 0, -3000], ['other', -1000, 0, 0, -1000], ['other', 0, 0, -2, 2]
  ]);
  assert.equal(report.lines[2]!.ref, undefined);
  assert.equal(report.lines[2]!.method, undefined);
});

test('a page that was not read shows up in the total', () => {
  const report = readMoyasarSettlement({ currency: 'SAR', amount: 48418, fee: 0, tax: 0 }, [line()]);
  const result = reconcile({ report, orders: [{ id: 'pay-1', amount: 25000 }] });
  assert.deepEqual(result.issues.map((issue) => [issue.type, issue.short]), [['report_total', -24209]]);
  assert.match(result.issues[0]!.message.en, /no line or page is missing/);
});

test('what is not understood is refused', () => {
  assert.throws(() => readMoyasarSettlement(SETTLEMENT, [line({ type: 'toString' })]), /unknown type "toString"/);
  assert.throws(() => readMoyasarSettlement(SETTLEMENT, [line({ currency: 'USD' })]), /conversion/);
  assert.throws(() => readMoyasarSettlement(SETTLEMENT, [line({ amount: 242.09 })]), /lines\[0\]\.amount must be a whole number/);
  assert.throws(() => readMoyasarSettlement({ ...SETTLEMENT, tax: undefined as unknown as number }, []), /settlement\.tax/);
});
