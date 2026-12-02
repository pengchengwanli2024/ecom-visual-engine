"""CSV in/out for SKU cost profiles (bulk fill without eleven clicks per SKU).

Pure parsing and serialisation: the API layer only maps rows onto SKUs and saves
them. Every row is validated with the same rules as the single-SKU save, and a
bad row never blocks the good ones.
"""
from __future__ import annotations

import csv
import io
from typing import Any, Iterable

from app.commerce import operations as ops

HEADER = (
    "sku_code",
    "currency",
    "price",
    *ops.MONEY_FIELDS,
    *ops.RATE_FIELDS,
)
NUMERIC_FIELDS = ("price", *ops.MONEY_FIELDS, *ops.RATE_FIELDS)


class CostCsvError(ValueError):
    pass


def parse_rows(text: str) -> list[dict[str, Any]]:
    """Parse CSV text into per-row results: {line, sku_code, profile|None, error|None}."""
    if not isinstance(text, str) or not text.strip():
        raise CostCsvError("csv_empty")
    reader = csv.DictReader(io.StringIO(text.strip()))
    if reader.fieldnames is None:
        raise CostCsvError("csv_empty")
    fields = [name.strip() for name in reader.fieldnames if name]
    if "sku_code" not in fields:
        raise CostCsvError("csv_missing_sku_code")
    unknown = [name for name in fields if name not in HEADER]
    if unknown:
        raise CostCsvError("csv_unknown_columns: " + ",".join(sorted(unknown)))
    if not any(name in fields for name in NUMERIC_FIELDS + ("currency",)):
        raise CostCsvError("csv_no_cost_columns")

    results: list[dict[str, Any]] = []
    for index, raw in enumerate(reader, start=2):  # line 1 is the header
        sku_code = str(raw.get("sku_code") or "").strip()
        if not sku_code:
            results.append({"line": index, "sku_code": "", "profile": None, "error": "csv_missing_sku_code"})
            continue
        profile: dict[str, Any] = {}
        error: str | None = None
        for field in ("currency", *NUMERIC_FIELDS):
            value = str(raw.get(field) or "").strip()
            if not value:
                continue
            if field == "currency":
                profile[field] = value.upper()
                continue
            try:
                profile[field] = float(value)
            except ValueError:
                error = f"invalid_{field}"
                break
        if error is None:
            try:
                ops.validate_partial(profile)
            except ValueError as exc:
                error = str(exc)
        results.append({
            "line": index,
            "sku_code": sku_code,
            "profile": profile if error is None else None,
            "error": error,
        })
    return results


def to_csv(items: Iterable[dict[str, Any]]) -> str:
    """Serialise SKU cost items (as returned by the list endpoint) to CSV."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(HEADER)
    for item in items:
        profile = item.get("cost_profile") or {}
        row = [item.get("sku_code") or ""]
        for field in HEADER[1:]:
            value = profile.get(field)
            row.append("" if value is None else value)
        writer.writerow(row)
    return buffer.getvalue()
