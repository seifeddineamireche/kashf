import { readDays, type DateOrder } from './dates.js';
import { KashfError } from './errors.js';
import type { AmountOptions } from './money.js';
import { checkTwice, findPlaces, isSubtotal, isTotal, quoted, readDelimited, readMoney, text, type Places, type Rows } from './table.js';
import type { Order } from './types.js';

/** The names of the columns in your file. Upper and lower case are the same. */
export interface OrderColumns {
  /** Your order number. Default "order". */
  ref?: string;
  /** What the customer paid. A negative amount is a refund. Default "amount". */
  amount?: string;
  /** What you gave back, with or without a minus. Default "refund", which may be missing. */
  refund?: string;
  /** The provider's ID of the payment. Default "payment_id", which may be missing. */
  id?: string;
  /** The day of the order. Without a name here, the dates are not read. */
  date?: string;
}

export interface OrderOptions extends AmountOptions {
  /** For dates such as 03/11/2026: "dmy" starts with the day, "mdy" with the month. Only needed if no date shows it. */
  dateOrder?: DateOrder;
}

/** No column for the dates unless it is named: an empty name is a column to leave out. */
const DEFAULTS = { ref: 'order', amount: 'amount', refund: 'refund', id: 'payment_id', date: '' } as const;
type Column = keyof typeof DEFAULTS;

/** Reads orders from the text of a CSV file. The fields may be separated by commas, semicolons or tabs. */
export function readOrdersCsv(source: string, currency: string, columns: OrderColumns = {}, options: OrderOptions = {}): Order[] {
  return readOrderRows(readDelimited(source, (rows) => findHeader(rows, columns) !== undefined), currency, columns, options);
}

/**
 * Reads orders from the rows of a spreadsheet, as arrays of cells. The columns are found by name.
 *
 * An order without an amount is refused, but some shops write an order with several products in several rows and
 * the amount only in the first: the other rows are skipped. An order of 0.00 is skipped too, because nothing was paid,
 * and so is a row that starts with "Total".
 */
export function readOrderRows(rows: Rows, currency: string, columns: OrderColumns = {}, options: OrderOptions = {}): Order[] {
  const header = findHeader(rows, columns);
  if (!header) {
    const first = rows.find((row) => row.some((cell) => text(cell) !== '')) ?? [];
    const names = Array.from(first, text).filter((name) => name !== '');
    const wanted = (['ref', 'amount', 'refund', 'id', 'date'] as const).filter((column) => required(column, columns)).map((column) => JSON.stringify(columns[column] ?? DEFAULTS[column]));
    throw new KashfError(`no row of the orders has the columns ${wanted.join(' and ')}. The first row has: ${quoted(names) || 'nothing'}`);
  }
  const { index, at } = header;
  checkTwice(rows[index]!, namesOf(columns), 'file of the orders');

  const orders: Order[] = [];
  const dates: { value: unknown; name: string }[] = [];
  const known = new Set<string>();
  rows.slice(index + 1).forEach((row, i) => {
    const cell = (column: Column) => (at[column] < 0 ? undefined : row[at[column]]);
    const name = `row ${index + i + 2} of the orders`;
    const money = (column: 'amount' | 'refund'): number => {
      const value = cell(column);
      if (text(value) === '') return 0;
      try {
        return readMoney(value, currency, options);
      } catch {
        throw new KashfError(`${name}: ${JSON.stringify(value)} is not an amount in ${currency}`);
      }
    };
    const ref = text(cell('ref'));
    const id = text(cell('id'));
    // Many lists end with the sums. "Total" can stand in the column for the order number, or in any other one.
    if ((ref || id ? [ref || id] : Array.from(row, text)).some((label) => isTotal(label) || isSubtotal(label))) return;
    const amount = money('amount');
    const refund = Math.abs(money('refund'));
    const about = { ...(ref && { ref }), ...(id && { id }) };
    if (!ref && !id) {
      if (amount || refund) throw new KashfError(`${name}: there is an amount, but no order number`);
      return;
    }
    if (text(cell('amount')) === '' && !refund && !known.has(ref || id)) throw new KashfError(`${name}: order ${ref || id} has no amount`);
    known.add(ref || id);
    for (const part of [amount, -refund]) {
      if (!part) continue;
      orders.push({ ...about, amount: part });
      dates.push({ value: cell('date'), name: `${name}: order ${ref || id}` });
    }
  });
  if (at.date < 0) return orders;
  const days = readDays(dates, options.dateOrder);
  return orders.map((order, i) => ({ ...order, date: days[i]! }));
}

/** A column that you named has to be there, and the two that every file needs. */
function required(column: Column, columns: OrderColumns): boolean {
  return columns[column] !== undefined || column === 'ref' || column === 'amount';
}

function namesOf(columns: OrderColumns): Record<Column, string> {
  return Object.fromEntries((Object.keys(DEFAULTS) as Column[]).map((column) => [column, columns[column] ?? DEFAULTS[column]])) as Record<Column, string>;
}

function findHeader(rows: Rows, columns: OrderColumns): { index: number; at: Places<Column> } | undefined {
  const names = namesOf(columns);
  for (const [index, row] of rows.entries()) {
    const at = findPlaces(row, names);
    if ((Object.keys(DEFAULTS) as Column[]).every((column) => at[column] >= 0 || !required(column, columns))) return { index, at };
  }
  return undefined;
}
