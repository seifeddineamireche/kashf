# Changelog

## 0.2.0 (not released yet)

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
