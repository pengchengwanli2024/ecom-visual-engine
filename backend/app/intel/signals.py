"""Operational signals: pure aggregation over already-normalised rows.

Every function here is deterministic and free of I/O so the numbers presented to
operators can be unit-tested against hand-built fixtures.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

ACTIVE_STATUSES = {"PENDING", "RENDERING", "QA_CHECK", "PAUSED_FOR_APPROVAL"}
RETRYABLE_STATUSES = {"FAILED", "TIMED_OUT"}

# A task waiting this long without progress is treated as stuck rather than busy.
STALL_PENDING_MINUTES = 10
STALL_RENDERING_MINUTES = 5
STALE_FROZEN_HOURS = 24

# Feedback vocabulary used to group "why did it fail" without an LLM call.
FEEDBACK_KEYWORDS = (
    "留白", "安全区", "光影", "构图", "裁切", "文字", "水印", "形态", "几何", "货源图",
)


def aware(value: datetime | None) -> datetime | None:
    """Normalise a timestamp so window maths never mixes naive and aware values."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def minutes_between(start: datetime | None, end: datetime) -> float | None:
    start = aware(start)
    if start is None:
        return None
    return (end - start).total_seconds() / 60.0


def in_window(stamp: datetime | None, now: datetime, window_hours: float) -> bool:
    stamp = aware(stamp)
    if stamp is None:
        return False
    return now - timedelta(hours=window_hours) <= stamp <= now


def _latest(*stamps: datetime | None) -> datetime | None:
    values = [aware(s) for s in stamps if s is not None]
    return max(values) if values else None


def _mean(values: Iterable[float]) -> float | None:
    items = [float(v) for v in values if v is not None]
    if not items:
        return None
    return round(sum(items) / len(items), 4)


def _ratio(part: int, whole: int) -> float | None:
    if whole <= 0:
        return None
    return round(part / whole, 4)


def task_anchor(task: dict[str, Any]) -> datetime | None:
    """The timestamp a task should be counted by.

    Preference order matters: a task that finished is counted by its completion
    time even if it was created long before, and `max()` would wrongly pull an
    old task back into the window through its (newer) created_at.
    """
    for key in ("finished_at", "started_at", "created_at"):
        stamp = aware(task.get(key))
        if stamp is not None:
            return stamp
    return None


def task_ids_by_status(tasks: Iterable[dict[str, Any]], statuses: set[str]) -> list[str]:
    return [str(t["id"]) for t in tasks if str(t.get("status") or "") in statuses]


def _delta(now_value: Any, previous_value: Any) -> dict[str, Any]:
    if now_value is None or previous_value is None:
        return {"now": now_value, "previous": previous_value, "delta": None}
    return {
        "now": now_value,
        "previous": previous_value,
        "delta": round(float(now_value) - float(previous_value), 4),
    }


def build_trend(current: dict[str, Any], previous: dict[str, Any]) -> dict[str, Any]:
    """Compare this window with the one before it.

    Absolute numbers say "4 failures"; the trend says "4 more than yesterday",
    which is the part an operator actually acts on.
    """
    current_throughput = current.get("throughput") or {}
    previous_throughput = previous.get("throughput") or {}
    current_quality = current.get("quality") or {}
    previous_quality = previous.get("quality") or {}
    return {
        "window_hours": current.get("window_hours"),
        "completed": _delta(current_throughput.get("completed"), previous_throughput.get("completed")),
        "failed": _delta(current_throughput.get("failed"), previous_throughput.get("failed")),
        "pass_rate": _delta(current_throughput.get("pass_rate"), previous_throughput.get("pass_rate")),
        "avg_score": _delta(current_quality.get("avg_score"), previous_quality.get("avg_score")),
    }


def build_snapshot(
    *,
    tasks: list[dict[str, Any]],
    skus: list[dict[str, Any]],
    releases: list[dict[str, Any]],
    collections: list[dict[str, Any]],
    now: datetime,
    threshold: float,
    window_hours: float,
) -> dict[str, Any]:
    """Aggregate one workspace into the numbers an operator needs each morning."""
    now = aware(now) or datetime.now(timezone.utc)
    windowed = [t for t in tasks if in_window(task_anchor(t), now, window_hours)]
    completed = [t for t in windowed if t.get("status") == "COMPLETED"]
    failed = [t for t in windowed if str(t.get("status") or "") in RETRYABLE_STATUSES]
    in_flight = [t for t in tasks if str(t.get("status") or "") in ACTIVE_STATUSES]

    completed_scores = [t.get("qa_score") for t in completed if t.get("qa_score") is not None]
    # "低于阈值" 统计窗口内所有打过分的任务（完成的和失败的都算），
    # 否则失败样本的分数会被丢掉，看起来像没发生过质检。
    scored_rows = [t for t in windowed if t.get("qa_score") is not None]
    scored = [float(t["qa_score"]) for t in scored_rows]
    below = [s for s in scored if s < threshold]
    near_miss = [
        float(t["qa_score"]) for t in failed
        if t.get("qa_score") is not None and threshold - 0.3 <= float(t["qa_score"]) < threshold
    ]

    feedback_counts: dict[str, int] = {}
    for task in failed:
        text = str(task.get("qa_feedback") or "")
        for keyword in FEEDBACK_KEYWORDS:
            if keyword in text:
                feedback_counts[keyword] = feedback_counts.get(keyword, 0) + 1
    top_feedback = [
        {"keyword": k, "count": v}
        for k, v in sorted(feedback_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
    ]

    pending = [t for t in tasks if t.get("status") == "PENDING"]
    rendering = [t for t in tasks if t.get("status") == "RENDERING"]
    stalled: list[dict[str, Any]] = []
    for task in pending:
        age = minutes_between(task.get("created_at"), now)
        if age is not None and age > STALL_PENDING_MINUTES:
            stalled.append(task)
    for task in rendering:
        age = minutes_between(task.get("heartbeat_at") or task.get("started_at"), now)
        if age is not None and age > STALL_RENDERING_MINUTES:
            stalled.append(task)
    pending_ages = [a for a in (minutes_between(t.get("created_at"), now) for t in pending) if a is not None]

    status_of = lambda row: str(row.get("status") or "")
    release_counts = {
        "frozen": sum(1 for r in releases if status_of(r) == "FROZEN"),
        "approved": sum(1 for r in releases if status_of(r) == "APPROVED"),
        "confirmed": sum(1 for r in releases if status_of(r) == "CONFIRMED"),
        "simulated": sum(1 for r in releases if status_of(r) == "SIMULATED"),
        "unknown": sum(1 for r in releases if status_of(r) == "UNKNOWN"),
        "rejected": sum(1 for r in releases if status_of(r) == "REJECTED"),
    }
    stale_frozen = [
        r for r in releases
        if status_of(r) == "FROZEN"
        and (minutes_between(_latest(r.get("approved_at"), r.get("updated_at"), r.get("created_at")), now) or 0)
        > STALE_FROZEN_HOURS * 60
    ]
    expired_approved = [
        r for r in releases
        if status_of(r) == "APPROVED"
        and aware(r.get("approval_expires_at")) is not None
        and aware(r.get("approval_expires_at")) <= now
    ]
    release_counts["stale_frozen"] = len(stale_frozen)
    release_counts["expired_approved"] = len(expired_approved)

    collection_counts = {
        "running": sum(1 for c in collections if status_of(c) == "RUNNING"),
        "failed": sum(
            1 for c in collections if status_of(c) in {"FAILED", "TIMED_OUT", "UNKNOWN"}
        ),
        "unknown": sum(1 for c in collections if status_of(c) == "UNKNOWN"),
        "stalled": sum(
            1 for c in collections
            if status_of(c) == "RUNNING"
            and (aware(c.get("lease_expires_at")) is None or aware(c.get("lease_expires_at")) < now)
        ),
    }

    tasks_by_sku: dict[str, int] = {}
    for task in tasks:
        tasks_by_sku[str(task.get("sku_id"))] = tasks_by_sku.get(str(task.get("sku_id")), 0) + 1
    skus_without_source = [
        s for s in skus
        if tasks_by_sku.get(str(s.get("id")), 0) > 0 and not (s.get("source_images") or [])
    ]

    return {
        "generated_at": now.isoformat(),
        "window_hours": window_hours,
        "throughput": {
            "completed": len(completed),
            "failed": len(failed),
            "in_flight": len(in_flight),
            "pass_rate": _ratio(len(completed), len(completed) + len(failed)),
            "avg_score": _mean(completed_scores),
        },
        "quality": {
            "scored": len(scored),
            "below_threshold": len(below),
            "avg_score": _mean(scored),
            "threshold": threshold,
            "near_miss": len(near_miss),
            "top_feedback": top_feedback,
        },
        "queue": {
            "pending": len(pending),
            "rendering": len(rendering),
            "stalled": len(stalled),
            "oldest_pending_minutes": int(max(pending_ages)) if pending_ages else None,
        },
        "release": release_counts,
        "collection": collection_counts,
        "data_gaps": {
            "skus_without_source_images": len(skus_without_source),
            "tasks_without_score": sum(1 for t in completed if t.get("qa_score") is None),
        },
    }
