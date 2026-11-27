"""Read comma-separated files into dictionaries."""
import csv
from pathlib import Path


def parse_csv(path: str, delimiter: str = ",") -> list[dict[str, str]]:
    """Parse a CSV file and return one dict per row, keyed by the header line."""
    with Path(path).open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle, delimiter=delimiter)
        return [dict(row) for row in reader]


def column_totals(rows: list[dict[str, str]], column: str) -> float:
    """Sum a numeric column, skipping blank cells."""
    return sum(float(row[column]) for row in rows if row.get(column))
