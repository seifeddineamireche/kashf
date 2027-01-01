import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isDay, type DateOrder } from './dates.js';
import { KashfError } from './errors.js';
import { issuesToCsv } from './export.js';
import { formatAmount, parseAmount } from './money.js';
import { readOrderRows, readOrdersCsv, type OrderColumns, type OrderOptions } from './orders.js';
import { reconcile } from './reconcile.js';
import { readReportCsv, readReportRows, type ReportColumns, type ReportOptions } from './report.js';
import { clean, quoted } from './table.js';
import { readTabbyCsv } from './tabby.js';
import type { LineKind, Order, Period, Rates, ReconcileResult, SettlementReport } from './types.js';
import { issuesToXlsx, readTabbyXlsx, readXlsx } from './xlsx.js';

export interface Terminal {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
}

export const HELP = `kashf checks what a payment provider paid you against your own orders.

Usage:
  kashf tabby <report> --orders <file> [options]
  kashf report <report> --orders <file> --currency <code> [options]

"tabby" reads the Excel file that Tabby sends with a payout, and the CSV file of "Generate report".
"report" reads the Excel or CSV file of any other provider. You say what its columns are called.
<file> has your orders: an Excel or CSV file with the columns "order" and "amount".

Your contract, to check the fees:
  --percent <n>          commission in percent, for example 3.5
  --fixed <amount>       fixed fee for each sale, for example 1.00
  --max <amount>         highest fee for one sale
  --vat <n>              VAT on the fee in percent: 15 in Saudi Arabia, 5 in the UAE
  --refund-percent <n>   part of the commission that comes back on a refund

The payout:
  --received <amount>    what arrived in your bank
  --payout-date <date>   only this payout, for example 2026-11-03 (tabby)
  --currency <code>      only this currency, for example SAR

The report of another provider:
  --map "<column>=<name>"  what a column is called in the report, once for each column:
                           order, id, amount, fee, vat, net, held, type, currency
  --kind "<kind>=<word>"   what a word in the type column means: sale, refund, chargeback, other
  --fee-includes-vat       the fee in the report includes the VAT that you gave with --vat
  --minor-units            the amounts are in halalas or fils: 19900 is 199.00

The columns of your orders, if they have other names:
  --order-column <name>
  --amount-column <name>
  --refund-column <name>   what you gave back
  --id-column <name>       the payment ID of the provider
  --date-column <name>     the day of the order, "date" without it. Only read with --from or --to

The days that the report covers, if your file has more orders:
  --from <date>            the first day, for example 2026-11-01
  --to <date>              the last day. An order of another day is not an issue when the report does not have it
  --date-order <dmy|mdy>   whether 03/11/2026 starts with the day or the month, if no other date shows it

The files:
  --decimal-comma <file>   orders, report or both: the amounts are written 1.200,50 or 1 200,50
  --orders-sheet <name>    the sheet of an Excel file that has your orders, if it has several
  --report-sheet <name>    the same for the report of another provider

The result:
  --lang <en|ar>         language, en without it
  --out <file>           writes the issues to a new file, issues.xlsx or issues.csv
  --json                 prints the whole result as JSON

Exit code: 0 when nothing is wrong, 1 when there are issues, 2 when something cannot be read.`;

const OPTIONS = {
  orders: { type: 'string' },
  percent: { type: 'string' },
  fixed: { type: 'string' },
  max: { type: 'string' },
  vat: { type: 'string' },
  'refund-percent': { type: 'string' },
  received: { type: 'string' },
  'payout-date': { type: 'string' },
  currency: { type: 'string' },
  map: { type: 'string', multiple: true },
  kind: { type: 'string', multiple: true },
  'fee-includes-vat': { type: 'boolean' },
  'minor-units': { type: 'boolean' },
  'order-column': { type: 'string' },
  'amount-column': { type: 'string' },
  'refund-column': { type: 'string' },
  'id-column': { type: 'string' },
  'date-column': { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  'date-order': { type: 'string' },
  'decimal-comma': { type: 'string' },
  'orders-sheet': { type: 'string' },
  'report-sheet': { type: 'string' },
  lang: { type: 'string' },
  out: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' }
} as const;

type Language = 'en' | 'ar';

/** Runs the command and returns its exit code. */
export function run(args: string[], terminal: Terminal): number {
  try {
    return check(args, terminal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!(error instanceof KashfError) && !code.startsWith('ERR_PARSE_ARGS')) throw error;
    terminal.err(`kashf: ${(error as Error).message}`);
    return 2;
  }
}

function check(args: string[], terminal: Terminal): number {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  if (values.version) {
    terminal.out(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  if (values.help || positionals.length === 0) {
    terminal.out(HELP);
    return values.help ? 0 : 2;
  }
  const [provider, reportFile, ...rest] = positionals;
  if (provider !== 'tabby' && provider !== 'report') {
    throw new KashfError(`unknown provider ${JSON.stringify(provider)}: write "tabby" for a report of Tabby, or "report" for one of any other provider`);
  }
  if (reportFile === undefined) throw new KashfError(`which report? For example: kashf ${provider} report.xlsx --orders orders.csv`);
  checkOptions(provider, values);
  if (rest.length > 0) throw new KashfError(`one report at a time, so what is ${JSON.stringify(rest[0])}? A name with spaces needs quotes`);
  if (values.orders === undefined) throw new KashfError('--orders <file> is missing: a file with the columns "order" and "amount"');
  const language = values.lang ?? 'en';
  if (language !== 'en' && language !== 'ar') throw new KashfError('--lang is en or ar');
  const comma = values['decimal-comma'];
  if (comma !== undefined && !COMMA_FILES.includes(comma)) throw new KashfError(`--decimal-comma is ${COMMA_FILES.join(', ')}: the file with amounts such as 1.200,50`);
  if (provider === 'tabby' && comma !== undefined && comma !== 'orders') throw new KashfError('--decimal-comma orders is the only one for "kashf tabby": Tabby writes a point');
  const period = periodOf(values);
  const target = values.out === undefined ? undefined : resolve(terminal.cwd, values.out);
  if (target !== undefined && !/\.(xlsx|csv)$/i.test(target)) throw new KashfError('--out needs a name that ends in .xlsx or .csv');
  // An existing file is never replaced: it could be the orders.
  if (target !== undefined && existsSync(target)) throw new KashfError(`${values.out} exists already: choose another name for --out`);

  const currencyOption = values.currency?.toUpperCase();
  const reportBytes = read(reportFile, terminal);
  let report: SettlementReport;
  if (provider === 'report') report = readOther(reportBytes, reportFile, currencyOption!, values);
  else {
    const options = currencyOption === undefined ? {} : { currency: currencyOption };
    const whole = isXlsx(reportBytes) ? readTabbyXlsx(reportBytes, options) : readTabbyCsv(decode(reportBytes, reportFile), options);
    report = onePayout(whole, values['payout-date'], values.received !== undefined);
  }
  const { currency } = report;

  const orders = readOrders(read(values.orders, terminal), values.orders, currency, {
    ...(values['order-column'] !== undefined && { ref: values['order-column'] }),
    ...(values['amount-column'] !== undefined && { amount: values['amount-column'] }),
    ...(values['refund-column'] !== undefined && { refund: values['refund-column'] }),
    ...(values['id-column'] !== undefined && { id: values['id-column'] }),
    ...(period && { date: values['date-column'] ?? 'date' })
  }, { decimalComma: comma === 'orders' || comma === 'both', ...(period?.order && { dateOrder: period.order }) }, values['orders-sheet']);
  const money = (name: 'fixed' | 'max' | 'received'): number | undefined => {
    const value = values[name];
    if (value === undefined) return undefined;
    try {
      return parseAmount(value, currency);
    } catch {
      throw new KashfError(`--${name} ${value} is not an amount in ${currency}`);
    }
  };
  const received = money('received');
  const rates = ratesOf(values, money('fixed'), money('max'));
  if (provider === 'report' && rates && rates.vatPercent > 0 && report.lines.some((line) => line.fee) && report.lines.every((line) => !line.vat)) {
    throw new KashfError('the report has no VAT on the fees. Name its column with --map "vat=...", or add --fee-includes-vat if the fee includes the VAT, or --vat 0 if there is none');
  }
  const result = reconcile({ report, orders, ...(period && { period: period.days }), ...(rates && { rates }), ...(received !== undefined && { received }) });

  if (target !== undefined) {
    // Excel reads the Arabic text of a CSV file only when it starts with a byte order mark.
    const content = /\.xlsx$/i.test(target) ? issuesToXlsx(result, language) : `\uFEFF${issuesToCsv(result, language)}`;
    try {
      writeFileSync(target, content, { flag: 'wx' });
    } catch (error) {
      throw new KashfError(`${values.out} cannot be written (${(error as NodeJS.ErrnoException).code})`);
    }
  }
  terminal.out(values.json ? JSON.stringify(result, null, 2) : summary(result, language, received, rates));
  return result.ok ? 0 : 1;
}

function ratesOf(values: { percent?: string; vat?: string; 'refund-percent'?: string }, fixed?: number, max?: number): Rates | undefined {
  const percent = (name: 'percent' | 'vat' | 'refund-percent'): number | undefined => {
    const value = values[name];
    if (value === undefined) return undefined;
    if (!PERCENT.test(value)) throw new KashfError(`--${name} ${value} is not a percentage: write 3.5 for 3.5%`);
    return Number(value.replace('%', ''));
  };
  const commission = percent('percent');
  const vat = percent('vat');
  const refund = percent('refund-percent');
  if (commission === undefined && vat === undefined && refund === undefined && fixed === undefined && max === undefined) return undefined;
  if (commission === undefined || vat === undefined) throw new KashfError('to check the fees, give both --percent and --vat');
  return {
    percent: commission,
    vatPercent: vat,
    ...(fixed !== undefined && { fixed }),
    ...(max !== undefined && { max }),
    ...(refund !== undefined && { refundPercent: refund })
  };
}

/** The days of --from and --to, and how the dates of the orders are written. */
function periodOf(values: { from?: string; to?: string; 'date-column'?: string; 'date-order'?: string }): { days: Period; order?: DateOrder } | undefined {
  const { from, to, 'date-order': order } = values;
  if (from === undefined && to === undefined) {
    for (const name of ['date-column', 'date-order'] as const) if (values[name] !== undefined) throw new KashfError(`--${name} needs --from or --to: the dates are only read for a period`);
    return undefined;
  }
  for (const name of ['from', 'to'] as const) {
    if (values[name] !== undefined && !isDay(values[name])) throw new KashfError(`--${name} ${values[name]} is not a day such as 2026-11-03`);
  }
  if (from !== undefined && to !== undefined && from > to) throw new KashfError(`--to ${to} is before --from ${from}`);
  if (order !== undefined && order !== 'dmy' && order !== 'mdy') throw new KashfError('--date-order is dmy for 25/11/2026 or mdy for 11/25/2026');
  return { days: { ...(from !== undefined && { from }), ...(to !== undefined && { to }) }, ...(order && { order }) };
}

/** The CSV file of Tabby can hold many payouts, but a bank transfer belongs to one of them. */
function onePayout(report: SettlementReport, date: string | undefined, needsOne: boolean): SettlementReport {
  const day = (value: string | undefined) => value?.slice(0, 10) ?? 'without a date';
  const days = [...new Set(report.lines.filter((line) => line.kind !== 'other' || line.payoutDate).map((line) => day(line.payoutDate)))].sort();
  if (date === undefined) {
    if (needsOne && days.length > 1) throw new KashfError(`the report holds the payouts of ${days.join(', ')}: choose one with --payout-date, or leave out --received`);
    return report;
  }
  if (!days.includes(date)) throw new KashfError(`the report has no payout of ${date}, only ${days.join(', ') || 'lines without a date'}`);
  if (days.length === 1) return report;
  return { currency: report.currency, lines: report.lines.filter((line) => day(line.payoutDate) === date) };
}

const PERCENT = /^\d+(\.\d+)?%?$/;
const ONLY_REPORT = ['map', 'kind', 'fee-includes-vat', 'minor-units', 'report-sheet'] as const;
const COLUMN_NAMES = ['order', 'id', 'amount', 'fee', 'vat', 'net', 'held', 'type', 'currency'];
const COMMA_FILES = ['orders', 'report', 'both'];
const KIND_NAMES = ['sale', 'refund', 'chargeback', 'other'];

type Values = {
  currency?: string;
  vat?: string;
  map?: string[];
  kind?: string[];
  'fee-includes-vat'?: boolean;
  'minor-units'?: boolean;
  'decimal-comma'?: string;
  'report-sheet'?: string;
  'payout-date'?: string;
};

/** An option that does nothing would look as if it had been used. */
function checkOptions(provider: 'tabby' | 'report', values: Values): void {
  if (provider === 'tabby') {
    for (const name of ONLY_REPORT) if (values[name] !== undefined) throw new KashfError(`--${name} is for "kashf report": the columns of Tabby are known`);
    return;
  }
  if (values['payout-date'] !== undefined) throw new KashfError('--payout-date is for "kashf tabby": give a report of one payout');
  if (values.currency === undefined) throw new KashfError('--currency is missing, for example --currency SAR');
  if (values['fee-includes-vat'] && !PERCENT.test(values.vat ?? '')) throw new KashfError('--fee-includes-vat needs the VAT, for example --vat 15');
}

/** Reads the report of any provider, with the names of the columns that were given. */
function readOther(bytes: Uint8Array, name: string, currency: string, values: Values): SettlementReport {
  const columns: ReportColumns = {};
  for (const [column, title] of pairs('map', values.map, COLUMN_NAMES)) {
    const key = (column === 'order' ? 'ref' : column) as keyof ReportColumns;
    if (columns[key] !== undefined) throw new KashfError(`--map names the column "${column}" twice`);
    columns[key] = title;
  }
  const kinds = Object.fromEntries(pairs('kind', values.kind, KIND_NAMES).map(([kind, word]) => [word, kind as LineKind]));
  const options: ReportOptions = {
    columns,
    kinds,
    ...(values['fee-includes-vat'] && { feeIncludesVat: Number(values.vat!.replace('%', '')) }),
    ...(values['minor-units'] && { minorUnits: true }),
    decimalComma: values['decimal-comma'] === 'report' || values['decimal-comma'] === 'both'
  };
  const sheet = values['report-sheet'];
  try {
    return isXlsx(bytes) ? readReportRows(oneSheet(bytes, 'report', sheet), currency, options) : readReportCsv(decodeCsv(bytes, name, 'report', sheet), currency, options);
  } catch (error) {
    if (!(error instanceof KashfError)) throw error;
    let hint = '';
    if (error.message.startsWith('the report has no column')) hint = '. Say which is which, for example --map "order=Order No"';
    if (error.message.includes('has words that kashf does not know')) hint = ': --kind "sale=Captured", or --map "type="';
    if (!options.decimalComma && !options.minorUnits && COMMA_AMOUNT.test(error.message)) hint = '. If the comma stands before the decimals, add --decimal-comma report';
    throw new KashfError(`${name}: ${error.message}${hint}`);
  }
}

/** Splits "net=Net amount". The name may hold another "=". */
function pairs(option: string, values: string[] | undefined, keys: readonly string[]): [string, string][] {
  return (values ?? []).map((value) => {
    const at = value.indexOf('=');
    const key = value.slice(0, Math.max(at, 0)).trim().toLowerCase();
    if (at < 0 || !keys.includes(key)) throw new KashfError(`--${option} ${JSON.stringify(value)}: write one of ${keys.join(', ')}, then = and the name in the report`);
    return [key, value.slice(at + 1).trim()];
  });
}

function oneSheet(bytes: Uint8Array, what: 'orders' | 'report', name: string | undefined, dates = false): readonly (readonly unknown[])[] {
  const sheets = readXlsx(bytes);
  if (dates && sheets.some((sheet) => sheet.date1904)) throw new KashfError('the file counts its dates from 1904, which is not supported here: save it as CSV');
  const names = quoted(sheets.map((sheet) => sheet.name));
  if (name !== undefined) {
    const sheet = sheets.find((other) => clean(other.name) === clean(name));
    if (!sheet) throw new KashfError(`there is no sheet ${JSON.stringify(name)}, only ${names}`);
    return sheet.rows;
  }
  if (sheets.length > 1) throw new KashfError(`the file has the sheets ${names}: choose the one with the ${what} with --${what}-sheet`);
  return sheets[0]?.rows ?? [];
}

function decodeCsv(bytes: Uint8Array, name: string, what: 'orders' | 'report', sheet: string | undefined): string {
  if (sheet !== undefined) throw new KashfError(`--${what}-sheet is for an Excel file: a CSV file has no sheets`);
  return decode(bytes, name);
}

function readOrders(bytes: Uint8Array, name: string, currency: string, columns: OrderColumns, options: OrderOptions, sheet: string | undefined): Order[] {
  try {
    if (!isXlsx(bytes)) return readOrdersCsv(decodeCsv(bytes, name, 'orders', sheet), currency, columns, options);
    return readOrderRows(oneSheet(bytes, 'orders', sheet, columns.date !== undefined), currency, columns, options);
  } catch (error) {
    if (!(error instanceof KashfError)) throw error;
    let hint = '';
    if (error.message.startsWith('no row of the orders')) hint = `. Name your columns with --order-column and --amount-column${columns.date === undefined ? '' : ', and the one with the day with --date-column'}`;
    if (error.message.startsWith('the dates can start')) hint = ': for 25/11/2026 add --date-order dmy, for 11/25/2026 add --date-order mdy';
    if (!options.decimalComma && COMMA_AMOUNT.test(error.message)) hint = '. If the comma stands before the decimals, add --decimal-comma orders';
    throw new KashfError(`${name}: ${error.message}${hint}`);
  }
}

/** The message about an amount such as "12,50". */
const COMMA_AMOUNT = /: "[^"]*\d,\d+[^"\d]*" is not an amount/;

function read(name: string, terminal: Terminal): Uint8Array {
  try {
    return readFileSync(resolve(terminal.cwd, name));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new KashfError(code === 'ENOENT' ? `there is no file ${name}` : `${name} cannot be read (${code})`);
  }
}

function isXlsx(bytes: Uint8Array): boolean {
  const start = (bytes[0] ?? 0) * 256 + (bytes[1] ?? 0);
  // A ZIP archive, or an old Excel file, for which the reader has a better message than the one for text.
  return start === 0x504b || start === 0xd0cf;
}

function decode(bytes: Uint8Array, name: string): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new KashfError(`${name} is not in UTF-8: in Excel, save it as "CSV UTF-8"`);
  }
}

const TEXT = {
  en: {
    sales: 'Sales',
    refunds: 'Refunds',
    chargebacks: 'Chargebacks',
    fees: 'Fees',
    vat: 'VAT on the fees',
    held: 'Held for later',
    others: 'Other lines',
    net: 'Payout in the report',
    received: 'Received in the bank',
    issues: (count: number) => (count === 1 ? '1 issue:' : `${count} issues:`),
    none: 'No issues.',
    less: (money: string) => `In total you got ${money} too little.`,
    more: (money: string) => `In total you got ${money} too much.`,
    even: 'The issues cancel each other out.',
    outside: (count: number) => (count === 1 ? '1 order of another day is not in the report, which is no issue.' : `${count} orders of other days are not in the report, which is no issue.`),
    noRates: 'The fees were not checked. Give the rates of your contract with --percent and --vat.',
    noRefundRate: 'The fees on refunds were not checked. Give the part that comes back with --refund-percent.'
  },
  ar: {
    sales: 'المبيعات',
    refunds: 'المبالغ المعادة',
    chargebacks: 'اعتراضات العملاء',
    fees: 'العمولة',
    vat: 'الضريبة على العمولة',
    held: 'مبلغ محجوز',
    others: 'بنود أخرى',
    net: 'صافي التقرير',
    received: 'وصل إلى البنك',
    issues: (count: number) => `عدد الملاحظات: ${count}`,
    none: 'لا توجد ملاحظات.',
    less: (money: string) => `المجموع: وصلك أقل من حقك بمبلغ ${money}.`,
    more: (money: string) => `المجموع: وصلك أكثر من حقك بمبلغ ${money}.`,
    even: 'الملاحظات تلغي بعضها، ولا يوجد فرق في المجموع.',
    outside: (count: number) => `طلبات من أيام أخرى غير موجودة في التقرير: ${count}. هذا ليس خطأً.`,
    noRates: 'لم تُفحص العمولة. اكتب نسبة عقدك مع --percent و --vat.',
    noRefundRate: 'لم تُفحص العمولة على المبالغ المعادة. اكتب النسبة التي ترجع إليك مع --refund-percent.'
  }
} as const;

function summary(result: ReconcileResult, language: Language, received: number | undefined, rates: Rates | undefined): string {
  const text = TEXT[language];
  const { totals } = result;
  const money = (minor: number) => `${formatAmount(minor, result.currency)} ${result.currency}`;
  const lines = [`${text.sales}: ${money(totals.sales)}`];
  for (const [name, value] of [
    ['refunds', totals.refunds],
    ['chargebacks', totals.chargebacks],
    ['fees', -totals.fees || 0],
    ['vat', -totals.vat || 0],
    ['held', -totals.held || 0],
    ['others', totals.others]
  ] as const) {
    if (value !== 0) lines.push(`${text[name]}: ${money(value)}`);
  }
  lines.push(`${text.net}: ${money(totals.net)}`);
  if (received !== undefined) lines.push(`${text.received}: ${money(received)}`);

  lines.push('');
  if (result.ok) lines.push(text.none);
  else {
    lines.push(text.issues(result.issues.length), ...result.issues.map((issue) => `- ${issue.message[language]}`), '');
    lines.push(result.short === 0 ? text.even : result.short > 0 ? text.less(money(result.short)) : text.more(money(-result.short)));
  }
  if (result.outsidePeriod > 0) lines.push('', text.outside(result.outsidePeriod));
  if (result.feesNotChecked > 0) lines.push('', rates ? text.noRefundRate : text.noRates);
  return lines.join('\n');
}
