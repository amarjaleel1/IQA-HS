"""Read tab-separated exports from the analytics tool."""
import csv


def read_tsv(path: str) -> list[list[str]]:
    """Return the rows of a TSV file as lists of strings (tab delimiter, no header handling)."""
    with open(path, newline="", encoding="utf-8") as handle:
        return [row for row in csv.reader(handle, delimiter="\t")]
