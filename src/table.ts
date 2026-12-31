import { parseCsv } from './csv.js';
import { KashfError } from './errors.js';
import { parseAmount } from './money.js';

export type Rows = readonly (readonly unknown[])[];

export function text(cell: unknown): string {
  return cell === undefined || cell === null ? '' : String(cell).trim();
}

/** For comparing names: without the difference between upper and lower case, or between one space and several. */
export function clean(cell: unknown): string {
  return text(cell).replace(/\s+/g, ' ').toLowerCase();
}

const TOTAL = /^(grand total|totals?|الإجمالي|الاجمالي|المجموع)( |:|$)/;
const SUBTOTAL = /^(sub-?total|sub total|المجموع الفرعي)/;

/** Whether a line starts like the one with the sums. Test for a subtotal first: in Arabic, it starts with the same word. */
export function isTotal(label: string): boolean {
  return TOTAL.test(clean(label));
}

export function isSubtotal(label: string): boolean {
  return SUBTOTAL.test(clean(label));
}

/**
 * The rows of a CSV text whose fields may be separated by commas, semicolons or tabs: the first that fits. When none
 * does, the one with the most columns, so that a message can name them.
 */
export function readDelimited(source: string, fits: (rows: string[][]) => boolean): string[][] {
  let widest: string[][] | undefined;
  const width = (rows: string[][]) => rows.reduce((most, row) => Math.max(most, row.length), 0);
  for (const delimiter of [',', ';', '\t']) {
    let rows: string[][];
    try {
      rows = parseCsv(source, delimiter);
    } catch {
      continue; // A quote in the middle of a field, seen with the wrong separator.
    }
    if (fits(rows)) return rows;
    if (!widest || width(rows) > width(widest)) widest = rows;
  }
  return widest ?? parseCsv(source);
}

/** An amount in a cell, with or without the code of the currency beside it. */
export function readMoney(cell: unknown, currency: string): number {
  if (typeof cell === 'number') return parseAmount(cell, currency);
  const value = text(cell);
  const upper = value.toUpperCase();
  if (upper.startsWith(currency)) return parseAmount(value.slice(currency.length), currency);
  if (upper.endsWith(currency)) return parseAmount(value.slice(0, -currency.length), currency);
  return parseAmount(value, currency);
}

export function quoted(names: readonly string[]): string {
  return names.map((name) => JSON.stringify(name)).join(', ');
}

/** The place of every column in the row that holds their names, or -1. An empty name is a column to leave out. */
export type Places<Column extends string> = Record<Column, number>;

export function findPlaces<Column extends string>(row: readonly unknown[], names: Record<Column, string>): Places<Column> {
  const cells = Array.from(row, clean);
  const places = {} as Places<Column>;
  for (const column of Object.keys(names) as Column[]) places[column] = names[column] === '' ? -1 : cells.indexOf(clean(names[column]));
  return places;
}

/** Refuses two columns with the same name, because the amounts could come from the wrong one. */
export function checkTwice<Column extends string>(row: readonly unknown[], names: Record<Column, string>, what: string): void {
  const cells = Array.from(row, clean);
  for (const name of Object.values<string>(names)) {
    if (name !== '' && cells.indexOf(clean(name)) !== cells.lastIndexOf(clean(name))) throw new KashfError(`the ${what} has the column ${JSON.stringify(name)} twice`);
  }
}
