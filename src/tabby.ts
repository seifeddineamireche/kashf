import { parseCsv } from './csv.js';
import { KashfError } from './errors.js';
import { parseAmount } from './money.js';
import type { LineKind, SettlementLine, SettlementReport } from './types.js';

export interface TabbyOptions {
  /** Needed when the file holds several currencies: only the lines in this one are read. */
  currency?: string;
}

// Columns are found by name, as Tabby asks: a new column shifts all the others. The names are those of
// https://docs.tabby.ai/merchant-dashboard/payouts-and-settlements/settlement-reports before and after January 2027.
const COLUMNS = {
  ref: ['order number'],
  id: ['payment id'],
  date: ['sale/refund date'],
  store: ['store', 'merchant name'],
  product: ['product type'],
  type: ['type'],
  currency: ['currency'],
  amount: ['order amount'],
  rate: ['commission rate'],
  fee: ['total fee'],
  vat: ['vat amount'],
  held: ['reserved amount'],
  net: ['transferred amount'],
  payoutDate: ['transfer date']
} as const;
type Column = keyof typeof COLUMNS;
const OPTIONAL: readonly Column[] = ['id', 'rate', 'held'];

const KINDS: Record<string, LineKind> = {
  sale: 'sale',
  refund: 'refund',
  'partial refund': 'refund',
  chargeback: 'chargeback',
  'chargeback reversed': 'chargeback'
};

const SUMMARY_ROWS = ['payout fee', 'capital principle', 'capital fee', 'capital advance', 'released reserved amount'];

type Cell = unknown;

/** Reads the CSV file of "Generate report" on the Money tab of Tabby's dashboard. */
export function readTabbyCsv(text: string, options: TabbyOptions = {}): SettlementReport {
  return readTabbyRows(parseCsv(text), options);
}

/**
 * Reads the settlement report that Tabby sends with every payout (.xlsx). Open the file with any spreadsheet
 * library and pass the rows of the sheet as arrays of cells.
 */
export function readTabbyRows(rows: readonly (readonly Cell[])[], options: TabbyOptions = {}): SettlementReport {
  const headerIndex = rows.findIndex(isTabbyHeader);
  if (headerIndex < 0) throw new KashfError('this is not a Tabby settlement report: no row has the columns "Order Number" and "Transferred amount"');
  const header = Array.from(rows[headerIndex]!, clean);
  const columns = {} as Record<Column, number>;
  for (const [column, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    columns[column] = header.findIndex((name) => names.includes(name));
    if (columns[column] < 0 && !OPTIONAL.includes(column)) throw new KashfError(`the Tabby report has no column "${names[0]}"`);
  }
  // The report of one payout writes 31/12/2026, the CSV file of many payouts 12/31/2026. Only the first has rates.
  const monthFirst = columns.rate < 0;

  const body = rows.slice(headerIndex + 1).map((row, i) => ({ row, name: `row ${headerIndex + i + 2}` }));
  const at = (row: readonly Cell[], column: Column, shift = 0): Cell => (columns[column] < 0 ? undefined : row[columns[column] + shift]);
  const isTransaction = (row: readonly Cell[]) => clean(at(row, 'type')) !== '';

  const currencies = new Set(body.filter(({ row }) => isTransaction(row)).map(({ row }) => text(at(row, 'currency')).toUpperCase()));
  if (options.currency === undefined && currencies.size > 1) {
    throw new KashfError(`the Tabby report holds ${[...currencies].join(' and ')}: pass { currency } and read them one by one`);
  }
  if (options.currency !== undefined && currencies.size > 0 && !currencies.has(options.currency)) {
    throw new KashfError(`the Tabby report holds ${[...currencies].join(' and ')}, not ${options.currency}`);
  }
  const currency = options.currency ?? [...currencies][0] ?? currencyOfStatement(rows.slice(0, headerIndex));
  if (!currency) throw new KashfError('the Tabby report has no transactions, so its currency is unknown: pass { currency }');

  const lines: SettlementLine[] = [];
  let total: number | undefined;
  let totalUsable = currencies.size <= 1;
  for (const { row, name } of body) {
    const money = (cell: Cell, what: string): number => {
      try {
        return parseAmount(typeof cell === 'number' ? cell : text(cell), currency);
      } catch {
        throw new KashfError(`${name} of the Tabby report: ${what} is ${text(cell) === '' ? 'empty' : JSON.stringify(cell)}`);
      }
    };
    const optional = (cell: Cell, what: string): number => (text(cell) === '' ? 0 : money(cell, what));

    if (isTransaction(row)) {
      if (text(at(row, 'currency')).toUpperCase() !== currency) continue;
      const type = text(at(row, 'type'));
      const id = text(at(row, 'id'));
      const ref = text(at(row, 'ref'));
      const method = text(at(row, 'product'));
      const held = optional(at(row, 'held'), 'Reserved amount');
      const date = readDate(at(row, 'date'), monthFirst);
      const payoutDate = readDate(at(row, 'payoutDate'), monthFirst);
      const known = clean(type);
      lines.push({
        ...(ref && { ref }),
        ...(/[^0-]/.test(id) && { id }), // direct transfers have an all-zero ID
        kind: Object.hasOwn(KINDS, known) ? KINDS[known]! : 'other',
        type,
        ...(method && { method }),
        amount: money(at(row, 'amount'), 'Order Amount'),
        fee: money(at(row, 'fee'), 'Total Fee'),
        vat: money(at(row, 'vat'), 'VAT Amount'),
        ...(held && { held }),
        net: money(at(row, 'net'), 'Transferred amount'),
        ...(date && { date }),
        ...(payoutDate && { payoutDate })
      });
      continue;
    }

    if (text(at(row, 'ref')) !== '' && text(at(row, 'net')) !== '') throw new KashfError(`${name} of the Tabby report: Type is empty`);

    // Below the transactions: charges of the whole payout, then the totals, then a note.
    const words = Array.from(row, (cell) => (isAmount(cell) ? '' : text(cell))).filter((word) => word !== '');
    const label = Array.from(row, clean).findIndex((cell) => SUMMARY_ROWS.includes(cell));
    // Before January 2027, two of these rows were one column too far left in the report of a single store.
    const shift = label < 0 ? 0 : label - columns.product;
    const net = at(row, 'net', shift);
    // Before January 2027, the Capital rows had their amount under Reserved amount.
    const inHeld = text(net) === '' && text(at(row, 'held', shift)) !== '';
    if (text(net) === '' && !inHeld) {
      if (label >= 0) throw new KashfError(`${name} of the Tabby report: "${words[0]}" has no amount`);
      continue;
    }
    if (words.length === 0) {
      if (total !== undefined) throw new KashfError(`${name} of the Tabby report: there is already a row with totals`);
      total = money(net, 'Transferred amount');
      continue;
    }
    if (currencies.size > 1) throw new KashfError(`${name} of the Tabby report: "${words[0]}" has no currency, and the file holds several`);
    // The totals row may leave out what stands in the wrong column, so it proves nothing here.
    if (inHeld) totalUsable = false;
    const amount = money(inHeld ? at(row, 'held', shift) : net, 'Transferred amount');
    const fee = optional(at(row, 'fee', shift), 'Total Fee');
    const vat = optional(at(row, 'vat', shift), 'VAT Amount');
    lines.push({ kind: 'other', type: words[0]!, amount: amount + fee + vat, fee, vat, net: amount });
  }
  return { currency, lines, ...(total !== undefined && totalUsable && { total }) };
}

/** Says whether a row holds the names of the columns. */
export function isTabbyHeader(row: readonly Cell[]): boolean {
  const names = Array.from(row, clean);
  return names.includes('order number') && names.includes('transferred amount');
}

function text(cell: Cell): string {
  if (cell === undefined || cell === null) return '';
  if (cell instanceof Date) return cell.toISOString();
  return String(cell).trim();
}

function clean(cell: Cell): string {
  return text(cell).replace(/\s+/g, ' ').toLowerCase();
}

function isAmount(cell: Cell): boolean {
  return typeof cell === 'number' || /^[-\u2212]?[\d,]+(\.\d+)?$/.test(text(cell));
}

/** "Tabby20261102AED" is the statement number of a report in AED. */
function currencyOfStatement(rows: readonly (readonly Cell[])[]): string | undefined {
  for (const cell of rows.flat()) {
    const match = /^Tabby\d{8}([A-Z]{3})$/.exec(text(cell));
    if (match) return match[1];
  }
  return undefined;
}

/** To ISO 8601 in UTC, which is the time zone of the report. A date in another form is left out. */
function readDate(cell: Cell, monthFirst: boolean): string | undefined {
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? undefined : cell.toISOString();
  // Spreadsheets store a date as the number of days since 30 December 1899.
  if (typeof cell === 'number') return new Date(Math.round((cell - 25569) * 86_400) * 1000).toISOString();
  const match = /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2}))?$/.exec(text(cell));
  if (!match) return undefined;
  const [, first, second, year, hour, minute] = match;
  const day = `${year}-${monthFirst ? `${first}-${second}` : `${second}-${first}`}`;
  return hour === undefined ? day : `${day}T${hour}:${minute}:00.000Z`;
}
