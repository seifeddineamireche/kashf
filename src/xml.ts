import { KashfError } from './errors.js';

export interface XmlHandler {
  /** `name` is without its namespace prefix. */
  open?(name: string, attributes: Record<string, string>): void;
  close?(name: string): void;
  text?(text: string): void;
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/([^\s<>]+)\s*>|<([^\s/<>!?]+)((?:\s+[^\s=<>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/y;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Reads XML from the first to the last character. This is all that the files in a spreadsheet need. */
export function readXml(file: string, handler: XmlHandler): void {
  const source = file.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const broken = () => new KashfError('the file is damaged or not complete');
  const parents: string[] = [];
  let elements = 0;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const match = TOKEN.exec(source);
    if (!match) throw broken();
    const [, cdata, closed, opened, attributes, selfClosing, text] = match;
    if (cdata !== undefined) handler.text?.(cdata);
    else if (text !== undefined) handler.text?.(decode(text));
    else if (closed !== undefined) {
      if (parents.pop() !== closed) throw broken();
      handler.close?.(local(closed));
    } else if (opened !== undefined) {
      elements++;
      const values: Record<string, string> = {};
      for (const [, name, double, single] of attributes!.matchAll(ATTRIBUTE)) values[local(name!)] = decode(double ?? single ?? '');
      handler.open?.(local(opened), values);
      if (selfClosing) handler.close?.(local(opened));
      else parents.push(opened);
    }
  }
  if (parents.length > 0 || elements === 0) throw broken();
}

function local(name: string): string {
  return name.slice(name.indexOf(':') + 1);
}

function decode(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-fA-F]+)|(\w+));/g, (whole, decimal, hex, name) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = decimal ? Number(decimal) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
