# Changelog

## 0.1.0 (unreleased)

First version. Not tested with a real merchant's report yet.

- `reconcile()` compares a settlement report with your orders, your rates and your bank transfer.
- `readTabbyRows()` and `readTabbyCsv()` read Tabby's settlement report and its bulk CSV file, in the layouts before and after
  January 2027.
- `readMoyasarSettlement()` reads a settlement and its lines from Moyasar's API.
- `issuesToCsv()`, `expectedFee()`, `parseAmount()`, `formatAmount()` and `parseCsv()`.
- Messages in English and Arabic.
