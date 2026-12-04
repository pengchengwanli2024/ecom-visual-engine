"""Markdown brief: the trend line must be readable and never invent numbers."""
from app.intel.brief import render_markdown

BASE = {
    "generated_at": "2026-12-01T08:00:00+00:00",
    "window_hours": 24,
    "workspace_id": "workspace_default",
    "throughput": {"completed": 3, "failed": 1, "in_flight": 0, "pass_rate": 0.75, "avg_score": 8.4},
    "quality": {"scored": 3, "below_threshold": 1, "avg_score": 8.4, "threshold": 7.5,
                "near_miss": 1, "top_feedback": []},
    "queue": {"pending": 0, "rendering": 0, "stalled": 0, "oldest_pending_minutes": None},
    "release": {"frozen": 0, "stale_frozen": 0, "unknown": 0, "rejected": 0},
    "collection": {"running": 0, "failed": 0, "stalled": 0},
    "data_gaps": {"skus_without_source_images": 0, "tasks_without_score": 0},
    "suggestions": [],
}


def test_trend_line_shows_signed_deltas():
    brief = dict(BASE)
    brief["trend"] = {
        "window_hours": 24,
        "completed": {"now": 3, "previous": 1, "delta": 2.0},
        "failed": {"now": 1, "previous": 2, "delta": -1.0},
        "pass_rate": {"now": 0.75, "previous": 0.6, "delta": 0.15},
        "avg_score": {"now": 8.4, "previous": 8.0, "delta": 0.4},
    }
    text = render_markdown(brief)
    assert "较前 24 小时：完成 +2 · 失败 -1 · 通过率 +15.0pp" in text


def test_trend_line_marks_unavailable_comparison():
    brief = dict(BASE)
    brief["trend"] = {
        "window_hours": 24,
        "completed": {"now": 3, "previous": 0, "delta": None},
        "failed": {"now": 1, "previous": 0, "delta": None},
        "pass_rate": {"now": 0.75, "previous": None, "delta": None},
        "avg_score": {"now": 8.4, "previous": None, "delta": None},
    }
    text = render_markdown(brief)
    assert "无可比数据" in text


def test_no_trend_means_no_line():
    text = render_markdown(dict(BASE))
    assert "较前" not in text
    assert "批准过期" not in text


def test_release_line_includes_expired_approved_when_present():
    brief = dict(BASE)
    brief["release"] = {**BASE["release"], "expired_approved": 2}
    text = render_markdown(brief)
    assert "批准过期 2" in text
