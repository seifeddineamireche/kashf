import { KashfError } from './errors.js';
import { readTabbyRows, isTabbyHeader, type TabbyOptions } from './tabby.js';
import type { SettlementReport } from './types.js';
import { readXml } from './xml.js';
import { openZip } from './zip.js';

export { issuesToXlsx } from './xlsx-write.js';

/** A cell of a spreadsheet. A date is the number of days since 30 December 1899, as the file stores it. */
export type XlsxCell = string | number | boolean | undefined;

export interface XlsxSheet {
  name: string;
  /** `rows[0]` is row 1 of the sheet. Rows and cells that the file leaves out are empty. */
  rows: XlsxCell[][];
  /** True when the file counts its dates from 1 January 1904 instead. Old versions of Excel for Mac did this. */
  date1904?: true;
}

/** Reads the values of all sheets of an Excel file (.xlsx). Formulas give the result that is stored in the file. */
export function readXlsx(file: Uint8Array): XlsxSheet[] {
  if (file[0] === 0xd0 && file[1] === 0xcf) {
    throw new KashfError('this is an old Excel file (.xls) or a file with a password: save it as .xlsx without a password');
  }
  if (file[0] !== 0x50 || file[1] !== 0x4b) throw new KashfError('this is not an Excel file (.xlsx)');
  const read = openZip(file);
  const part = (name: string): string => {
    const content = read(name);
    if (content === undefined) throw new KashfError('this is not an Excel file (.xlsx)');
    return content;
  };

  const workbook = targets(read('_rels/.rels'), '').find((target) => target.type.endsWith('/officeDocument'))?.path ?? 'xl/workbook.xml';
  const folder = workbook.slice(0, workbook.lastIndexOf('/') + 1);
  const links = targets(part(`${folder}_rels/${workbook.slice(folder.length)}.rels`), folder);

  const sheets: { name: string; link: string }[] = [];
  let date1904 = false;
  readXml(part(workbook), {
    open(name, attributes) {
      if (name === 'sheet') sheets.push({ name: attributes.name ?? '', link: attributes.id ?? '' });
      if (name === 'workbookPr') date1904 = /^(1|true)$/.test(attributes.date1904 ?? '');
    }
  });

  const shared = links.find((target) => target.type.endsWith('/sharedStrings'));
  const strings = shared ? sharedStrings(part(shared.path)) : [];
  return sheets.flatMap(({ name, link }) => {
    const target = links.find((candidate) => candidate.id === link);
    // A sheet can also be a chart, which has no cells.
    return target?.type.endsWith('/worksheet') ? [{ name, rows: cells(part(target.path), strings), ...(date1904 && { date1904 }) }] : [];
  });
}

/**
 * Reads the settlement report that Tabby sends with every payout, as it is (.xlsx). It takes the first sheet that has the
 * columns of the report.
 */
export function readTabbyXlsx(file: Uint8Array, options: TabbyOptions = {}): SettlementReport {
  const sheets = readXlsx(file);
  const sheet = sheets.find(({ rows }) => rows.some(isTabbyHeader)) ?? sheets[0];
  if (sheet?.date1904) throw new KashfError('the file counts its dates from 1904, which is not supported here: save it as CSV');
  return readTabbyRows(sheet?.rows ?? [], options);
}

function targets(source: string | undefined, folder: string): { id: string; type: string; path: string }[] {
  const found: { id: string; type: string; path: string }[] = [];
  if (source === undefined) return found;
  readXml(source, {
    open(name, { Id = '', Type = '', Target = '' }) {
      if (name !== 'Relationship') return;
      try {
        // "/xl/a.xml" starts at the root of the archive, "a.xml" and "../a.xml" at the folder of the file.
        found.push({ id: Id, type: Type, path: decodeURIComponent(new URL(Target, `file:///${folder}`).pathname.slice(1)) });
      } catch {
        // Not an address of a file in the archive.
      }
    }
  });
  return found;
}

function sharedStrings(source: string): string[] {
  const strings: string[] = [];
  let inText = false;
  let phonetic = false;
  readXml(source, {
    open(name) {
      if (name === 'si') strings.push('');
      if (name === 'rPh') phonetic = true;
      if (name === 't') inText = !phonetic;
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 't') inText = false;
    },
    text(text) {
      if (inText) strings[strings.length - 1] += text;
    }
  });
  return strings.map(unescape);
}

/** Excel writes a character that XML does not allow as "_x000D_". */
function unescape(text: string): string {
  return text.replace(/_x([\da-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function cells(source: string, strings: readonly string[]): XlsxCell[][] {
  const rows: XlsxCell[][] = [];
  let row: XlsxCell[] = [];
  let column = -1;
  let type = 'n';
  let value: string | undefined;
  let inValue = false;
  let phonetic = false;
  readXml(source, {
    open(name, attributes) {
      if (name === 'row') {
        const number = attributes.r === undefined ? rows.length + 1 : Number(attributes.r);
        if (!(number > rows.length && number <= 1_048_576)) throw new KashfError('the rows of the Excel file are not in order');
        while (rows.length < number - 1) rows.push([]);
        row = [];
        rows.push(row);
        column = -1;
      } else if (name === 'c') {
        column = attributes.r === undefined ? column + 1 : columnOf(attributes.r);
        type = attributes.t ?? 'n';
        value = undefined;
      } else if (name === 'rPh') phonetic = true;
      else if (name === 'v' || (name === 't' && !phonetic)) {
        inValue = true;
        value ??= '';
      }
    },
    close(name) {
      if (name === 'v' || name === 't') inValue = false;
      else if (name === 'rPh') phonetic = false;
      else if (name === 'c' && value !== undefined) row[column] = cell(type, value, strings);
    },
    text(text) {
      if (inValue) value += text;
    }
  });
  return rows;
}

function cell(type: string, value: string, strings: readonly string[]): XlsxCell {
  if (type === 's') {
    const text = strings[Number(value)];
    if (text === undefined) throw new KashfError('the file is damaged or not complete');
    return text;
  }
  if (type === 'b') return value === '1';
  if (type === 'str' || type === 'inlineStr') return unescape(value);
  if (type !== 'n') return value;
  return value.trim() === '' ? undefined : Number(value);
}

/** "AB12" is in column 27, counted from 0. */
function columnOf(reference: string): number {
  let column = 0;
  for (const letter of /^[A-Z]{1,3}(?=\d)/.exec(reference)?.[0] ?? '') column = column * 26 + letter.charCodeAt(0) - 64;
  if (column === 0) throw new KashfError(`the Excel file has a cell with the name ${JSON.stringify(reference)}`);
  return column - 1;
}
