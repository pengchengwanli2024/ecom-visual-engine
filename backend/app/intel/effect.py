"""Did the advice actually help?

Every `apply` writes an audit row listing the tasks it retried. This module uses
the recorded results of those attempts to calculate recovery rates per suggestion
and per rule.

Pure functions only: the adapter in `collect` feeds them rows.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

RECOVERED = "recovered"
FAILED = "failed"
IN_FLIGHT = "in_flight"
UNKNOWN = "unknown"

ACTIVE_STATUSES = {"PENDING", "RENDERING", "QA_CHECK", "PAUSED_FOR_APPROVAL"}
FAILED_STATUSES = {"FAILED", "TIMED_OUT"}


def classify(task: dict[str, Any] | None, threshold: float) -> str:
    """Classify one retry attempt against its own acceptance threshold."""
    if task is None:
        return UNKNOWN
    if collection_status := task.get("collection_status"):
        if collection_status == "SUCCEEDED" and task.get("snapshot_id"):
            return RECOVERED
        if collection_status == "FAILED":
            return FAILED
        if collection_status in {"QUEUED", "RUNNING"}:
            return IN_FLIGHT
        return UNKNOWN
    status = str(task.get("status") or "")
    score = task.get("qa_score")
    if status == "COMPLETED":
        if score is None:
            return UNKNOWN
        return RECOVERED if float(score) >= task.get("qa_threshold", threshold) else FAILED
    if status in FAILED_STATUSES or status == "CANCELLED":
        return FAILED
    if status in ACTIVE_STATUSES:
        return IN_FLIGHT
    return UNKNOWN


def _rate(recovered: int, judged: int) -> float | None:
    if judged <= 0:
        return None
    return round(recovered / judged, 4)


def _empty_bucket() -> dict[str, int]:
    return {RECOVERED: 0, FAILED: 0, IN_FLIGHT: 0, UNKNOWN: 0, "tasks": 0}


def _finish(bucket: dict[str, int]) -> dict[str, Any]:
    judged = bucket[RECOVERED] + bucket[FAILED]
    return {**bucket, "recovery_rate": _rate(bucket[RECOVERED], judged)}


def rule_stats(report: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Project an effect report onto the shape the advisor expects."""
    stats: dict[str, dict[str, Any]] = {}
    for rule, bucket in (report or {}).get("by_rule", {}).items():
        stats[str(rule)] = {
            "applies": int(bucket.get("judged_applies", bucket.get("applies")) or 0),
            "recovered": int(bucket.get("recovered") or 0),
            "failed": int(bucket.get("failed") or 0),
            "recovery_rate": bucket.get("recovery_rate"),
        }
    return stats


def summarize_effect(
    applies: list[dict[str, Any]],
    tasks_by_id: dict[str, dict[str, Any]],
    *,
    threshold: float,
    days: int,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    totals = _empty_bucket()
    by_rule: dict[str, dict[str, int]] = {}
    rows: list[dict[str, Any]] = []

    for apply_row in applies:
        task_ids = [str(tid) for tid in (apply_row.get("task_ids") or [])]
        bucket = _empty_bucket()
        for task_id in task_ids:
            outcome = classify(tasks_by_id.get(task_id), threshold)
            bucket[outcome] += 1
            bucket["tasks"] += 1
            totals[outcome] += 1
            totals["tasks"] += 1
        rule = str(apply_row.get("rule") or "unknown")
        rule_bucket = by_rule.setdefault(rule, _empty_bucket())
        for key, value in bucket.items():
            rule_bucket[key] = rule_bucket.get(key, 0) + value
        rows.append({
            "id": apply_row.get("id"),
            "suggestion_id": apply_row.get("suggestion_id"),
            "rule": rule,
            "applied_at": apply_row.get("applied_at"),
            **_finish(bucket),
        })

    return {
        "generated_at": now.isoformat(),
        "window_days": days,
        "threshold": threshold,
        "totals": {**_finish(totals), "applies": len(rows)},
        "by_rule": {
            rule: {
                **_finish(bucket),
                "applies": sum(1 for row in rows if row["rule"] == rule),
                "judged_applies": sum(
                    1 for row in rows if row["rule"] == rule and row["recovery_rate"] is not None
                ),
            }
            for rule, bucket in sorted(by_rule.items())
        },
        "applies": rows,
    }
