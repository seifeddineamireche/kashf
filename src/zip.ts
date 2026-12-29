import { inflateRawSync } from 'node:zlib';
import { KashfError } from './errors.js';

/** The largest file that is unpacked, so that a small file cannot fill the memory. */
const MAX_SIZE = 200 * 1024 * 1024;

/**
 * Opens a ZIP archive and gives a function that unpacks one file of it, or gives undefined when there is no such file.
 * In Excel files, upper and lower case are the same in a name.
 */
export function openZip(file: Uint8Array): (name: string) => string | undefined {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const broken = () => new KashfError('the file is damaged or not complete');

  // The archive ends with a record of 22 bytes and a comment of up to 65,535 bytes.
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < first) throw broken();

  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new KashfError('the file is too large');

  const entries = new Map<string, { method: number; packed: number; size: number; start: number }>();
  try {
    for (let i = 0; i < count; i++) {
      if (bytes.readUInt32LE(at) !== 0x02014b50) throw broken();
      const nameLength = bytes.readUInt16LE(at + 28);
      const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
      if (entries.has(keyOf(name))) throw broken();
      entries.set(keyOf(name), {
        method: bytes.readUInt16LE(at + 10),
        packed: bytes.readUInt32LE(at + 20),
        size: bytes.readUInt32LE(at + 24),
        start: bytes.readUInt32LE(at + 42)
      });
      at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    }
  } catch {
    throw broken();
  }

  return (name) => {
    const entry = entries.get(keyOf(name));
    if (!entry) return undefined;
    if (entry.size > MAX_SIZE) throw new KashfError('the file is too large');
    let content: Buffer;
    try {
      // The local header repeats the name, and its extra field can have another length.
      const start = entry.start + 30 + bytes.readUInt16LE(entry.start + 26) + bytes.readUInt16LE(entry.start + 28);
      const packed = bytes.subarray(start, start + entry.packed);
      content = entry.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: entry.size || 1 });
    } catch {
      throw broken();
    }
    if (content.length !== entry.size) throw broken();
    return content.toString('utf8');
  };
}

/** Some programs write "xl\\workbook.xml". */
function keyOf(name: string): string {
  return name.replaceAll('\\', '/').toLowerCase();
}

/** Builds a ZIP archive without compression. */
export function createZip(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const content = Buffer.from(text);
    // Both headers share the fields from the version to the length of the extra field.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x0800, 2); // names in UTF-8
    shared.writeUInt16LE(0x0021, 8); // 1 January 1980, so that the same result gives the same file
    shared.writeUInt32LE(crc32(content), 10);
    shared.writeUInt32LE(content.length, 14);
    shared.writeUInt32LE(content.length, 18);
    shared.writeUInt16LE(nameBytes.length, 22);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), shared, nameBytes, content);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), shared, rest, nameBytes);
    offset += 30 + nameBytes.length + content.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, entries, end]);
}

function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
