import { parseCsv } from './csv.js';
import { KashfError } from './errors.js';
import { parseAmount } from './money.js';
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
}

const DEFAULTS = { ref: 'order', amount: 'amount', refund: 'refund', id: 'payment_id' } as const;
type Column = keyof typeof DEFAULTS;

/** Reads orders from the text of a CSV file. The fields may be separated by commas, semicolons or tabs. */
export function readOrdersCsv(text: string, currency: string, columns: OrderColumns = {}): Order[] {
  const layouts = [',', ';', '\t'].map((delimiter) => () => parseCsv(text, delimiter));
  for (const layout of layouts) {
    let rows: string[][];
    try {
      rows = layout();
    } catch {
      continue; // A quote in the middle of a field, seen with the wrong separator.
    }
    if (findHeader(rows, columns)) return readOrderRows(rows, currency, columns);
  }
  return readOrderRows(layouts[0]!(), currency, columns);
}

/**
 * Reads orders from the rows of a spreadsheet, as arrays of cells. The columns are found by name.
 *
 * An order without an amount is refused, but some shops write an order with several products in several rows and
 * the amount only in the first: the other rows are skipped. An order of 0.00 is skipped too, because nothing was paid.
 */
export function readOrderRows(rows: readonly (readonly unknown[])[], currency: string, columns: OrderColumns = {}): Order[] {
  const header = findHeader(rows, columns);
  if (!header) {
    const first = rows.find((row) => row.some((cell) => text(cell) !== '')) ?? [];
    const names = Array.from(first, text).filter((name) => name !== '');
    const wanted = (['ref', 'amount', 'refund', 'id'] as const).filter((column) => required(column, columns)).map((column) => JSON.stringify(columns[column] ?? DEFAULTS[column]));
    throw new KashfError(`no row of the orders has the columns ${wanted.join(' and ')}. The first row has: ${names.map((name) => JSON.stringify(name)).join(', ') || 'nothing'}`);
  }
  const { index, at } = header;

  const orders: Order[] = [];
  const known = new Set<string>();
  rows.slice(index + 1).forEach((row, i) => {
    const cell = (column: Column) => (at[column] < 0 ? undefined : row[at[column]]);
    const name = `row ${index + i + 2} of the orders`;
    const money = (column: 'amount' | 'refund'): number => {
      const value = cell(column);
      if (text(value) === '') return 0;
      try {
        return parseAmount(typeof value === 'number' ? value : text(value), currency);
      } catch {
        throw new KashfError(`${name}: ${JSON.stringify(value)} is not an amount in ${currency}`);
      }
    };
    const ref = text(cell('ref'));
    const id = text(cell('id'));
    const amount = money('amount');
    const refund = Math.abs(money('refund'));
    const about = { ...(ref && { ref }), ...(id && { id }) };
    if (!ref && !id) {
      if (amount || refund) throw new KashfError(`${name}: there is an amount, but no order number`);
      return;
    }
    if (text(cell('amount')) === '' && !refund && !known.has(ref || id)) throw new KashfError(`${name}: order ${ref || id} has no amount`);
    known.add(ref || id);
    if (amount) orders.push({ ...about, amount });
    if (refund) orders.push({ ...about, amount: -refund });
  });
  return orders;
}

/** A column that you named has to be there, and the two that every file needs. */
function required(column: Column, columns: OrderColumns): boolean {
  return columns[column] !== undefined || column === 'ref' || column === 'amount';
}

function findHeader(rows: readonly (readonly unknown[])[], columns: OrderColumns): { index: number; at: Record<Column, number> } | undefined {
  for (const [index, row] of rows.entries()) {
    const names = Array.from(row, clean);
    const at = {} as Record<Column, number>;
    let complete = true;
    for (const column of Object.keys(DEFAULTS) as Column[]) {
      at[column] = names.indexOf(clean(columns[column] ?? DEFAULTS[column]));
      if (at[column] < 0 && required(column, columns)) complete = false;
    }
    if (complete) return { index, at };
  }
  return undefined;
}

function text(cell: unknown): string {
  return cell === undefined || cell === null ? '' : String(cell).trim();
}

function clean(cell: unknown): string {
  return text(cell).replace(/\s+/g, ' ').toLowerCase();
}
