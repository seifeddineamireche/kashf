# kashf

[![CI](https://github.com/seifeddineamireche/kashf/actions/workflows/ci.yml/badge.svg)](https://github.com/seifeddineamireche/kashf/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@seifeddineamireche/kashf)](https://www.npmjs.com/package/@seifeddineamireche/kashf)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[دليل بالعربية لأصحاب المتاجر](README.ar.md)

kashf checks what a payment provider paid you against your own orders. It is a command for the terminal and a TypeScript
library, with zero runtime dependencies. It knows the settlement reports of **Tabby** and **Moyasar**, and it reads the
Excel or CSV report of any other provider when you say what its columns are called.

It finds:

- sales that are missing from the report, or paid with another amount;
- refunds that you did not make, or that were deducted twice;
- fees above your contract, and VAT that does not fit the fee;
- lines and totals that do not add up;
- a bank transfer that is smaller than the report says.

> **Unofficial.** kashf is not made, endorsed or supported by Tabby or Moyasar. The readers were written from their public
> documentation and tested with the sample figures in it. They have **not yet been tested with a real merchant's report**
> (see [Limits](#limits)). An issue is a reason to ask your provider, not a proof.

كشف: مكتبة TypeScript مفتوحة المصدر وبدون اعتماديات، تقارن ما دفعته لك بوابة الدفع (تابي، ميسر أو غيرهما) مع طلباتك:
مبيعات ناقصة، مبالغ معادة خُصمت مرتين، عمولة أعلى من عقدك، ضريبة خاطئة، أو تحويل بنكي أقل من التقرير. كل ملاحظة مكتوبة
بالعربية والإنجليزية. المكتبة غير رسمية وغير تابعة لأي بوابة دفع.

## Install

```sh
npm install @seifeddineamireche/kashf
```

Node.js 20 or later. ESM only.

## The command

New in 0.2.0. It compares the Excel file that Tabby sends with a payout with a list of your orders:

```sh
npx @seifeddineamireche/kashf tabby report.xlsx --orders orders.csv --percent 5 --vat 15 --received 1416.02
```

```text
Sales: 1735.85 SAR
Refunds: -200.00 SAR
Fees: -95.50 SAR
VAT on the fees: -14.33 SAR
Payout in the report: 1426.02 SAR
Received in the bank: 1416.02 SAR

3 issues:
- Order 1004: the sale of 75.00 SAR is not in the report.
- Order 1002: the fee is 30.00 SAR, your rates give 21.29 SAR. With VAT the difference is 10.02 SAR.
- The report says 1426.02 SAR, your bank received 1416.02 SAR.

In total you got 95.02 SAR too little.

The fees on refunds were not checked. Give the part that comes back with --refund-percent.
```

The orders are a CSV or Excel file with a column `order` and a column `amount`. A refund is a negative amount, or stands in a
third column `refund`:

```csv
order,amount,refund
1001,1000.00,200.00
1002,425.85,
```

If your columns have other names, give them with `--order-column`, `--amount-column`, `--refund-column` and `--id-column`.

| Option | Meaning |
| --- | --- |
| `--percent`, `--fixed`, `--max`, `--vat`, `--refund-percent` | Your contract. Without it, the fees are not checked |
| `--received` | What arrived in your bank |
| `--payout-date 2026-11-03` | Only this payout, for the CSV file of **Generate report**, which holds many |
| `--currency SAR` | Only this currency |
| `--from 2026-11-01 --to 2026-11-07` | The days that the report covers, if your file has more orders. See below |
| `--decimal-comma orders` | The amounts in your orders are written `1.200,50` or `1 200,50`, as in French spreadsheets |
| `--orders-sheet Orders` | The sheet with your orders, if the Excel file has several |
| `--lang ar` | The result in Arabic |
| `--out issues.xlsx` | Writes the issues to a new Excel or CSV file. A file that exists is never replaced |
| `--json` | Prints the whole result for another program |

Your file may have the orders of a whole month, and the report only those of a week. With `--from` and `--to`, an order of
another day is no issue when the report does not have it, but it is still compared when the report does. The day stands in a
column `date`, or in the one that you name with `--date-column "Created at"`. kashf reads `2026-11-03`, `3 Nov 2026`,
`November 3, 2026` and `03/11/2026`, with or without a time. When no date of the file shows whether the day or the month
comes first, add `--date-order dmy` or `--date-order mdy`.

The exit code is 0 when nothing is wrong, 1 when there are issues and 2 when something cannot be read. Your files stay on your
computer: the command uses no network.

### The report of any other provider

New in 0.3.0. `kashf report` reads the Excel or CSV file of any provider. Say with `--map` what its columns are called, and
with `--kind` what the words for a sale and a refund are. For this file:

```csv
Order No,Status,Gross,MDR,Net Payable
1001,Settled,"1,000.00",28.75,971.25
1002,Settled,425.85,34.50,391.35
1001,Returned,200.00,0.00,200.00
Transfer fee,,,5.75,-5.75
Total,,,,1156.85
```

the command is (in one line):

```sh
npx @seifeddineamireche/kashf report payout.csv --orders orders.csv --currency SAR --map "order=Order No" --map "type=Status" --map "amount=Gross" --map "fee=MDR" --map "net=Net Payable" --kind "sale=Settled" --kind "refund=Returned" --fee-includes-vat --percent 2.5 --vat 15
```

| Column | Meaning |
| --- | --- |
| `order`, `id` | Your order number, or the provider's payment ID. One of them is needed |
| `amount` | What the customer paid or got back. Needed |
| `fee`, `net` | The fee, and what the line adds to the payout. One of them is needed, both are better |
| `vat` | The VAT on the fee. If the fee includes it, add `--fee-includes-vat` |
| `held` | What the provider keeps for now |
| `type` | Sale or refund. Without it, a negative amount is a refund |
| `currency` | With it, only the lines in `--currency` are read |

- A column that is already called like this needs no `--map`. `--map "type="` leaves a column out.
- If the amounts are in halalas or fils (19900 for 199.00), add `--minor-units`.
- If the amounts are written `1.200,50`, add `--decimal-comma report`, or `both` if your orders are too.
- If the Excel file has several sheets, choose one with `--report-sheet`.
- Signs are understood: a fee written as -3.50, or a refund written without a minus, as in the example.
- When something is not clear, such as a word in the type column that kashf does not know, it stops and says so.
- All other options of the table above work here too, except `--payout-date`: give a report of one payout.

## The library

```ts
import { reconcile } from '@seifeddineamireche/kashf';

const result = reconcile({
  // Your own records, in halalas: a sale is positive, a refund negative.
  orders: [
    { ref: '1001', amount: 100000 },
    { ref: '1002', amount: 60000 }
  ],
  // What the provider says. The readers below build this for you.
  report: {
    currency: 'SAR',
    lines: [{ ref: '1001', amount: 100000, fee: 7650, vat: 1148, net: 91202 }]
  },
  // Your contract: 5.99% + 1.50 SAR, and 15% VAT on the fee.
  rates: { percent: 5.99, fixed: 150, vatPercent: 15 },
  // What arrived in the bank.
  received: 86202
});

for (const issue of result.issues) console.log(issue.message.en);
```

```text
Order 1002: the sale of 600.00 SAR is not in the report.
Order 1001: the fee is 76.50 SAR, your rates give 61.40 SAR. With VAT the difference is 17.37 SAR.
The report says 912.02 SAR, your bank received 862.02 SAR.
```

`issue.message.ar` has the same text in Arabic:

```text
الطلب 1002: عملية بيع بمبلغ 600.00 SAR غير موجودة في التقرير.
الطلب 1001: العمولة 76.50 SAR، وحسب عقدك 61.40 SAR. الفرق مع الضريبة 17.37 SAR.
التقرير يقول 912.02 SAR، ووصل إلى البنك 862.02 SAR.
```

## Tabby

Tabby sends an Excel file with every payout:

```ts
import { readFileSync } from 'node:fs';
import { reconcile } from '@seifeddineamireche/kashf';
import { issuesToXlsx, readTabbyXlsx } from '@seifeddineamireche/kashf/xlsx';

const report = readTabbyXlsx(readFileSync('report.xlsx'));
const result = reconcile({ report, orders, rates, received });
const file = issuesToXlsx(result, 'ar'); // the issues as an Excel file
```

The functions for Excel files are in `/xlsx`, because they need Node.js. If you open the file with another library, or in a
browser, pass the rows of the sheet to `readTabbyRows(rows)` as arrays of cells.

- Both layouts are read: the one before January 2027 and the one after it, with **Payment ID** and **Store**. Columns are
  found by name. The variants for a reserve period and for a single store are read as well.
- The payout fee, Tabby Capital and the other rows below the transactions are in `result.others`.
- `total` is the total that the report states, so a row that kashf does not read correctly shows up as `report_total`.
- Tabby keeps a part of the commission on a refund. Put the part that comes back in `refundPercent`: with a commission of
  3.5% of which 1% is not refundable, that is `2.5`.

`readTabbyCsv(text)` reads the CSV file of **Generate report** in Tabby's dashboard. It can hold many payouts, so choose one
with `payoutDate` before you compare it with a bank transfer. Tabby does not say whether the payout fee is in this file: if it
is not, `bank_amount` shows it.

## Moyasar

```ts
import { readMoyasarSettlement, reconcile } from '@seifeddineamireche/kashf';

// settlement: one entry of GET /settlements
// lines: the entries of GET /settlements/:id/lines, of all pages
const report = readMoyasarSettlement(settlement, lines, { orderKey: 'cart_id' });

const result = reconcile({
  report,
  orders,
  received,
  // A settlement can mix cards with different rates.
  rates: (line) => (line.method === 'mada' ? { percent: 1, vatPercent: 15 } : { percent: 2.5, fixed: 100, vatPercent: 15 })
});
```

- `orderKey` is the metadata key where you stored your order number. Without it, give your orders the payment `id`.
- `line.method` is the card scheme, and `line.raw` the line as Moyasar sent it, for example to look at the issuer's country.
- kashf does not call the API: you fetch the data with your secret key, and kashf never sees the key.

The rates above are examples. kashf contains no rates of any provider: they are in your contract.

## Other providers

`readReportCsv()` and `readReportRows()` read the report of any provider, as `kashf report` does:

```ts
import { readReportCsv } from '@seifeddineamireche/kashf';

const report = readReportCsv(text, 'SAR', {
  columns: { ref: 'Order No', type: 'Status', amount: 'Gross', fee: 'MDR', net: 'Net Payable' },
  kinds: { Settled: 'sale', Returned: 'refund' },
  feeIncludesVat: 15 // the fee includes 15% VAT
});
```

For an Excel file, pass the rows of `readXlsx()` from `/xlsx` to `readReportRows()`. The columns are `ref`, `id`, `amount`,
`fee`, `vat`, `net`, `held`, `type` and `currency`. `minorUnits: true` is for amounts in halalas or fils.

If your data comes from an API, build the report yourself. Each line needs `amount`, `fee`, `vat` and `net` in minor units, and a `ref` or an `id`:

```ts
const report = {
  currency: 'AED',
  lines: rows.map((row) => ({
    ref: row.order,
    amount: parseAmount(row.gross, 'AED'), // negative for a refund
    fee: parseAmount(row.fee, 'AED'),      // without VAT, positive when it is taken from you
    vat: parseAmount(row.vat, 'AED'),
    net: parseAmount(row.net, 'AED')
  }))
};
```

`kind` is `sale`, `refund`, `chargeback` or `other`. Without it, the sign of `amount` decides between a sale and a refund.
Use `other` for what belongs to no order, such as a transfer fee.

## The result

| Field | Meaning |
| --- | --- |
| `ok` | `true` when there is no issue |
| `issues` | Each with `type`, `short`, `ref`, `id`, `lines` and `message` |
| `short` | The sum of all issues: what you should have received minus what you received |
| `totals` | Sales, refunds, chargebacks, fees, VAT, held, others and net |
| `others` | Lines that belong to no order. They are counted, but not checked |
| `feesNotChecked` | How many sales and refunds had no rate to check the fee with |
| `outsidePeriod` | How many orders are not in the report because they are outside the `period` |

`short` is positive when you got too little and negative when you got too much. Money is never counted twice: a fee that is
too high is one issue that includes the VAT on the difference, and the bank transfer is compared with the report.

| Issue | Meaning |
| --- | --- |
| `missing_sale`, `missing_refund` | In your orders, not in the report. It may come with the next payout |
| `unknown_sale`, `unknown_refund` | In the report, not in your orders |
| `sale_amount`, `refund_amount` | In both, with another total. A refund that was deducted twice is here |
| `chargeback` | A chargeback was deducted, or paid back (negative) |
| `fee`, `vat` | Not what your rates give |
| `line_sum` | Amount minus fee, VAT and held is not the net of the line |
| `report_total` | The lines do not add up to the total of the report |
| `bank_amount` | The bank received another amount than the report says |

`issuesToCsv(result)` or `issuesToCsv(result, 'ar')` gives the issues as CSV, for a spreadsheet or for the provider.
`issuesToXlsx()` from `/xlsx` gives them as an Excel file.

### Reading your orders

`readOrdersCsv(text, currency, columns)` reads them from a CSV file, and `readOrderRows(rows, currency, columns)` from the rows
of a spreadsheet, for example those of `readXlsx()`. `columns` has the names of your columns if they are not `order`, `amount`,
`refund` and `payment_id`. When an order has several products, and so several rows, the amount may stand in the first row only.
A row that starts with "Total" is skipped.

### How orders are matched

By payment `id` when both sides have one, otherwise by `ref`. All sales of an order are added up, and so are its refunds, so
an order that was captured in two parts is not an issue. Give the orders of the period that the report covers: an order that
is not due yet is listed as `missing_sale`. Or give all of them with their `date`, and the `period`:

```ts
const orders = readOrdersCsv(text, 'SAR', { date: 'Created at' });
reconcile({ report, orders, period: { from: '2026-11-01', to: '2026-11-07' } });
```

An order of another day is then compared when the report has it, and is no issue when it does not.

### Rounding

Fees and VAT are rounded half up to one minor unit. A difference of one minor unit per line is accepted, because providers
round in different steps. Change it with `tolerance`.

## Amounts

Every amount is an **integer in the currency's minor unit**: `19900` is 199.00 SAR, and `1500` is 1.500 KWD. `parseAmount()`
and `formatAmount()` convert to and from text. A currency that is not in `CURRENCY_DECIMALS` is refused.

## Errors

kashf throws a `KashfError` when it cannot read the input: a missing column, an amount with too many decimals, a line type it
does not know. The message names the row or the field. It does not guess and does not skip lines silently.

## Limits

- Not yet tested with a real report of a merchant. If yours is read wrongly, please open an issue, **without real customer
  data**.
- Excel files: only the values are read, as they are stored in the file. Old files (.xls) and files with a password are
  refused.
- The command `kashf tabby` knows Tabby's columns. For Moyasar, use the library, or `kashf report` with the names of the columns.
- One currency per report. Moyasar settlements that convert a currency are refused.
- The documentation of the CSV file that Moyasar sends by email does not say in which unit the amounts are, and Tamara does not
  document the columns of its report publicly. So kashf has no reader of its own for them: use `kashf report`, and look at the
  file to see whether it needs `--minor-units`.
- On a refund, only a percentage that comes back can be checked. If your contract also returns the fixed fee, or if the
  provider charges for a refund, leave `refundPercent` out.
- Accounting entries and VAT returns are not part of kashf.

## Development

```sh
npm ci
npm run typecheck
npm test
```

One of the tests builds 3000 random reports with known mistakes and checks that kashf finds each of them, once, and nothing
else. Another one writes 3000 random payouts in many layouts, and checks that `readReportCsv()` reads the same lines from all. No test uses the network. On GitHub, the Excel files are also checked against `openpyxl`, in both directions.

## License

[MIT](LICENSE)
