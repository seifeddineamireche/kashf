import { KashfError } from './errors.js';
import { currencyDecimals } from './money.js';
import { checkTwice, clean, findPlaces, quoted, readDelimited, readMoney, text, type Places, type Rows } from './table.js';
import type { LineKind, SettlementLine, SettlementReport } from './types.js';

/** The names of the columns in the report. Upper and lower case are the same. An empty name leaves a column out. */
export interface ReportColumns {
  /** Your order number. Default "order". This one or `id` is needed. */
  ref?: string;
  /** The provider's ID of the payment. Default "payment_id". */
  id?: string;
  /** What the customer paid or got back. Default "amount". */
  amount?: string;
  /** The fee. Default "fee". This one or `net` is needed. */
  fee?: string;
  /** The VAT on the fee. Default "vat". */
  vat?: string;
  /** What the line adds to the payout. Default "net". */
  net?: string;
  /** What the provider keeps for now. Default "held". */
  held?: string;
  /** Whether the line is a sale or a refund. Default "type". Without it, a negative amount is a refund. */
  type?: string;
  /** Default "currency". With it, only the lines in your currency are read. */
  currency?: string;
}

export interface ReportOptions {
  columns?: ReportColumns;
  /** What the words in the type column mean, for example `{ Captured: 'sale', Returned: 'refund' }`. */
  kinds?: Readonly<Record<string, LineKind>>;
  /** For a fee that includes the VAT: the VAT in percent, such as 15. */
  feeIncludesVat?: number;
  /** For amounts in halalas or fils: 19900 is then 199.00 SAR. */
  minorUnits?: boolean;
}

const DEFAULTS = {
  ref: 'order',
  id: 'payment_id',
  amount: 'amount',
  fee: 'fee',
  vat: 'vat',
  net: 'net',
  held: 'held',
  type: 'type',
  currency: 'currency'
} as const;
type Column = keyof typeof DEFAULTS;
type MoneyColumn = 'amount' | 'fee' | 'vat' | 'net' | 'held';
const MONEY: readonly MoneyColumn[] = ['amount', 'fee', 'vat', 'net', 'held'];

// Only words with one meaning. The others have to be given in `kinds`.
const KINDS: Readonly<Record<string, LineKind>> = {
  sale: 'sale',
  purchase: 'sale',
  payment: 'sale',
  capture: 'sale',
  refund: 'refund',
  'partial refund': 'refund',
  'full refund': 'refund',
  chargeback: 'chargeback'
};

const TOTAL = /^(grand total|totals?|الإجمالي|الاجمالي|المجموع)( |:|$)/;
const SUBTOTAL = /^(sub-?total|sub total|المجموع الفرعي)/;

/** Reads the report of any provider from the text of a CSV file. The fields may be separated by commas, semicolons or tabs. */
export function readReportCsv(source: string, currency: string, options: ReportOptions = {}): SettlementReport {
  const names = namesOf(options);
  return readReportRows(readDelimited(source, (rows) => findHeader(rows, names, options) !== undefined), currency, options);
}

/**
 * Reads the report of any provider from the rows of a spreadsheet, as arrays of cells. The columns are found by name.
 *
 * A line without an order number or a payment ID, such as a transfer fee, is read as `other`. So is a line with a name
 * instead of the order number and no amount. A line that starts with "Total" gives the total of the report.
 */
export function readReportRows(rows: Rows, currency: string, options: ReportOptions = {}): SettlementReport {
  currencyDecimals(currency);
  const includedVat = options.feeIncludesVat;
  if (includedVat !== undefined && !(includedVat >= 0 && includedVat <= 100)) throw new KashfError(`feeIncludesVat must be the VAT in percent, got ${includedVat}`);
  const kinds = new Map<string, LineKind>([...Object.entries(KINDS), ...Object.entries(options.kinds ?? {})].map(([word, kind]) => [clean(word), kind]));
  const names = namesOf(options);
  const header = findHeader(rows, names, options);
  if (!header) throw missingColumns(rows, names, options);
  const { index, at } = header;
  checkTwice(rows[index]!, names, 'report');

  // First the cells as they are in the file, because the signs of the fees can only be understood together.
  const found: Raw[] = [];
  const unknown = new Set<string>();
  const others = new Set<string>();
  let total: { value: number; ofAll: boolean } | undefined;
  rows.slice(index + 1).forEach((row, i) => {
    const name = `row ${index + i + 2} of the report`;
    const cell = (column: Column): unknown => (at[column] < 0 ? undefined : row[at[column]]);
    if (MONEY.every((column) => text(cell(column)) === '')) return;
    const words = Array.from(row, text).filter((word) => /\p{L}/u.test(word.toUpperCase().replace(currency, '')));

    const lineCurrency = text(cell('currency')).toUpperCase();
    if (lineCurrency !== '' && lineCurrency !== currency) {
      others.add(lineCurrency);
      return;
    }
    const money = (column: MoneyColumn): number | undefined => {
      const value = cell(column);
      if (text(value) === '') return undefined;
      try {
        return options.minorUnits ? readWhole(value) : readMoney(value, currency);
      } catch {
        throw new KashfError(`${name}: ${JSON.stringify(value)} is not ${options.minorUnits ? 'a whole number' : `an amount in ${currency}`}`);
      }
    };
    let ref = text(cell('ref'));
    const id = text(cell('id'));
    // "Total" may stand in the first column, which can be the one for the order number. In a line with an order number,
    // it is part of something else, such as a name. Some reports have a last line with nothing but the sums.
    const labels = (ref || id ? [ref || id] : words).map(clean);
    if (labels.some((label) => SUBTOTAL.test(label))) return;
    if (labels.length === 0 || labels.some((label) => TOTAL.test(label))) {
      const value = money('net');
      if (value === undefined) return;
      if (total && total.value !== value) throw new KashfError(`${name}: there is already a line with another total`);
      total = { value, ofAll: lineCurrency === '' };
      return;
    }
    // The name of a charge can stand there too: it has no digits, and the line has no amount of a sale.
    if (ref && !id && !/\p{N}/u.test(ref) && text(cell('amount')) === '') ref = '';
    const type = text(cell('type'));
    const kind = type === '' ? undefined : kinds.get(clean(type));
    if (type !== '' && !kind && (ref || id)) unknown.add(type);
    found.push({
      name,
      ...(ref && { ref }),
      ...(id && { id }),
      type: type || (ref || id ? '' : words[0]!),
      ...(ref || id ? kind && { kind } : { kind: kind ?? 'other' }),
      cells: { amount: money('amount'), fee: money('fee'), vat: money('vat'), net: money('net'), held: money('held') }
    });
  });
  if (unknown.size > 0) {
    throw new KashfError(`the column ${JSON.stringify(names.type)} of the report has words that kashf does not know: ${quoted([...unknown])}. Say for each one whether it is a sale, a refund, a chargeback or other, or leave the column out`);
  }
  if (found.length === 0 && others.size > 0) throw new KashfError(`the report holds ${[...others].join(' and ')}, not ${currency}`);

  // A fee is written as 3.50 in one report and as -3.50 in the next. On a sale it is always taken from you.
  const onSales = found.filter(({ kind, cells }) => (kind ?? 'sale') === 'sale' && (cells.amount ?? 0) > 0).flatMap(({ cells }) => [cells.fee ?? 0, cells.vat ?? 0]);
  const negativeFees = onSales.some((fee) => fee < 0) && onSales.every((fee) => fee <= 0);
  const lines = found.map((raw) => toLine(raw, negativeFees ? -1 : 1, at, includedVat));

  // The sum of several currencies says nothing about one of them.
  const usable = total && !(total.ofAll && others.size > 0);
  return { currency, lines, ...(usable && { total: total!.value }) };
}

interface Raw {
  name: string;
  ref?: string;
  id?: string;
  type: string;
  kind?: LineKind;
  cells: Record<MoneyColumn, number | undefined>;
}

function toLine(raw: Raw, sign: 1 | -1, at: Places<Column>, includedVat: number | undefined): SettlementLine {
  const { name, ref, id, type, kind, cells } = raw;
  const held = cells.held ?? 0;
  let { amount, net } = cells;
  let fee = (cells.fee ?? 0) * sign || 0;
  let vat = (cells.vat ?? 0) * sign || 0;
  // The VAT is a part of the fee: with a column for it, that column says how much.
  const split = () => {
    if (includedVat === undefined) return;
    if (at.vat < 0) vat = fee - withoutVat(fee, includedVat);
    fee -= vat;
  };

  if (kind === 'other') {
    split();
    // A charge can stand in any of the columns.
    net ??= (amount ?? 0) - fee - vat - held;
    amount = net + fee + vat + held;
  } else {
    if (amount === undefined) throw new KashfError(`${name}: the amount is empty`);
    if (at.net >= 0 && net === undefined) throw new KashfError(`${name}: the net is empty`);
    if (kind === 'refund' && amount > 0) {
      // Here the word "refund" says that the money went back, and the amounts have no sign.
      if (net === undefined && (fee || vat)) throw new KashfError(`${name}: it does not say whether the fee of this refund came back to you or was taken from you. Give the column with the net amount too`);
      amount = -amount;
      if (net !== undefined) net = -Math.abs(net);
    } else if (kind === 'chargeback' && amount > 0 && net !== undefined && net < 0) amount = -amount;

    if (at.fee >= 0) {
      split();
      // A fee that came back can stand there without a minus. Then only the net shows it.
      if (amount < 0 && net !== undefined && amount - fee - vat - held !== net && amount + fee + vat - held === net) {
        fee = -fee || 0;
        vat = -vat || 0;
      }
    } else {
      // Without a column for the fee, it is what is missing between the amount and the net.
      fee = amount - net! - held;
      if (includedVat !== undefined && at.vat < 0) split();
      else fee -= vat = Math.sign(fee) * Math.abs(vat) || 0;
    }
    net ??= amount - fee - vat - held;
  }
  return {
    ...(ref && { ref }),
    ...(id && { id }),
    ...(kind && { kind }),
    ...(type && { type }),
    amount,
    fee,
    vat,
    ...(held && { held }),
    net
  };
}

/** The part of `gross` before VAT, rounded half away from zero. */
function withoutVat(gross: number, percent: number): number {
  const divisor = 1_000_000n + BigInt(Math.round(percent * 10_000));
  const rounded = Number((BigInt(Math.abs(gross)) * 2_000_000n + divisor) / (2n * divisor));
  return (gross < 0 ? -rounded : rounded) || 0;
}

function readWhole(cell: unknown): number {
  const value = Number(typeof cell === 'number' ? cell : /^[-\u2212]?(\d{1,3}(,\d{3})+|\d+)(\.0+)?$/.test(text(cell)) ? text(cell).replaceAll(',', '').replace('\u2212', '-') : NaN);
  if (!Number.isSafeInteger(value)) throw new KashfError('not a whole number');
  return value || 0;
}

function namesOf({ columns = {} }: ReportOptions): Record<Column, string> {
  const names: Record<Column, string> = { ...DEFAULTS };
  for (const column of Object.keys(DEFAULTS) as Column[]) names[column] = columns[column] ?? DEFAULTS[column];
  return names;
}

/** What is missing in a row of names, as text for the message. */
function missingIn(at: Places<Column>, names: Record<Column, string>, { columns = {} }: ReportOptions): string[] {
  const missing: string[] = [];
  const oneOf = (...wanted: Column[]) => {
    if (wanted.every((column) => at[column] < 0)) missing.push(wanted.map((column) => JSON.stringify(names[column])).join(' or '));
  };
  oneOf('ref', 'id');
  oneOf('amount');
  oneOf('fee', 'net');
  for (const column of Object.keys(DEFAULTS) as Column[]) {
    const name = JSON.stringify(names[column]);
    if (columns[column] && at[column] < 0 && !missing.some((other) => other.split(' or ').includes(name))) missing.push(name);
  }
  return missing;
}

function findHeader(rows: Rows, names: Record<Column, string>, options: ReportOptions): { index: number; at: Places<Column> } | undefined {
  for (const [index, row] of rows.entries()) {
    const at = findPlaces(row, names);
    if (missingIn(at, names, options).length === 0) return { index, at };
  }
  return undefined;
}

/** Names the columns of the row that comes closest, because most files start with a title or an address. */
function missingColumns(rows: Rows, names: Record<Column, string>, options: ReportOptions): KashfError {
  let best: { missing: string[]; cells: string[] } | undefined;
  for (const row of rows.slice(0, 50)) {
    const cells = Array.from(row, text).filter((cell) => cell !== '');
    const missing = missingIn(findPlaces(row, names), names, options);
    if (!best || missing.length < best.missing.length || (missing.length === best.missing.length && cells.length > best.cells.length)) best = { missing, cells };
  }
  const { missing, cells } = best ?? { missing: ['"amount"'], cells: [] };
  return new KashfError(`the report has no column ${missing.join(', and none ')}. Its columns are: ${quoted(cells) || 'none, the file is empty'}`);
}
