import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KashfError, reconcile } from '../src/index.js';
import { issuesToXlsx, readTabbyXlsx, readXlsx } from '../src/xlsx.js';
import { sheetData, xlsx, zip } from './xlsx-file.js';

const only = (file: Buffer) => readXlsx(file)[0]!.rows.map((row) => Array.from(row));

test('reads every kind of cell', () => {
  const file = xlsx(
    {
      Sheet1: [
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1"><v>12.5</v></c></row>',
        '<row r="2"><c r="A2" t="b"><v>1</v></c><c r="B2" t="str"><f>A1&amp;"x"</f><v>a&amp;b</v></c><c r="C2" t="e"><v>#N/A</v></c><c r="D2"><v>-1.5E-2</v></c></row>'
      ].join('')
    },
    ['<t xml:space="preserve"> Order &#x639; &lt;1&gt;</t>', '<r><rPr><b/></rPr><t>bold</t></r><r><t> plain</t></r><rPh sb="0" eb="1"><t>phonetic</t></rPh>']
  );
  assert.deepEqual(only(file), [
    [' Order ع <1>', 'bold plain', 12.5],
    [true, 'a&b', '#N/A', -0.015]
  ]);
});

test('rows and cells that the file leaves out keep their place', () => {
  const file = xlsx({ Sheet1: '<row r="2"><c r="B2"><v>1</v></c><c r="AB2"><v>2</v></c></row><row r="4"><c><v>3</v></c><c r="C4" s="1"/></row>' });
  const [first, second, third, fourth] = readXlsx(file)[0]!.rows;
  assert.deepEqual([first, third], [[], []]);
  assert.equal(second![1], 1);
  assert.equal(second![27], 2);
  assert.equal(second!.length, 28);
  assert.deepEqual(fourth, [3]);
});

test('reads all sheets by name, and XML with prefixes, comments and CDATA', () => {
  assert.deepEqual(readXlsx(xlsx({ 'A &amp; B': '', Two: sheetData([['x', 1]]) })), [{ name: 'A & B', rows: [] }, { name: 'Two', rows: [['x', 1]] }]);
  assert.deepEqual(only(xlsx({ S: "<!-- <row> --><x:row r='1'><x:c r='A1' t='inlineStr'><x:is><x:t><![CDATA[a<b]]></x:t></x:is></x:c></x:row>" })), [['a<b']]);
});

test('a file without compression is read too', () => {
  const type = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const file = zip(
    {
      'xl/workbook.xml': '<workbook><sheets><sheet name="S" r:id="a"/><sheet name="Chart" r:id="b"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="a" Type="${type}/worksheet" Target="s.xml"/><Relationship Id="b" Type="${type}/chartsheet" Target="c.xml"/></Relationships>`,
      'xl/s.xml': `<worksheet><sheetData>${sheetData([['x']])}</sheetData></worksheet>`
    },
    true
  );
  assert.deepEqual(readXlsx(file), [{ name: 'S', rows: [['x']] }]);
});

test('what is not a whole .xlsx file is refused', () => {
  const file = xlsx({ Sheet1: sheetData([['x', 1]]) });
  const refused = (bytes: Uint8Array, message: RegExp) => assert.throws(() => readXlsx(bytes), (error) => error instanceof KashfError && message.test(error.message));
  refused(Buffer.from('order,amount\n1,2\n'), /not an Excel file/);
  refused(new Uint8Array(0), /not an Excel file/);
  refused(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), /old Excel file.*password/);
  refused(zip({ 'word/document.xml': '<document/>' }), /not an Excel file/);
  refused(file.subarray(0, file.length - 30), /damaged or not complete/);
  refused(Buffer.concat([file.subarray(0, 200), file.subarray(260)]), /damaged or not complete/);
  refused(xlsx({ Sheet1: '<row><c t="s"><v>7</v></c></row>' }), /damaged or not complete/);
  refused(xlsx({ Sheet1: '<row><c r="A1"><v>1</v></c' }), /damaged or not complete/);
  refused(xlsx({ Sheet1: '<row r="1"><c r="A1"/>' }), /damaged or not complete/);
  refused(zip({ 'xl/workbook.xml': '', 'xl/_rels/workbook.xml.rels': '' }), /damaged or not complete/);
  refused(zip({ 'xl/workbook.xml': '<workbook/>', 'XL/Workbook.xml': '<workbook/>' }), /damaged or not complete/);
  refused(xlsx({ Sheet1: '<row r="5"/><row r="2"/>' }), /not in order/);
});

test('line ends and characters that Excel escapes', () => {
  const file = xlsx({ S: '<row><c t="s"><v>0</v></c><c t="str"><v>a_x0009_b</v></c><c t="inlineStr"><is><t>_x005F_x000D_</t></is></c></row>' }, ['<t>Order\r\nNumber</t>']);
  assert.deepEqual(only(file), [['Order\nNumber', 'a\tb', '_x000D_']]);
});

test('a file that counts its dates from 1904 says so', () => {
  const pr = '<workbookPr date1904="1"/>';
  assert.deepEqual(readXlsx(xlsx({ S: sheetData([[1]]) }, [], pr)), [{ name: 'S', rows: [[1]], date1904: true }]);
  assert.throws(() => readTabbyXlsx(xlsx({ S: '' }, [], pr)), /dates from 1904/);
});

test('a file that unpacks to more than it says is refused', () => {
  const file = zip({ 'xl/workbook.xml': ' '.repeat(100_000) });
  const at = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  file.writeUInt32LE(10, at + 24);
  assert.throws(() => readXlsx(file), KashfError);
  file.writeUInt32LE(0x7fffffff, at + 24);
  assert.throws(() => readXlsx(file), KashfError);
});

test('takes the sheet of the Tabby report, and a date is the number of a day', () => {
  const header = ['Order Number', 'Sale/Refund Date', 'Store', 'Product Type', 'Type', 'Currency', 'Order Amount', 'Commission Rate', 'Total Fee', 'VAT Amount', 'Transferred amount', 'Transfer Date'];
  const file = xlsx({ Help: sheetData([['How to read this file']]), SR: sheetData([['', 'tabby'], header, [1001, 46327.416666666664, 'S', 'Pay later', 'sale', 'SAR', 100, 3.5, 3.5, 0.53, 95.97, 46329]]) });
  assert.deepEqual(readTabbyXlsx(file), {
    currency: 'SAR',
    lines: [{ ref: '1001', kind: 'sale', type: 'sale', method: 'Pay later', amount: 10000, fee: 350, vat: 53, net: 9597, date: '2026-11-01T10:00:00.000Z', payoutDate: '2026-11-03T00:00:00.000Z' }]
  });
  assert.throws(() => readTabbyXlsx(xlsx({ Other: sheetData([['x']]) })), /not a Tabby settlement report/);
});

test('the Excel file of the issues keeps every character and the decimals of the currency', () => {
  const ref = '<A&B>  "ع" _x0041_ \n=1+1';
  const result = reconcile({ report: { currency: 'KWD', lines: [] }, orders: [{ ref, amount: 1505 }, { id: 'a\u0001\ud800b', amount: 20 }] });
  const file = issuesToXlsx(result);
  const [sheet] = readXlsx(file);
  assert.deepEqual(Array.from(sheet!.rows[1]!.slice(0, 5)), ['Sale is missing', ref, undefined, 1.505, 'KWD']);
  assert.equal(sheet!.rows[2]![2], 'a\ufffd\ufffdb');
  assert.deepEqual(Array.from(sheet!.rows[3]!), ['Total', undefined, undefined, 1.525, 'KWD']);
  assert.match(Buffer.from(file).toString(), /formatCode="0\.000"/);
  assert.doesNotMatch(Buffer.from(file).toString(), /rightToLeft/);
  assert.match(Buffer.from(issuesToXlsx(result, 'ar')).toString(), /rightToLeft="1"/);
});
