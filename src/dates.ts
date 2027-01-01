import { KashfError } from './errors.js';
import { western } from './money.js';

/** How a date such as 03/11/2026 is written: the day first, or the month first. */
export type DateOrder = 'dmy' | 'mdy';

const YEAR_FIRST = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/;
const YEAR_LAST = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?!\d)/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const NAME_FIRST = new RegExp(`^${MONTH}[. ] *(\\d{1,2}),? +(\\d{4})(?!\\d)`, 'i');
const NAME_SECOND = new RegExp(`^(\\d{1,2})[- ]${MONTH}[-., ] *(\\d{4})(?!\\d)`, 'i');

/** "2026-11-03", or nothing when the calendar has no such day. */
function day(year: number, month: number, date: number): string | undefined {
  const time = new Date(Date.UTC(year, month - 1, date));
  return time.getUTCMonth() === month - 1 && time.getUTCDate() === date ? time.toISOString().slice(0, 10) : undefined;
}

/** Whether the text is a day such as "2026-11-03". */
export function isDay(text: string): boolean {
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text);
  return match !== null && day(Number(match[1]), Number(match[2]), Number(match[3])) === text;
}

function parts(text: string): [number, number, number] | undefined {
  const match = YEAR_LAST.exec(text);
  return match ? [Number(match[1]), Number(match[3]), Number(match[4])] : undefined;
}

/**
 * The days of a column as "2026-11-03", without the time. A cell of a spreadsheet may hold the number of days since
 * 30 December 1899. Whether 03/11/2026 starts with the day or the month is seen in the other dates of the column: in
 * 25/11/2026, it is the day. If no date shows it, `order` has to say it.
 */
export function readDays(cells: readonly { value: unknown; name: string }[], order?: DateOrder): string[] {
  const dates = cells.map(({ value, name }) => ({ value: typeof value === 'number' ? value : western(String(value ?? '')).trim(), name }));
  const written = dates.flatMap(({ value }) => (typeof value === 'string' ? [parts(value)] : [])).filter((date) => date !== undefined);
  if (written.length > 0 && !order) {
    const dayFirst = written.some(([first]) => first > 12);
    const monthFirst = written.some(([, second]) => second > 12);
    if (dayFirst && monthFirst) throw new KashfError('some dates start with the day and others with the month');
    // A date such as 03/03/2026 is the same either way.
    if (!dayFirst && !monthFirst && written.some(([first, second]) => first !== second)) {
      throw new KashfError('the dates can start with the day or with the month');
    }
    order = monthFirst ? 'mdy' : 'dmy';
  }
  return dates.map(({ value, name }) => {
    const found = typeof value === 'number' ? ofSerial(value) : ofText(value, order);
    if (found === undefined) throw new KashfError(`${name}: ${value === '' ? 'there is no date' : `${JSON.stringify(value)} is not a date such as 2026-11-03`}`);
    return found;
  });
}

function ofSerial(value: number): string | undefined {
  // From 1 January 1950 to 31 December 2199. Any other number is something else, such as a time stamp.
  return value >= 18_264 && value < 109_576 ? new Date(Math.floor(value - 25_569) * 86_400_000).toISOString().slice(0, 10) : undefined;
}

function ofText(text: string, order: DateOrder | undefined): string | undefined {
  let match = YEAR_FIRST.exec(text);
  if (match) return day(Number(match[1]), Number(match[3]), Number(match[4]));
  const written = parts(text);
  if (written) return order === 'mdy' ? day(written[2], written[0], written[1]) : day(written[2], written[1], written[0]);
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  match = NAME_FIRST.exec(text);
  if (match) return day(Number(match[3]), month(match[1]!), Number(match[2]));
  match = NAME_SECOND.exec(text);
  return match ? day(Number(match[3]), month(match[2]!), Number(match[1])) : undefined;
}
