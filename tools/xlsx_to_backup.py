"""Turn an Appointments Tracker workbook into a backup file the site can import.

Usage:  python tools/xlsx_to_backup.py "Workbook.xlsx" [out.json]

Reads the Targets tab and every month tab (any sheet with "Day"/"Date" headers
in row 8). Formula columns (EA total, Total on the day) are not stored - the
site works them out. To load the result, choose the site in the site list, then
use Data -> Import backup. Writes next to the workbook unless told otherwise.
"""
import datetime as dt
import json
import sys
from pathlib import Path

import openpyxl

# Targets tab: row -> key used by the site
TARGET_ROWS = {
    4: "sdaF2F", 5: "sda48", 6: "eaPerDay", 7: "eaTue", 8: "routineDays",
    9: "apptsMon", 10: "apptsOther", 11: "amberBand", 12: "respHub",
    13: "totalMon", 14: "totalOther",
}
# Month tab: column -> field
COLS = {3: "appts", 4: "sda", 5: "ea", 6: "resp", 9: "gp", 10: "locum", 11: "anp", 12: "routine", 13: "klinik"}


def iso(v):
    return v.date().isoformat() if isinstance(v, dt.datetime) else v.isoformat()


def main(path, out=None):
    wb = openpyxl.load_workbook(path)
    targets = {key: wb["Targets"].cell(r, 3).value for r, key in TARGET_ROWS.items()}
    days, notes = {}, {}

    for ws in wb.worksheets:
        if ws.cell(8, 1).value != "Day" or ws.cell(8, 2).value != "Date":
            continue
        for r in range(9, ws.max_row + 1):
            date = ws.cell(r, 2).value
            if not isinstance(date, (dt.date, dt.datetime)):
                # first non-date row after the data is the month summary;
                # any free text below it is a note for the month
                text = ws.cell(r, 1).value
                if isinstance(text, str) and len(text) > 40 and days:
                    notes[max(days)[:7]] = text
                continue
            entry = {}
            c = ws.cell(r, 3).value
            if isinstance(c, str):
                entry["closed"] = c
            for col, field in COLS.items():
                v = ws.cell(r, col).value
                if isinstance(v, (int, float)):
                    entry[field] = v
                elif isinstance(v, (dt.date, dt.datetime)):
                    entry[field] = iso(v)
            cell = ws.cell(r, 3)
            if not isinstance(c, str) and cell.font is not None and cell.font.i:
                entry["estimated"] = True
            days[iso(date)] = entry

    backup = {"targets": targets, "days": dict(sorted(days.items())), "notes": notes}
    target = Path(out) if out else Path(path).with_name(Path(path).stem + "-backup.json")
    target.write_text(json.dumps(backup, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {target} - {len(days)} days, {len(notes)} notes")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(*sys.argv[1:3])
