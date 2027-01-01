import { isDay } from './dates.js';
import { KashfError } from './errors.js';
import { currencyDecimals, formatAmount } from './money.js';
import { checkRates, expectedFee, percentOf } from './rates.js';
import type { Issue, IssueType, LineKind, Order, Period, ReconcileInput, ReconcileResult, SettlementLine } from './types.js';

/**
 * Compares a provider's report with your orders, your contract and your bank account.
 *
 * Every difference is counted once, so the issues add up: `short` of the result is what you should have
 * received minus what you did receive. A fee that is too high, for example, is one issue that includes the
 * VAT on the difference, and the bank transfer is compared with the report, not with your orders again.
 */
export function reconcile(input: ReconcileInput): ReconcileResult {
  const { report, orders, received, period } = input;
  const { currency, lines } = report;
  currencyDecimals(currency);
  const tolerance = input.tolerance ?? 1;
  if (!Number.isSafeInteger(tolerance) || tolerance < 0) {
    throw new KashfError(`tolerance must be a whole number of minor units, got ${tolerance}`);
  }
  checkMoney(received, 'received');
  checkMoney(report.total, 'report.total');
  orders.forEach(checkOrder);
  const isDue = inPeriod(period, orders);
  let outsidePeriod = 0;
  const kinds = new Map(lines.map((line, i) => [line, checkLine(line, i)]));
  if (kinds.size !== lines.length) throw new KashfError('the same line object is in report.lines twice');

  const money = (minor: number) => `${formatAmount(minor, currency)} ${currency}`;
  const issues: Issue[] = [];
  const add = (type: IssueType, short: number, about: { ref?: string; id?: string }, of: SettlementLine[], en: string, ar: string) => {
    if (short === 0) return;
    const name = about.ref ?? about.id;
    const ids = { ...(about.ref !== undefined && { ref: about.ref }), ...(about.id !== undefined && { id: about.id }) };
    issues.push({
      type,
      short,
      ...ids,
      lines: of,
      message: { en: name === undefined ? capital(en) : `Order ${name}: ${en}`, ar: name === undefined ? ar : `الطلب ${name}: ${ar}` }
    });
  };

  // The sum of these orders that the report should have. Those outside the period may come with another payout, so they
  // only count when the report has them: when its sum is not that of the others alone.
  const expect = (expected: Order[], found: number, missing: boolean): number => {
    const due = expected.filter(isDue);
    const without = sum(due.map((order) => order.amount));
    if (!missing && (due.length === 0 || found !== without)) return sum(expected.map((order) => order.amount));
    outsidePeriod += expected.length - due.length;
    return without;
  };

  // 1. Orders against sales and refunds. Sums are compared, not single lines: one order can be captured in
  //    several parts, and the lines of a report come in any order.
  for (const group of groupByOrder(orders, lines.filter((line) => kinds.get(line) === 'sale' || kinds.get(line) === 'refund'))) {
    const about = {
      ref: firstOf(group.orders, 'ref') ?? firstOf(group.lines, 'ref'),
      id: firstOf(group.orders, 'id') ?? firstOf(group.lines, 'id')
    };
    const sales = group.lines.filter((line) => kinds.get(line) === 'sale');
    const sold = group.orders.filter((order) => order.amount > 0);
    const paid = sum(sales.map((line) => line.amount));
    const expected = expect(sold, paid, sales.length === 0);
    if (sales.length === 0 && sold.length > 0) {
      add('missing_sale', expected, about, [], `the sale of ${money(expected)} is not in the report.`, `عملية بيع بمبلغ ${money(expected)} غير موجودة في التقرير.`);
    } else if (expected === 0) {
      add('unknown_sale', -paid, about, sales, `the report has a sale of ${money(paid)} that is not in your orders.`, `في التقرير عملية بيع بمبلغ ${money(paid)} غير موجودة في طلباتك.`);
    } else {
      add('sale_amount', expected - paid, about, sales, `the report has ${money(paid)} in sales, your orders say ${money(expected)}.`, `المبيعات في التقرير ${money(paid)}، وفي طلباتك ${money(expected)}.`);
    }

    const refunds = group.lines.filter((line) => kinds.get(line) === 'refund');
    const returned = group.orders.filter((order) => order.amount < 0);
    const deducted = -sum(refunds.map((line) => line.amount)) || 0;
    const refunded = -expect(returned, -deducted, refunds.length === 0) || 0;
    if (refunds.length === 0 && returned.length > 0) {
      add('missing_refund', -refunded, about, [], `your refund of ${money(refunded)} is not in the report.`, `المبلغ الذي أعدته للعميل ${money(refunded)} غير موجود في التقرير.`);
    } else if (refunded === 0) {
      add('unknown_refund', deducted, about, refunds, `the report deducts a refund of ${money(deducted)} that is not in your orders.`, `خصم التقرير مبلغاً معاداً قدره ${money(deducted)} غير موجود في طلباتك.`);
    } else {
      add('refund_amount', deducted - refunded, about, refunds, `the report deducts ${money(deducted)} in refunds, your orders say ${money(refunded)}.`, `المبالغ المعادة في التقرير ${money(deducted)}، وفي طلباتك ${money(refunded)}.`);
    }
  }

  // 2. Each line on its own: chargeback, fee, VAT, sum.
  let feesNotChecked = 0;
  for (const line of lines) {
    const kind = kinds.get(line)!;
    const about = { ref: line.ref, id: line.id };
    if (kind === 'chargeback') {
      if (line.amount < 0) add('chargeback', -line.amount, about, [line], `a chargeback of ${money(-line.amount)} was deducted.`, `خُصم مبلغ ${money(-line.amount)} بسبب اعتراض العميل لدى البنك.`);
      else add('chargeback', -line.amount, about, [line], `a chargeback of ${money(line.amount)} was paid back to you.`, `أُعيد إليك مبلغ ${money(line.amount)} بعد اعتراض العميل لدى البنك.`);
    }
    if (kind === 'sale' || kind === 'refund') {
      const rates = typeof input.rates === 'function' ? input.rates(line) : input.rates;
      if (rates) checkRates(rates);
      if (!rates || (kind === 'refund' && rates.refundPercent === undefined)) feesNotChecked++;
      if (rates) {
        const due = expectedFee(line.amount, rates);
        const vatOnFee = percentOf(line.fee, rates.vatPercent);
        if ((kind === 'sale' || rates.refundPercent !== undefined) && Math.abs(line.fee - due.fee) > tolerance) {
          const short = line.fee - due.fee + (vatOnFee - due.vat);
          add('fee', short, about, [line], `the fee is ${money(line.fee)}, your rates give ${money(due.fee)}. With VAT the difference is ${money(short)}.`, `العمولة ${money(line.fee)}، وحسب عقدك ${money(due.fee)}. الفرق مع الضريبة ${money(short)}.`);
        }
        if (Math.abs(line.vat - vatOnFee) > tolerance) {
          add('vat', line.vat - vatOnFee, about, [line], `the VAT is ${money(line.vat)}, but ${rates.vatPercent}% of the fee of ${money(line.fee)} is ${money(vatOnFee)}.`, `الضريبة ${money(line.vat)}، لكن ${rates.vatPercent}% من العمولة ${money(line.fee)} تساوي ${money(vatOnFee)}.`);
        }
      }
    }
    const net = line.amount - line.fee - line.vat - (line.held ?? 0);
    const label = line.type ?? kind;
    add('line_sum', net - line.net, about, [line], `the line "${label}" should give ${money(net)}, the report says ${money(line.net)}.`, `صافي السطر "${label}" يجب أن يكون ${money(net)}، والتقرير يقول ${money(line.net)}.`);
  }

  // 3. The lines against the report's own total, and that total against the bank.
  const net = sum(lines.map((line) => line.net));
  const stated = report.total ?? net;
  add('report_total', net - stated, {}, [], `the lines of the report add up to ${money(net)}, but the report says ${money(stated)}. Check that no line or page is missing.`, `مجموع أسطر التقرير ${money(net)}، والتقرير يقول ${money(stated)}. تأكد أنه لا ينقص أي سطر أو صفحة.`);
  if (received !== undefined) {
    add('bank_amount', stated - received, {}, [], `the report says ${money(stated)}, your bank received ${money(received)}.`, `التقرير يقول ${money(stated)}، ووصل إلى البنك ${money(received)}.`);
  }

  const of = (kind: LineKind) => lines.filter((line) => kinds.get(line) === kind);
  const checked = lines.filter((line) => kinds.get(line) !== 'other');
  return {
    ok: issues.length === 0,
    currency,
    issues,
    short: sum(issues.map((issue) => issue.short)),
    totals: {
      sales: sum(of('sale').map((line) => line.amount)),
      refunds: sum(of('refund').map((line) => line.amount)),
      chargebacks: sum(of('chargeback').map((line) => line.amount)),
      fees: sum(checked.map((line) => line.fee)),
      vat: sum(checked.map((line) => line.vat)),
      held: sum(checked.map((line) => line.held ?? 0)),
      others: sum(of('other').map((line) => line.net)),
      net
    },
    others: of('other'),
    feesNotChecked,
    outsidePeriod
  };
}

/** Whether an order belongs to the period. Without a period, every order does. */
function inPeriod(period: Period | undefined, orders: Order[]): (order: Order) => boolean {
  if (!period || (period.from === undefined && period.to === undefined)) return () => true;
  const { from = '', to = '9999-12-31' } = period;
  for (const [name, value] of [['from', period.from], ['to', period.to]] as const) {
    if (value !== undefined && !isDay(value)) throw new KashfError(`period.${name} must be a day such as 2026-11-03, got ${JSON.stringify(value)}`);
  }
  if (from > to) throw new KashfError(`the period ends on ${to}, before it starts on ${from}`);
  orders.forEach((order, i) => {
    if (typeof order.date !== 'string' || !isDay(order.date.slice(0, 10))) throw new KashfError(`orders[${i}].date must start with a day such as 2026-11-03, because there is a period`);
  });
  return ({ date }) => date!.slice(0, 10) >= from && date!.slice(0, 10) <= to;
}

interface Group {
  orders: Order[];
  lines: SettlementLine[];
}

/**
 * An order and a line belong together when their IDs are equal. Only if one of them has no ID, the order
 * number decides. Everything that is linked this way, directly or through another entry, is one group.
 */
function groupByOrder(orders: Order[], lines: SettlementLine[]): Group[] {
  const nodes = [...orders, ...lines];
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  // Links every entry of `a` with every entry of `b`, if both have one.
  const link = (a: number[], b: number[]) => {
    if (a.length === 0 || b.length === 0) return;
    for (const i of [...a, ...b]) parent[find(i)] = find(a[0]!);
  };
  const isOrder = (i: number) => i < orders.length;
  const hasId = (i: number) => key(nodes[i]!.id) !== undefined;

  for (const field of ['id', 'ref'] as const) {
    const same = new Map<string, number[]>();
    nodes.forEach((node, i) => {
      const value = key(node[field]);
      if (value === undefined) return;
      const entries = same.get(value);
      if (entries) entries.push(i);
      else same.set(value, [i]);
    });
    for (const entries of same.values()) {
      const ours = entries.filter(isOrder);
      const theirs = entries.filter((i) => !isOrder(i));
      if (field === 'id') link(ours, theirs);
      else {
        link(ours, theirs.filter((i) => !hasId(i)));
        link(ours.filter((i) => !hasId(i)), theirs);
      }
    }
  }

  const groups = new Map<number, Group>();
  nodes.forEach((node, i) => {
    const root = find(i);
    let group = groups.get(root);
    if (!group) groups.set(root, (group = { orders: [], lines: [] }));
    if (isOrder(i)) group.orders.push(node);
    else group.lines.push(node as SettlementLine);
  });
  return [...groups.values()];
}

function key(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function firstOf(entries: { ref?: string; id?: string }[], field: 'ref' | 'id'): string | undefined {
  for (const entry of entries) if (key(entry[field])) return key(entry[field]);
  return undefined;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function checkMoney(value: number | undefined, name: string): void {
  if (value !== undefined && !Number.isSafeInteger(value)) {
    throw new KashfError(`${name} must be a whole number of minor units (12.50 SAR is 1250), got ${value}`);
  }
}

function checkText(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== 'string') throw new KashfError(`${name} must be text, got ${typeof value}`);
}

function checkOrder(order: Order, i: number): void {
  const name = `orders[${i}]`;
  checkText(order.ref, `${name}.ref`);
  checkText(order.id, `${name}.id`);
  if (!key(order.ref) && !key(order.id)) throw new KashfError(`${name} needs a ref or an id`);
  checkMoney(order.amount ?? NaN, `${name}.amount`);
  if (order.amount === 0) throw new KashfError(`${name}.amount is 0: a sale is positive, a refund negative`);
}

function checkLine(line: SettlementLine, i: number): LineKind {
  const name = `report.lines[${i}]`;
  checkText(line.ref, `${name}.ref`);
  checkText(line.id, `${name}.id`);
  for (const field of ['amount', 'fee', 'vat', 'net'] as const) checkMoney(line[field] ?? NaN, `${name}.${field}`);
  checkMoney(line.held, `${name}.held`);
  const kind = line.kind ?? (line.amount < 0 ? 'refund' : 'sale');
  if (!['sale', 'refund', 'chargeback', 'other'].includes(kind)) throw new KashfError(`${name}.kind is unknown: ${kind}`);
  if (kind === 'sale' && line.amount < 0) throw new KashfError(`${name} is a sale, so its amount must be positive`);
  if (kind === 'refund' && line.amount > 0) throw new KashfError(`${name} is a refund, so its amount must be negative`);
  return kind;
}
