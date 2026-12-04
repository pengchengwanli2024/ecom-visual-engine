"""Operations intelligence: snapshot aggregation."""
from datetime import datetime, timedelta, timezone

from app.intel.signals import build_snapshot

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def task(**kwargs):
    base = {
        "id": "t1",
        "sku_id": "sku1",
        "status": "COMPLETED",
        "qa_score": 8.0,
        "qa_feedback": "",
        "output_url": "/media/a.png",
        "created_at": NOW - timedelta(minutes=30),
        "started_at": NOW - timedelta(minutes=25),
        "heartbeat_at": NOW - timedelta(minutes=24),
        "finished_at": NOW - timedelta(minutes=10),
    }
    base.update(kwargs)
    return base


def snapshot(tasks, *, skus=None, releases=None, collections=None, window_hours=24, threshold=7.5):
    return build_snapshot(
        tasks=tasks,
        skus=skus or [],
        releases=releases or [],
        collections=collections or [],
        now=NOW,
        threshold=threshold,
        window_hours=window_hours,
    )


def test_pass_rate_uses_completed_and_failed_only():
    rows = [
        task(id="a", status="COMPLETED", qa_score=9.0),
        task(id="b", status="COMPLETED", qa_score=7.0),
        task(id="c", status="FAILED", qa_score=6.0),
        task(id="d", status="PENDING", qa_score=None, finished_at=None),
    ]
    snap = snapshot(rows)
    assert snap["throughput"]["completed"] == 2
    assert snap["throughput"]["failed"] == 1
    assert snap["throughput"]["pass_rate"] == round(2 / 3, 4)
    assert snap["queue"]["pending"] == 1


def test_tasks_outside_window_are_excluded():
    rows = [task(id="old", status="FAILED", qa_score=6.0, finished_at=NOW - timedelta(days=2))]
    snap = snapshot(rows)
    assert snap["throughput"]["failed"] == 0
    assert snap["quality"]["near_miss"] == 0


def test_missing_scores_do_not_become_zero():
    snap = snapshot([task(status="COMPLETED", qa_score=None)])
    assert snap["quality"]["scored"] == 0
    assert snap["quality"]["avg_score"] is None
    assert snap["data_gaps"]["tasks_without_score"] == 1


def test_near_miss_and_below_threshold_are_separate():
    rows = [
        task(id="a", status="FAILED", qa_score=7.48),
        task(id="b", status="FAILED", qa_score=7.0),
        task(id="c", status="COMPLETED", qa_score=7.1),
    ]
    snap = snapshot(rows)
    # 三个任务都打过分数且都低于 7.5（含失败的那个）
    assert snap["quality"]["scored"] == 3
    assert snap["quality"]["below_threshold"] == 3
    assert snap["quality"]["near_miss"] == 1


def test_feedback_keywords_are_grouped():
    rows = [
        task(id="a", status="FAILED", qa_score=6.0, qa_feedback="顶部留白被占，光影偏暗"),
        task(id="b", status="FAILED", qa_score=6.5, qa_feedback="留白不干净"),
    ]
    snap = snapshot(rows)
    top = {item["keyword"]: item["count"] for item in snap["quality"]["top_feedback"]}
    assert top["留白"] == 2
    assert top["光影"] == 1


def test_stalled_queue_detects_old_pending_and_dead_rendering():
    rows = [
        task(id="p", status="PENDING", qa_score=None, created_at=NOW - timedelta(minutes=30),
             started_at=None, heartbeat_at=None, finished_at=None),
        task(id="r", status="RENDERING", qa_score=None, created_at=NOW - timedelta(minutes=40),
             started_at=NOW - timedelta(minutes=39), heartbeat_at=NOW - timedelta(minutes=20),
             finished_at=None),
        task(id="fresh", status="PENDING", qa_score=None, created_at=NOW - timedelta(minutes=2),
             started_at=None, heartbeat_at=None, finished_at=None),
    ]
    snap = snapshot(rows)
    assert snap["queue"]["stalled"] == 2
    assert snap["queue"]["oldest_pending_minutes"] == 30


def test_release_counts_and_stale_frozen():
    releases = [
        {"id": "r1", "status": "FROZEN", "created_at": NOW - timedelta(hours=30),
         "updated_at": NOW - timedelta(hours=30), "approved_at": None},
        {"id": "r2", "status": "FROZEN", "created_at": NOW - timedelta(hours=2),
         "updated_at": NOW - timedelta(hours=2), "approved_at": None},
        {"id": "r3", "status": "UNKNOWN", "created_at": NOW, "updated_at": NOW},
        {"id": "r4", "status": "APPROVED", "approval_expires_at": NOW - timedelta(minutes=15)},
        {"id": "r5", "status": "APPROVED", "approval_expires_at": NOW + timedelta(hours=8)},
        {"id": "r6", "status": "APPROVED", "approval_expires_at": None},
    ]
    snap = snapshot([], releases=releases)
    assert snap["release"]["frozen"] == 2
    assert snap["release"]["unknown"] == 1
    assert snap["release"]["stale_frozen"] == 1
    assert snap["release"]["approved"] == 3
    assert snap["release"]["expired_approved"] == 1


def test_collection_stalled_requires_expired_lease():
    collections = [
        {"id": "c1", "status": "RUNNING", "lease_expires_at": NOW - timedelta(minutes=1)},
        {"id": "c2", "status": "RUNNING", "lease_expires_at": NOW + timedelta(minutes=5)},
        {"id": "c3", "status": "FAILED"},
    ]
    snap = snapshot([], collections=collections)
    assert snap["collection"]["running"] == 2
    assert snap["collection"]["failed"] == 1
    assert snap["collection"]["stalled"] == 1


def test_skus_without_source_images_only_count_active_projects():
    skus = [
        {"id": "sku1", "product_name": "A", "source_images": []},
        {"id": "sku2", "product_name": "B", "source_images": ["/x.png"]},
        {"id": "sku3", "product_name": "C", "source_images": []},
    ]
    tasks = [task(id="a", sku_id="sku1"), task(id="b", sku_id="sku2")]
    snap = snapshot(tasks, skus=skus)
    assert snap["data_gaps"]["skus_without_source_images"] == 1


def test_naive_timestamps_are_treated_as_utc():
    naive = task(finished_at=datetime(2026, 12, 1, 11, 55))
    snap = snapshot([naive])
    assert snap["throughput"]["completed"] == 1
