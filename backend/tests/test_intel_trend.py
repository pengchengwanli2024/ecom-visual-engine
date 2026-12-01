"""Trend: this window vs the one before it."""
from datetime import datetime, timedelta, timezone

from app.intel.signals import build_snapshot, build_trend

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def task(**kwargs):
    base = {
        "id": "t1", "sku_id": "sku1", "status": "COMPLETED", "qa_score": 8.0,
        "qa_feedback": "", "output_url": "/media/a.png",
        "created_at": NOW - timedelta(minutes=30),
        "started_at": NOW - timedelta(minutes=29),
        "heartbeat_at": NOW - timedelta(minutes=28),
        "finished_at": NOW - timedelta(minutes=10),
    }
    base.update(kwargs)
    return base


def snap(rows, *, now=NOW, hours=24):
    return build_snapshot(tasks=rows, skus=[], releases=[], collections=[],
                          now=now, threshold=7.5, window_hours=hours)


def test_trend_reports_deltas():
    current = snap([task(id="a"), task(id="b")])
    # 前一个窗口要把 now 往回挪 24 小时，否则"昨天完成"的任务会被算进今天
    previous = snap([task(id="c", finished_at=NOW - timedelta(hours=30))],
                    now=NOW - timedelta(hours=24))
    trend = build_trend(current, previous)
    assert trend["completed"] == {"now": 2, "previous": 1, "delta": 1.0}
    assert trend["failed"]["delta"] == 0.0


def test_trend_handles_missing_rates():
    current = snap([task(id="a", status="FAILED", qa_score=6.0)])
    previous = snap([])
    trend = build_trend(current, previous)
    # 有 1 个失败、0 个完成 -> 通过率 0.0；上一窗口没有样本 -> 无法比较，delta 是 None 而不是 0
    assert trend["pass_rate"]["now"] == 0.0
    assert trend["pass_rate"]["previous"] is None
    assert trend["pass_rate"]["delta"] is None
    assert trend["failed"]["delta"] == 1.0


def test_trend_compares_real_previous_period():
    rows = [
        task(id="today", finished_at=NOW - timedelta(minutes=5)),
        task(id="yesterday", finished_at=NOW - timedelta(hours=30)),
    ]
    current = snap(rows)
    previous = snap(rows, now=NOW - timedelta(hours=24))
    trend = build_trend(current, previous)
    assert trend["completed"]["now"] == 1
    assert trend["completed"]["previous"] == 1
    assert trend["completed"]["delta"] == 0.0
