/**
 * What a line of a report is.
 * - `sale`: the customer paid. `amount` is positive.
 * - `refund`: money went back to the customer. `amount` is negative.
 * - `chargeback`: the bank of the customer took the money back (negative), or returned it (positive).
 * - `other`: everything that belongs to no order, such as a transfer fee, a loan repayment or a correction.
 */
export type LineKind = 'sale' | 'refund' | 'chargeback' | 'other';

/** One line of a provider's report. All amounts are whole numbers of minor units (halalas, fils). */
export interface SettlementLine {
  /** Your own order number, as the provider has it. */
  ref?: string;
  /** The provider's ID of the payment. */
  id?: string;
  /** Without it, a line with a negative amount is a refund and every other line a sale. */
  kind?: LineKind;
  /** The provider's own word for the line, for example "partial refund". */
  type?: string;
  /** How the customer paid, for example "mada" or "Installments: 3 Months". */
  method?: string;
  /** What the customer paid (positive) or got back (negative). */
  amount: number;
  /** The provider's fee without VAT. Positive when it is taken from you. */
  fee: number;
  /** The VAT on the fee. Positive when it is taken from you. */
  vat: number;
  /** What the provider keeps for now and pays out later. */
  held?: number;
  /** What the line adds to the payout: amount - fee - vat - held, if the report is right. */
  net: number;
  /** When the payment or the refund was made. */
  date?: string;
  /** When the provider paid it out. */
  payoutDate?: string;
  /** The line as the provider sent it. */
  raw?: unknown;
}

export interface SettlementReport {
  /** ISO 4217 code. A report holds one currency. */
  currency: string;
  lines: SettlementLine[];
  /** The payout that the report itself states, if it has one. */
  total?: number;
}

/** A sale or a refund from your own system. */
export interface Order {
  /** Your order number. */
  ref?: string;
  /** The provider's ID of the payment. Safer than `ref`, because an order number can be used twice. */
  id?: string;
  /** In minor units: positive for a sale, negative for a refund. */
  amount: number;
  /** The day, such as "2026-11-03". A time after it is not read. Only needed with a `period`. */
  date?: string;
}

/** The first and the last day, such as "2026-11-01". Without one of them, the period is open on that side. */
export interface Period {
  from?: string;
  to?: string;
}

/** What your contract with the provider says. */
export interface Rates {
  /** Percentage of the amount: 2.5 is 2.5%. At most four decimals. */
  percent: number;
  /** Fixed fee for each sale, in minor units. */
  fixed?: number;
  /** The highest fee for one sale (percentage and fixed fee together), in minor units. */
  max?: number;
  /** VAT on the fee: 15 in Saudi Arabia, 5 in the United Arab Emirates. */
  vatPercent: number;
  /** The percentage that comes back to you on a refund, 0 if nothing does. Without it, fees on refunds are not checked. */
  refundPercent?: number;
}

export type IssueType =
  | 'missing_sale'
  | 'sale_amount'
  | 'unknown_sale'
  | 'missing_refund'
  | 'refund_amount'
  | 'unknown_refund'
  | 'chargeback'
  | 'fee'
  | 'vat'
  | 'line_sum'
  | 'report_total'
  | 'bank_amount';

export interface Issue {
  type: IssueType;
  /** Minor units. Positive: you got this much too little. Negative: you got this much too much. */
  short: number;
  ref?: string;
  id?: string;
  /** The lines of the report that the issue is about. */
  lines: SettlementLine[];
  message: { en: string; ar: string };
}

export interface ReconcileInput {
  report: SettlementReport;
  /** The sales and refunds that you expect in this report. */
  orders: Order[];
  /** Your contract, or a function that gives the rates of a line. Without rates, fees and VAT are not checked. */
  rates?: Rates | ((line: SettlementLine) => Rates | undefined);
  /**
   * The days that the report covers. An order of another day is still compared with the report, but it is not an issue
   * when it is missing there. Every order then needs a `date`.
   */
  period?: Period;
  /** What your bank received, in minor units. */
  received?: number;
  /** Rounding difference that is accepted in the fee and in the VAT of a line, in minor units. Default 1. */
  tolerance?: number;
}

export interface ReconcileResult {
  /** True when there is no issue. */
  ok: boolean;
  currency: string;
  issues: Issue[];
  /** The sum of `short` of all issues: how much is missing in total. */
  short: number;
  totals: {
    sales: number;
    refunds: number;
    chargebacks: number;
    /** Fees and VAT of sales, refunds and chargebacks. Those of other lines are in `others`. */
    fees: number;
    vat: number;
    held: number;
    /** What the other lines add to the payout. Mostly negative. */
    others: number;
    /** The sum of all lines. */
    net: number;
  };
  /** Lines that belong to no order: transfer fees, loan repayments, corrections. They are counted, not checked. */
  others: SettlementLine[];
  /** How many sales and refunds had no rates to check their fee with. */
  feesNotChecked: number;
  /** How many orders are not in the report because they are outside the `period`. They are no issue. */
  outsidePeriod: number;
}
