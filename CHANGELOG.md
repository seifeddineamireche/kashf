# Changelog

## Unreleased

- A file of orders with two columns of the same name is refused, as a report already was. Before, the first one was used.
- A row with the sums at the end of the orders is skipped. Before, it was reported as a sale that is missing in the report.
- Amounts with Arabic or Persian digits are read, such as `١٬٢٠٠٫٥٠`.
- Negative amounts are also read when they are written `(50.00)` or `50.00-`.
- An amount in the orders or in the report of any provider may have the sign of its currency beside it, such as `ر.س`, `SR` or
  `د.إ`. Before, only the code was read, such as `SAR`.
- New option `--decimal-comma` for files whose amounts are written `1.200,50` or `1 200,50`. In the library, it is `decimalComma`.
- New options `--orders-sheet` and `--report-sheet` choose a sheet of an Excel file that has several.
- New options `--from` and `--to` for a file with more orders than the report covers: an order of another day is no issue when
  the report does not have it. `--date-column` names the column with the day. In the library, it is `period`, and `date` of an
  order.

## 0.3.0

- New command `kashf report <report> --orders <file> --currency <code>`: reads the Excel or CSV report of any provider. `--map`
  gives the names of the columns, and `--kind` the words for a sale and a refund.
- `readReportCsv()` and `readReportRows()` do the same in the library.
- An amount in your orders may have the code of the currency beside it, such as `SAR 100.00`.
- When a CSV file of orders has other names of columns, the message now names them also when semicolons or tabs separate them.

## 0.2.0

- New command `kashf tabby <report> --orders <file>`: compares Tabby's report with your orders, without writing code. It prints
  the result in English or Arabic, and writes the issues to an Excel or CSV file.
- New entry `@seifeddineamireche/kashf/xlsx`: `readTabbyXlsx()`, `readXlsx()` and `issuesToXlsx()`, without another package.
- `readOrdersCsv()` and `readOrderRows()` read your orders.
- `parseCsv()` takes another separator, such as `;`.
- A guide in Arabic for shop owners.

## 0.1.0

First release. Not tested with a real merchant's report yet.

- `reconcile()` compares a settlement report with your orders, your rates and your bank transfer.
- `readTabbyRows()` and `readTabbyCsv()` read Tabby's settlement report and its bulk CSV file, in the layouts before and after
  January 2027.
- `readMoyasarSettlement()` reads a settlement and its lines from Moyasar's API.
- `issuesToCsv()`, `expectedFee()`, `parseAmount()`, `formatAmount()` and `parseCsv()`.
- Messages in English and Arabic.
