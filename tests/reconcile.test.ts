import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issuesToCsv, KashfError, reconcile, type Order, type Rates, type SettlementLine } from '../src/index.js';

const RATES: Rates = { percent: 5.99, fixed: 150, vatPercent: 15, refundPercent: 0 };
/** A correct line under RATES, unless `change` says otherwise. */
const line = (ref: string, amount: number, change: Partial<SettlementLine> = {}): SettlementLine => {
  const fee = change.fee ?? (amount > 0 ? Math.round((amount * 599) / 10000) + 150 : 0);
  const vat = change.vat ?? Math.round((fee * 15) / 100);
  return { ref, amount, fee, vat, net: amount - fee - vat, ...change };
};
const run = (orders: Order[], lines: SettlementLine[], more: { received?: number; total?: number; rates?: Rates } = {}) =>
  reconcile({
    orders,
    report: { currency: 'SAR', lines, ...(more.total !== undefined && { total: more.total }) },
    rates: more.rates ?? RATES,
    ...(more.received !== undefined && { received: more.received })
  });
const brief = (result: ReturnType<typeof run>) => result.issues.map((issue) => [issue.type, issue.ref ?? issue.id, issue.short]);

test('a report that is right gives no issue', () => {
  const lines = [line('A', 100000), line('B', 25000), line('A', -30000)];
  const result = run([{ ref: 'A', amount: 100000 }, { ref: 'A', amount: -30000 }, { ref: 'B', amount: 25000 }], lines, { received: 92939 + 23105 - 30000 });
  assert.equal(result.issues.length === 0 && result.ok, true, JSON.stringify(brief(result)));
  assert.equal(result.short, 0);
  assert.equal(result.feesNotChecked, 0);
});

test('a refund that is not in your orders is an issue, also when it is the only line', () => {
  assert.deepEqual(brief(run([], [line('A', -20000)])), [['unknown_refund', 'A', 20000]]);
  assert.deepEqual(brief(run([{ ref: 'A', amount: 50000 }], [line('A', 50000), line('A', -20000)])), [['unknown_refund', 'A', 20000]]);
});

test('a refund that is deducted twice, and one that is too large', () => {
  const orders = [{ ref: 'A', amount: 50000 }, { ref: 'A', amount: -20000 }];
  assert.deepEqual(brief(run(orders, [line('A', -20000), line('A', 50000), line('A', -20000)])), [['refund_amount', 'A', 20000]]);
  assert.deepEqual(brief(run(orders, [line('A', 50000), line('A', -25000)])), [['refund_amount', 'A', 5000]]);
  assert.deepEqual(brief(run(orders, [line('A', 50000)])), [['missing_refund', 'A', -20000]]);
});

test('an order that is captured in parts: right in total, one part missing, one part twice', () => {
  const orders = [{ ref: 'A', amount: 100000 }];
  assert.deepEqual(brief(run(orders, [line('A', 60000), line('A', 40000)])), []);
  assert.deepEqual(brief(run([{ ref: 'A', amount: 60000 }, { ref: 'A', amount: 40000 }], [line('A', 60000)])), [['sale_amount', 'A', 40000]]);
  assert.deepEqual(brief(run(orders, [line('A', 100000), line('A', 100000)])), [['sale_amount', 'A', -100000]]);
});

test('a sale that is missing, one that is unknown, one with another amount', () => {
  const result = run([{ ref: 'A', amount: 60000 }, { ref: 'C', amount: 5000 }], [line('B', 7000), line('C', 4000)]);
  assert.deepEqual(brief(result), [['missing_sale', 'A', 60000], ['sale_amount', 'C', 1000], ['unknown_sale', 'B', -7000]]);
  assert.equal(result.issues[0]!.message.en, 'Order A: the sale of 600.00 SAR is not in the report.');
  assert.equal(result.issues[0]!.message.ar, 'الطلب A: عملية بيع بمبلغ 600.00 SAR غير موجودة في التقرير.');
});

test('the same order number for two payments: the payment ID decides', () => {
  const orders = [{ ref: 'A', id: 'p1', amount: 10000 }, { ref: 'A', id: 'p2', amount: 20000 }];
  const lines = [line('A', 21000, { id: 'p2' }), line('A', 9000, { id: 'p1' })];
  assert.deepEqual(run(orders, lines).issues.map((issue) => [issue.type, issue.id, issue.short]), [['sale_amount', 'p1', 1000], ['sale_amount', 'p2', -1000]]);
  // a refund that has only the order number still finds its line
  assert.deepEqual(brief(run([{ ref: 'A', id: 'p1', amount: 10000 }, { ref: 'A', amount: -500 }], [line('A', 10000, { id: 'p1' }), line('A', -500, { id: 'p1' })])), []);
  // the issue has the ID, whether you gave it or the report did
  assert.equal(run([{ ref: 'A', id: 'p1', amount: 10000 }], [line('A', 9000)]).issues[0]!.id, 'p1');
  assert.equal(run([{ ref: 'A', amount: 10000 }], [line('A', 9000, { id: 'p1' })]).issues[0]!.id, 'p1');
  // the report has no IDs
  assert.deepEqual(brief(run(orders, [line('A', 20000), line('A', 10000)])), []);
  // your orders have no numbers, only IDs
  assert.deepEqual(brief(run([{ id: 'p1', amount: 10000 }], [line('A', 10000, { id: 'p1' })])), []);
  // another ID is another payment, even with the same number
  assert.deepEqual(brief(run([{ ref: 'A', id: 'p1', amount: 10000 }], [line('A', 10000, { id: 'p9' })])), [['missing_sale', 'A', 10000], ['unknown_sale', 'A', -10000]]);
});

test('a fee above the contract is counted once, with the VAT on it', () => {
  // 7650 instead of 6140, VAT 1148 instead of 921
  const result = run([{ ref: 'A', amount: 100000 }], [line('A', 100000, { fee: 7650 })], { received: 100000 - 7650 - 1148 });
  assert.deepEqual(brief(result), [['fee', 'A', 1737]]);
  assert.equal(result.issues[0]!.message.en, 'Order A: the fee is 76.50 SAR, your rates give 61.40 SAR. With VAT the difference is 17.37 SAR.');
  // too low is shown too
  assert.deepEqual(brief(run([{ ref: 'A', amount: 100000 }], [line('A', 100000, { fee: 5140 })])), [['fee', 'A', -1150]]);
});

test('VAT that does not fit the fee', () => {
  assert.deepEqual(brief(run([{ ref: 'A', amount: 100000 }], [line('A', 100000, { vat: 1200 })])), [['vat', 'A', 279]]);
  const both = run([{ ref: 'A', amount: 100000 }], [line('A', 100000, { fee: 7650, vat: 2000 })]);
  assert.deepEqual(brief(both), [['fee', 'A', 1737], ['vat', 'A', 852]]);
  assert.equal(both.short, 7650 + 2000 - 6140 - 921);
});

test('one halala of rounding is accepted, two are not, and the tolerance can be changed', () => {
  const orders = [{ ref: 'A', amount: 100000 }];
  for (const [fee, vat] of [[6141, 921], [6139, 921], [6140, 922], [6140, 920]] as const) assert.deepEqual(brief(run(orders, [line('A', 100000, { fee, vat })])), []);
  assert.equal(run(orders, [line('A', 100000, { fee: 6142 })]).ok, false);
  assert.equal(run(orders, [line('A', 100000, { vat: 923 })]).ok, false);
  assert.equal(reconcile({ orders, report: { currency: 'SAR', lines: [line('A', 100000, { fee: 6141 })] }, rates: RATES, tolerance: 0 }).ok, false);
});

test('fees on refunds are checked only when the contract says what comes back', () => {
  const orders = [{ ref: 'A', amount: -20000 }];
  const silent: Rates = { percent: 3.5, fixed: 100, vatPercent: 5 };
  const back = line('A', -20000, { fee: -500, vat: -25 });
  assert.deepEqual(brief(run(orders, [back], { rates: { ...silent, refundPercent: 2.5 } })), []);
  const unchecked = run(orders, [back], { rates: silent });
  assert.deepEqual([unchecked.ok, unchecked.feesNotChecked], [true, 1]);
  // the contract says 2.5%, nothing came back
  assert.deepEqual(brief(run(orders, [line('A', -20000)], { rates: { ...silent, refundPercent: 2.5 } })), [['fee', 'A', 525]]);
});

test('rates can depend on the line, and lines without rates are counted', () => {
  const lines = [line('A', 10000, { method: 'mada', fee: 100, vat: 15 }), line('B', 10000, { method: 'visa', fee: 350, vat: 53 }), line('C', 10000, { method: 'amex', fee: 999, vat: 1 })];
  const result = reconcile({
    orders: ['A', 'B', 'C'].map((ref) => ({ ref, amount: 10000 })),
    report: { currency: 'SAR', lines },
    rates: ({ method }) => (method === 'mada' ? { percent: 1, vatPercent: 15 } : method === 'visa' ? { percent: 2.5, fixed: 100, vatPercent: 15 } : undefined)
  });
  assert.deepEqual([result.ok, result.feesNotChecked], [true, 1]);
  assert.equal(reconcile({ orders: [{ ref: 'A', amount: 10000 }], report: { currency: 'SAR', lines: [lines[0]!] } }).feesNotChecked, 1);
});

test('a line that does not add up, a total that does not, and a bank transfer that is short', () => {
  const wrong = line('A', 100000, { net: 91939 });
  const result = run([{ ref: 'A', amount: 100000 }], [wrong], { total: 91900, received: 86900 });
  assert.deepEqual(brief(result), [['line_sum', 'A', 1000], ['report_total', undefined, 39], ['bank_amount', undefined, 5000]]);
  assert.equal(result.short, 92939 - 86900);
  assert.equal(result.issues[0]!.message.en, 'Order A: the line "sale" should give 929.39 SAR, the report says 919.39 SAR.');
  assert.match(run([], [{ kind: 'other', type: 'Payout fee', amount: 0, fee: 600, vat: 90, net: -600 }]).issues[0]!.message.en, /^The line "Payout fee" should give -6\.90 SAR/);
  assert.match(result.issues[1]!.message.en, /^The lines of the report/);
  assert.deepEqual(brief(run([{ ref: 'A', amount: 100000 }], [line('A', 100000)], { received: 93000 })), [['bank_amount', undefined, -61]]);
  // what is held back is not missing
  assert.deepEqual(brief(run([{ ref: 'A', amount: 100000 }], [line('A', 100000, { held: 10000, net: 82939 })])), []);
});

test('chargebacks are always shown, other lines are listed and counted', () => {
  const lines = [
    line('A', 100000),
    line('A', -100000, { kind: 'chargeback' }),
    line('B', 4000, { kind: 'chargeback', fee: 0 }),
    { kind: 'other', type: 'Payout fee', amount: 0, fee: 600, vat: 90, net: -690 } as const
  ];
  const result = run([{ ref: 'A', amount: 100000 }], lines, { received: 92939 - 100000 + 4000 - 690 });
  assert.deepEqual(brief(result), [['chargeback', 'A', 100000], ['chargeback', 'B', -4000]]);
  assert.deepEqual(result.others, [lines[3]]);
  assert.deepEqual(result.totals, { sales: 100000, refunds: 0, chargebacks: -96000, fees: 6140, vat: 921, held: 0, others: -690, net: -3751 });
});

test('a line of 0 is not an issue: a payment that was cancelled moves no money', () => {
  const zero = { ref: 'Z', amount: 0, fee: 0, vat: 0, net: 0 };
  for (const kind of ['sale', 'refund', 'chargeback', 'other', undefined] as const) assert.deepEqual(brief(run([], [{ ...zero, ...(kind && { kind }) }], { rates: { percent: 1, vatPercent: 15 } })), []);
});

test('input that makes no sense is refused', () => {
  const good = line('A', 100000);
  for (const [orders, lines, message] of [
    [[{ ref: 'A', amount: 0 }], [], /amount is 0/],
    [[{ ref: 'A', amount: 12.5 }], [], /orders\[0\]\.amount must be a whole number/],
    [[{ ref: 'A' } as Order], [], /orders\[0\]\.amount/],
    [[{ amount: 5 }], [], /needs a ref or an id/],
    [[{ ref: ' ', amount: 5 }], [], /needs a ref or an id/],
    [[{ ref: 7 as unknown as string, amount: 5 }], [], /orders\[0\]\.ref must be text/],
    [[], [{ ...good, fee: NaN }], /report\.lines\[0\]\.fee/],
    [[], [{ ...good, vat: undefined as unknown as number }], /report\.lines\[0\]\.vat/],
    [[], [{ ...good, held: 0.5 }], /report\.lines\[0\]\.held/],
    [[], [{ ...good, kind: 'refund' }], /must be negative/],
    [[], [{ ...good, kind: 'sale', amount: -1 }], /must be positive/],
    [[], [{ ...good, kind: 'gift' as 'sale' }], /kind is unknown/],
    [[], [good, good], /twice/]
  ] as [Order[], SettlementLine[], RegExp][]) {
    assert.throws(() => run(orders, lines), (error) => error instanceof KashfError && message.test(error.message), String(message));
  }
  assert.throws(() => run([], [], { received: 1.5 }), /received/);
  assert.throws(() => run([], [], { total: NaN }), /report\.total/);
  assert.throws(() => reconcile({ orders: [], report: { currency: 'XXX', lines: [] } }), /unknown currency/);
  assert.throws(() => reconcile({ orders: [], report: { currency: 'SAR', lines: [] }, tolerance: -1 }), /tolerance/);
  assert.equal(run([], []).ok, true);
});

test('the issues as CSV: a formula in an order number is not run', () => {
  const csv = issuesToCsv(run([{ ref: '=1+1', amount: 60000 }, { ref: 'a"b,c', amount: 100 }], []));
  assert.equal(csv, 'issue,order,payment_id,short,currency,message\r\nmissing_sale,\'=1+1,,600.00,SAR,Order =1+1: the sale of 600.00 SAR is not in the report.\r\nmissing_sale,"a""b,c",,1.00,SAR,"Order a""b,c: the sale of 1.00 SAR is not in the report."\r\n');
  assert.match(issuesToCsv(run([{ ref: 'A', id: 'p1', amount: 100 }], []), 'ar'), /^missing_sale,A,p1,1\.00,SAR,الطلب A/m);
});

test('3000 random reports with known mistakes: nothing is missed, invented or counted twice', () => {
  let seed = 20261228;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const seen = new Map<string, number>();
  for (let round = 0; round < 3000; round++) {
    const bps = random(800);
    const fixed = random(3) * 50;
    const vatPercent = [0, 5, 15][random(3)]!;
    const back = random(2) ? random(bps + 1) : 0;
    const rates: Rates = { percent: bps / 100, fixed, vatPercent, refundPercent: back / 100 };
    const vatOf = (fee: number) => Math.sign(fee) * Math.round((Math.abs(fee) * vatPercent) / 100);
    const make = (ref: string, id: string | undefined, amount: number, extraFee = 0, extraVat = 0, extraNet = 0): SettlementLine => {
      const right = amount > 0 ? Math.round((amount * bps) / 10000) + fixed : -Math.round((-amount * back) / 10000);
      const fee = right + extraFee;
      const vat = vatOf(fee) + extraVat;
      return { ref, ...(id && { id }), amount, fee, vat, net: amount - fee - vat + extraNet };
    };

    const orders: Order[] = [];
    const lines: SettlementLine[] = [];
    const planted: string[] = [];
    let short = 0;
    const plant = (type: string, amount: number) => {
      if (amount === 0) return;
      planted.push(type);
      short += amount;
      seen.set(type, (seen.get(type) ?? 0) + 1);
    };
    const count = 1 + random(6);
    for (let k = 0; k < count; k++) {
      const id = random(2) ? `p${k}` : undefined;
      const ref = `O${k}`;
      const orderHasId = random(2) === 1;
      const order = (amount: number) => orders.push({ ref, ...(orderHasId && id && { id }), amount });
      const amount = 1000 + random(500000);
      const what = random(12);
      if (what === 0) {
        order(amount);
        plant('missing_sale', amount);
        continue;
      }
      if (what === 1) {
        lines.push(make(ref, id, amount));
        plant('unknown_sale', -amount);
        continue;
      }
      order(amount);
      if (what === 2) {
        const extraFee = 2 + random(900);
        const bad = make(ref, id, amount, extraFee);
        lines.push(bad);
        plant('fee', extraFee + vatOf(bad.fee) - vatOf(bad.fee - extraFee));
      } else if (what === 3) {
        const extraVat = (2 + random(300)) * (random(2) ? 1 : -1);
        lines.push(make(ref, id, amount, 0, extraVat));
        plant('vat', extraVat);
      } else if (what === 4) {
        const extraNet = -1 - random(700);
        lines.push(make(ref, id, amount, 0, 0, extraNet));
        plant('line_sum', -extraNet);
      } else if (what === 5) {
        const paid = amount - 1 - random(900);
        lines.push(make(ref, id, paid));
        plant('sale_amount', amount - paid);
      } else if (what === 6) {
        const part = 1 + random(amount - 1);
        lines.push(make(ref, id, part), make(ref, id, amount - part));
      } else lines.push(make(ref, id, amount));

      if (random(3) === 0) {
        const refund = 1 + random(amount);
        const how = random(4);
        if (how !== 0) order(-refund);
        if (how !== 1) lines.push(make(ref, id, -refund));
        if (how === 2) lines.push(make(ref, id, -refund));
        plant(['unknown_refund', 'missing_refund', 'refund_amount', ''][how]!, [refund, -refund, refund, 0][how]!);
      }
    }
    if (random(3) === 0) lines.push({ kind: 'other', type: 'Payout fee', amount: 0, fee: 600, vat: vatOf(600), net: -600 - vatOf(600) });
    for (let i = lines.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [lines[i], lines[j]] = [lines[j]!, lines[i]!];
    }
    const net = lines.reduce((total, l) => total + l.net, 0);
    const received = net - (random(4) === 0 ? random(5000) - 2500 : 0);
    plant('bank_amount', net - received);

    const result = reconcile({ orders, report: { currency: 'SAR', lines }, rates, received });
    assert.deepEqual(result.issues.map((issue) => issue.type).sort(), planted.sort(), `round ${round}`);
    assert.equal(result.short, short, `round ${round}`);
    const { sales, refunds, chargebacks, fees, vat, held, others } = result.totals;
    assert.equal(sales + refunds + chargebacks - fees - vat - held + others, net + result.issues.filter((i) => i.type === 'line_sum').reduce((t, i) => t + i.short, 0));
  }
  assert.ok(seen.size === 10 && [...seen.values()].every((times) => times > 100), JSON.stringify([...seen]));
});
