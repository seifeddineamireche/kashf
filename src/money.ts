import { KashfError } from './errors.js';

/**
 * Decimals of each currency (ISO 4217). A currency that is not listed is refused rather than guessed,
 * because a wrong number of decimals makes every amount 10 or 100 times too large or too small.
 */
export const CURRENCY_DECIMALS: Readonly<Record<string, number>> = {
  AED: 2,
  BHD: 3,
  DZD: 2,
  EGP: 2,
  EUR: 2,
  GBP: 2,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  MAD: 2,
  OMR: 3,
  QAR: 2,
  SAR: 2,
  TND: 3,
  USD: 2
};

export function currencyDecimals(currency: string): number {
  const decimals = Object.hasOwn(CURRENCY_DECIMALS, currency) ? CURRENCY_DECIMALS[currency] : undefined;
  if (decimals === undefined) throw new KashfError(`unknown currency ${JSON.stringify(currency)}`);
  return decimals;
}

/** Minor units as text: (120050, 'SAR') gives "1200.50" and (1500, 'KWD') gives "1.500". */
export function formatAmount(minor: number, currency: string): string {
  const decimals = currencyDecimals(currency);
  if (!Number.isSafeInteger(minor)) throw new KashfError(`${minor} is not a whole number of minor units`);
  const digits = String(Math.abs(minor)).padStart(decimals + 1, '0');
  return `${minor < 0 ? '-' : ''}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

const AMOUNT = /^(\()?([-\u2212]?)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([-\u2212]?)(\))?$/;

export interface AmountOptions {
  /** For text such as "1.200,50" or "1 200,50", as French, German and Turkish spreadsheets write it. Default false. */
  decimalComma?: boolean;
}

/** "1.200,50" and "1 200,50" as "1,200.50". */
function pointed(text: string): string {
  return text.replace(/[.,]|(?<=\d)[ \u00A0\u202F](?=\d)/g, (sign) => (sign === ',' ? '.' : ','));
}

/** The digits and separators of Arabic and Persian text as in "1,200.50", without the marks that only set the direction. */
export function western(text: string): string {
  return text
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replaceAll('\u066B', '.')
    .replaceAll('\u066C', ',');
}

/**
 * An amount from a file to minor units: "1,200.50" in SAR gives 120050. Text with more decimals than the
 * currency has is refused. A negative amount is written -50.00, 50.00- or (50.00), as accountants do. The digits can also be Arabic: "١٬٢٠٠٫٥٠". A number is rounded, because spreadsheet cells hold values like 4495.790000000001.
 */
export function parseAmount(value: string | number, currency: string, { decimalComma = false }: AmountOptions = {}): number {
  const decimals = currencyDecimals(currency);
  let minor: number;
  if (typeof value === 'number') {
    // toFixed(6) first, so that 1.005 (stored as 1.00499999999999989…) rounds like the number on the screen.
    minor = Math.sign(value) * Math.round(Number(`${Math.abs(value).toFixed(6)}e${decimals}`));
  } else {
    const match = AMOUNT.exec(western(decimalComma ? pointed(value) : value).trim());
    const [, open = '', before = '', whole = '', cents = '', after = '', close = ''] = match ?? [];
    const fraction = cents.replace(/0+$/, '');
    // One of these says that the amount is negative: -50.00, 50.00- or (50.00).
    const signs = open + before + after;
    if (!match || fraction.length > decimals || signs.length > 1 || (open === '') !== (close === '')) {
      throw new KashfError(`${JSON.stringify(value)} is not an amount in ${currency}`);
    }
    minor = Number(whole.replaceAll(',', '') + fraction.padEnd(decimals, '0'));
    if (signs) minor = -minor;
  }
  if (!Number.isSafeInteger(minor)) throw new KashfError(`${JSON.stringify(value)} is not an amount in ${currency}`);
  return minor || 0;
}
