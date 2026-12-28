import { KashfError } from './errors.js';
import type { LineKind, SettlementLine, SettlementReport } from './types.js';

/** The fields that are read from an entry of `GET /settlements`. */
export interface MoyasarSettlement {
  currency: string;
  /** The payout before the bank transfer fee. */
  amount: number;
  /** The bank transfer fee, VAT included. */
  fee: number;
  /** The VAT in `fee`. */
  tax: number;
  created_at?: string;
}

/** The fields that are read from an entry of `GET /settlements/:id/lines`. */
export interface MoyasarLine {
  payment_id: string;
  type: string;
  currency: string;
  /** What the line adds to the payout. */
  amount: number;
  /** The fee, VAT included. */
  fee: number;
  /** The VAT in `fee`. */
  tax: number;
  transacted_at?: string;
  source?: { company?: string; type?: string } | null;
  metadata?: Record<string, unknown> | null;
}

export interface MoyasarOptions {
  /** The metadata key that holds your order number, for example "cart_id". Without it, match by payment ID. */
  orderKey?: string;
}

// https://docs.moyasar.com/api/settlements/03-list-settlement-lines
const KINDS: Record<string, LineKind> = {
  payment: 'sale',
  refund: 'refund',
  void: 'refund',
  chargeback: 'chargeback',
  fee: 'other',
  platform_duties: 'other',
  other_duties: 'other',
  chargeback_penalty: 'other',
  installment: 'other',
  internal_transaction: 'other',
  vat_correction: 'other'
};

/**
 * Reads a Moyasar settlement and its lines, as the API returns them. The lines come in pages: pass the lines
 * of all pages. Amounts stay in the smallest unit of the currency, as everywhere in Moyasar's API.
 */
export function readMoyasarSettlement(settlement: MoyasarSettlement, lines: readonly MoyasarLine[], options: MoyasarOptions = {}): SettlementReport {
  for (const field of ['amount', 'fee', 'tax'] as const) whole(settlement[field], `settlement.${field}`);
  const result = lines.map((line, i): SettlementLine => {
    const name = `lines[${i}]`;
    const amount = whole(line.amount, `${name}.amount`);
    const fee = whole(line.fee, `${name}.fee`);
    const tax = whole(line.tax, `${name}.tax`);
    const kind = Object.hasOwn(KINDS, line.type) ? KINDS[line.type]! : undefined;
    if (!kind) throw new KashfError(`${name} has the unknown type ${JSON.stringify(line.type)}`);
    if (line.currency !== settlement.currency) {
      throw new KashfError(`${name} is in ${line.currency}, the settlement in ${settlement.currency}: settlements with a conversion are not supported`);
    }
    const ref = options.orderKey === undefined ? undefined : line.metadata?.[options.orderKey];
    const method = line.source?.company ?? line.source?.type;
    return {
      ...(ref !== undefined && ref !== null && { ref: String(ref) }),
      ...(line.payment_id && { id: line.payment_id }),
      kind,
      type: line.type,
      ...(method && { method }),
      // Moyasar's `payment_amount` is the amount of the whole payment, and its sign on a refund is not
      // documented. Net plus fee is what this line moved.
      amount: amount + fee,
      fee: fee - tax,
      vat: tax,
      net: amount,
      ...(line.transacted_at && { date: line.transacted_at }),
      ...(settlement.created_at && { payoutDate: settlement.created_at }),
      raw: line
    };
  });
  if (settlement.fee !== 0) {
    result.push({ kind: 'other', type: 'settlement_fee', amount: 0, fee: settlement.fee - settlement.tax, vat: settlement.tax, net: -settlement.fee });
  }
  return { currency: settlement.currency, lines: result, total: settlement.amount - settlement.fee };
}

function whole(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value)) throw new KashfError(`${name} must be a whole number, got ${JSON.stringify(value)}`);
  return value as number;
}
