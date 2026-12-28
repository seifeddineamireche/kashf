import { csvField } from './csv.js';
import { formatAmount } from './money.js';
import type { ReconcileResult } from './types.js';

/** The issues as CSV, to open in a spreadsheet or to send to the provider. */
export function issuesToCsv(result: ReconcileResult, language: 'en' | 'ar' = 'en'): string {
  const rows = result.issues.map((issue) => [
    issue.type,
    csvField(issue.ref ?? ''),
    csvField(issue.id ?? ''),
    formatAmount(issue.short, result.currency),
    result.currency,
    csvField(issue.message[language])
  ]);
  return [['issue', 'order', 'payment_id', 'short', 'currency', 'message'], ...rows].map((row) => `${row.join(',')}\r\n`).join('');
}
