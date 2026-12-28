import { KashfError } from './errors.js';
import type { Rates } from './types.js';

/** amount x percent / 100, rounded half away from zero. BigInt keeps large amounts exact. */
export function percentOf(amount: number, percent: number): number {
  const units = Math.round(percent * 10_000);
  const product = BigInt(Math.abs(amount)) * BigInt(Math.abs(units));
  const rounded = Number((product + 500_000n) / 1_000_000n);
  return (amount < 0 !== units < 0 ? -rounded : rounded) || 0;
}

/**
 * The fee and the VAT that the rates give for a sale (positive amount) or a refund (negative amount).
 * For a refund the fee is what comes back to you, so it is negative, or 0 without `refundPercent`.
 */
export function expectedFee(amount: number, rates: Rates): { fee: number; vat: number } {
  checkRates(rates);
  if (!Number.isSafeInteger(amount)) throw new KashfError(`amount must be a whole number of minor units, got ${amount}`);
  let fee: number;
  if (amount < 0) fee = percentOf(amount, rates.refundPercent ?? 0);
  else fee = Math.min(percentOf(amount, rates.percent) + (rates.fixed ?? 0), rates.max ?? Infinity);
  return { fee, vat: percentOf(fee, rates.vatPercent) };
}

export function checkRates(rates: Rates): void {
  for (const key of ['percent', 'vatPercent', 'refundPercent'] as const) {
    const value = rates[key];
    if (value === undefined && key === 'refundPercent') continue;
    const units = typeof value === 'number' ? value * 10_000 : NaN;
    if (!(units >= 0 && units <= 1_000_000) || Math.abs(units - Math.round(units)) > 1e-6) {
      throw new KashfError(`rates.${key} must be a percentage from 0 to 100 with at most four decimals, got ${value}`);
    }
  }
  for (const key of ['fixed', 'max'] as const) {
    const value = rates[key];
    if (value !== undefined && !(Number.isSafeInteger(value) && value >= 0)) {
      throw new KashfError(`rates.${key} must be a whole number of minor units, got ${value}`);
    }
  }
}
