import { currencyDecimals } from './money.js';
import type { IssueType, ReconcileResult } from './types.js';
import { createZip } from './zip.js';

const HEADER = {
  en: ['Issue', 'Order', 'Payment ID', 'Too little', 'Currency', 'Explanation'],
  ar: ['الملاحظة', 'رقم الطلب', 'رقم عملية الدفع', 'المبلغ الناقص', 'العملة', 'الشرح']
} as const;

const NAMES: Record<IssueType, { en: string; ar: string }> = {
  missing_sale: { en: 'Sale is missing', ar: 'عملية بيع ناقصة' },
  sale_amount: { en: 'Sale with another amount', ar: 'مبلغ البيع مختلف' },
  unknown_sale: { en: 'Unknown sale', ar: 'عملية بيع غير معروفة' },
  missing_refund: { en: 'Refund is missing', ar: 'مبلغ معاد ناقص' },
  refund_amount: { en: 'Refund with another amount', ar: 'المبلغ المعاد مختلف' },
  unknown_refund: { en: 'Unknown refund', ar: 'مبلغ معاد غير معروف' },
  chargeback: { en: 'Chargeback', ar: 'اعتراض العميل' },
  fee: { en: 'Fee', ar: 'العمولة' },
  vat: { en: 'VAT on the fee', ar: 'الضريبة على العمولة' },
  line_sum: { en: 'Line does not add up', ar: 'خطأ في حساب السطر' },
  report_total: { en: 'Report does not add up', ar: 'خطأ في مجموع التقرير' },
  bank_amount: { en: 'Bank transfer', ar: 'التحويل البنكي' }
};
const TOTAL = { en: 'Total', ar: 'المجموع' } as const;
const WIDTHS = [26, 16, 40, 14, 10, 90];

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const CONTENT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// The numbers of the entries in <cellXfs>.
const BOLD = 1;
const AMOUNT = 2;
const BOLD_AMOUNT = 3;

/** The issues as an Excel file (.xlsx), with a line for the total. In Arabic, the sheet runs from right to left. */
export function issuesToXlsx(result: ReconcileResult, language: 'en' | 'ar' = 'en'): Uint8Array {
  const decimals = currencyDecimals(result.currency);
  const amount = (minor: number) => minor / 10 ** decimals;
  const rows: [value: string | number, style?: number][][] = [
    HEADER[language].map((name) => [name, BOLD]),
    ...result.issues.map((issue): [string | number, number?][] => [
      [NAMES[issue.type][language]],
      [issue.ref ?? ''],
      [issue.id ?? ''],
      [amount(issue.short), AMOUNT],
      [result.currency],
      [issue.message[language]]
    ]),
    [[TOTAL[language], BOLD], [''], [''], [amount(result.short), BOLD_AMOUNT], [result.currency, BOLD]]
  ];
  const cells = rows.map((row, y) => {
    const line = row.map(([value, style = 0], x) => {
      if (value === '') return '';
      const start = `<c r="${'ABCDEF'[x]}${y + 1}" s="${style}"`;
      return typeof value === 'number' ? `${start}><v>${value}</v></c>` : `${start} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
    });
    return `<row r="${y + 1}">${line.join('')}</row>`;
  });
  const direction = language === 'ar' ? ' rightToLeft="1"' : '';

  return createZip({
    '[Content_Types].xml':
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CONTENT}.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="${CONTENT}.styles+xml"/></Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><bookViews><workbookView/></bookViews><sheets><sheet name="kashf" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml':
      `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.${'0'.repeat(decimals)}"/></numFmts>` +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':
      `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView${direction} workbookViewId="0"/></sheetViews>` +
      `<cols>${WIDTHS.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${cells.join('')}</sheetData></worksheet>`
  });
}

function escape(text: string): string {
  return text
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '\ufffd') // not allowed in XML
    .replace(/_(?=x[\da-fA-F]{4}_)/g, '_x005F_')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
