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
AMOUNT_FIELDS = ("price", *ops.MONEY_FIELDS)


class CostCsvError(ValueError):
    pass


def _neutralize_csv_cell(value: Any) -> Any:
    """防表格软件把导出字段当公式执行（CSV Formula Injection）。"""
    if isinstance(value, str) and value and value[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


def parse_rows(text: str) -> list[dict[str, Any]]:
    """Parse CSV text into per-row results: {line, sku_code, profile|None, error|None}."""
    if not isinstance(text, str):
        raise CostCsvError("csv_empty")
    cleaned = text.lstrip("\ufeff").strip()
    if not cleaned:
        raise CostCsvError("csv_empty")
    reader = csv.DictReader(io.StringIO(cleaned))
    if reader.fieldnames is None:
        raise CostCsvError("csv_empty")
    normalized_headers = [name.lstrip("\ufeff").strip() if isinstance(name, str) else "" for name in reader.fieldnames]
    reader.fieldnames = normalized_headers
    fields = [name for name in normalized_headers if name]
    if "sku_code" not in fields:
        raise CostCsvError("csv_missing_sku_code")
    if len(fields) != len(set(fields)):
        raise CostCsvError("csv_duplicate_columns")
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


def merge_profile(existing: dict[str, Any] | None, updates: dict[str, Any]) -> dict[str, Any]:
    """Apply supplied cells while guarding against mixing currency denominations."""
    current = {key: value for key, value in (existing or {}).items() if value is not None}
    if current.get("currency") and "currency" in updates and current["currency"] != updates["currency"]:
        if any(field in current and field not in updates for field in AMOUNT_FIELDS):
            raise CostCsvError("csv_currency_change_requires_amounts")
    merged = {**current, **updates}
    ops.validate_partial(merged)
    return merged


def to_csv(items: Iterable[dict[str, Any]]) -> str:
    """Serialise SKU cost items (as returned by the list endpoint) to CSV."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(HEADER)
    for item in items:
        profile = item.get("cost_profile") or {}
        row = [_neutralize_csv_cell(item.get("sku_code") or "")]
        for field in HEADER[1:]:
            value = profile.get(field)
            row.append("" if value is None else _neutralize_csv_cell(value))
        writer.writerow(row)
    return buffer.getvalue()
