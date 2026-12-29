"""Checks kashf against openpyxl: kashf reads the files that openpyxl writes, and openpyxl reads the file that kashf writes."""

import subprocess
import tempfile
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook, load_workbook

CLI = Path(__file__).resolve().parent.parent / "dist" / "cli.js"
HEADER = ["Order Number", "Payment ID", "Sale/Refund Date", "Store", "Product Type", "Type", "Currency", "Order Amount",
          "Commission Rate", "Total Fee", "VAT Amount", "Transferred amount", "Transfer Date"]


def transaction(order, kind, amount, fee, vat):
    return [order, f"id-{order}", datetime(2026, 11, 1, 10), "متجر", "Pay later", kind, "SAR", amount, 5, fee, vat,
            round(amount - fee - vat, 2), datetime(2026, 11, 3, 10)]


def save(path, *rows):
    book = Workbook()
    for row in rows:
        book.active.append(row)
    book.save(path)


with tempfile.TemporaryDirectory() as name:
    folder = Path(name)
    save(folder / "report.xlsx", ["", "tabby"], [], HEADER,
         transaction(1001, "sale", 1000, 50, 7.5),
         transaction("1002", "sale", 425.85, 30, 4.5),
         transaction(1001, "partial refund", -200, 0, 0))
    save(folder / "orders.xlsx", ["رقم الطلب", "المبلغ"], [1001, 1000], ["1002", 425.85], [1001, -200], [1003, 75])

    run = subprocess.run(
        ["node", str(CLI), "tabby", "report.xlsx", "--orders", "orders.xlsx", "--order-column", "رقم الطلب",
         "--amount-column", "المبلغ", "--percent", "5", "--vat", "15", "--payout-date", "2026-11-03",
         "--lang", "ar", "--out", "issues.xlsx"],
        cwd=folder, capture_output=True, encoding="utf-8")
    print(run.stdout, run.stderr)
    assert run.returncode == 1, run.returncode

    sheet = load_workbook(folder / "issues.xlsx").active
    assert sheet.sheet_view.rightToLeft
    rows = [list(row)[:5] for row in sheet.iter_rows(values_only=True)]
    assert rows == [
        ["الملاحظة", "رقم الطلب", "رقم عملية الدفع", "المبلغ الناقص", "العملة"],
        ["عملية بيع ناقصة", "1003", None, 75, "SAR"],
        ["العمولة", "1002", "id-1002", 10.02, "SAR"],
        ["المجموع", None, None, 85.02, "SAR"],
    ], rows
    assert sheet["D3"].number_format == "0.00"
    assert sheet["A1"].font.bold
    print("openpyxl and kashf read each other's files")
