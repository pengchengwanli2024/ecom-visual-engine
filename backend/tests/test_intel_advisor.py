"""Operations intelligence: advice rules."""
from datetime import datetime, timedelta, timezone

import pytest

from app.intel.advisor import build_suggestions

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def task(**kwargs):
    base = {
        "id": "t1",
        "sku_id": "sku1",
        "status": "FAILED",
        "qa_score": 6.0,
        "qa_feedback": "",
        "output_url": "/media/a.png",
        "created_at": NOW - timedelta(minutes=40),
        "started_at": NOW - timedelta(minutes=35),
        "heartbeat_at": NOW - timedelta(minutes=34),
        "finished_at": NOW - timedelta(minutes=20),
    }
    base.update(kwargs)
    return base


def suggest(tasks, *, skus=None, releases=None, collections=None, threshold=7.5):
    return build_suggestions(
        tasks=tasks,
        skus=skus or [],
        releases=releases or [],
        collections=collections or [],
        now=NOW,
        threshold=threshold,
        window_hours=24,
    )


def by_id(items):
    return {item["id"]: item for item in items}


def test_near_miss_advice_carries_retry_action():
    items = suggest([task(id="t1", qa_score=7.48)])
    item = by_id(items)["near_miss:sku1"]
    assert item["severity"] == "high"
    assert item["action"]["type"] == "retry_tasks"
    assert item["action"]["params"]["task_ids"] == ["t1"]
    assert item["auto_applicable"] is True


def test_hard_failures_do_not_inherit_near_miss_score():
    items = suggest([task(id="a", qa_score=7.48), task(id="b", qa_score=5.0)])
    mapping = by_id(items)
    assert mapping["near_miss:sku1"]["action"]["params"]["task_ids"] == ["a"]
    assert mapping["retry_failed:sku1"]["action"]["params"]["task_ids"] == ["b"]


def test_advice_never_auto_acts_on_manual_items():
    items = suggest(
        [],
        releases=[{"id": "r1", "status": "UNKNOWN", "platform": "ozon", "attempts": 1}],
    )
    item = by_id(items)["unknown_release:r1"]
    assert item["action"] is None
    assert item["auto_applicable"] is False
    assert "禁止重发" in item["detail"]


def test_missing_source_images_explains_the_score_ceiling():
    items = suggest(
        [task(id="a", sku_id="sku1")],
        skus=[{"id": "sku1", "product_name": "围巾", "source_images": []}],
    )
    item = by_id(items)["missing_source_images:sku1"]
    assert item["action"] is None
    assert "7.48" in item["detail"]


def test_stalled_queue_is_high_severity_and_manual():
    items = suggest([
        task(id="p", status="PENDING", qa_score=None, created_at=NOW - timedelta(minutes=45),
             started_at=None, heartbeat_at=None, finished_at=None),
    ])
    item = by_id(items)["stalled_queue"]
    assert item["severity"] == "high"
    assert item["action"] is None


def test_quality_drop_needs_enough_samples():
    # 样本不足 5 个时不报警：少量失败不代表趋势。
    few = suggest([
        task(id=f"f{i}", status="FAILED", qa_score=5.0) for i in range(3)
    ] + [
        task(id="c1", status="COMPLETED", qa_score=9.0)
    ])
    assert "quality_drop" not in by_id(few)


def test_quality_drop_fires_below_sixty_percent():
    items = suggest([
        task(id=f"f{i}", status="FAILED", qa_score=5.0) for i in range(4)
    ] + [
        task(id=f"c{i}", status="COMPLETED", qa_score=9.0) for i in range(1)
    ])
    assert "quality_drop" in by_id(items)


def test_stale_frozen_release_mentions_four_eyes():
    items = suggest([], releases=[{
        "id": "r1", "status": "FROZEN", "platform": "ozon",
        "created_at": NOW - timedelta(hours=30), "updated_at": NOW - timedelta(hours=30),
        "approved_at": None,
    }])
    item = by_id(items)["stale_frozen_release:r1"]
    assert "四眼" in item["detail"] or "另一位成员" in item["detail"]


def test_suggestions_are_sorted_by_severity():
    items = suggest(
        [task(id="a", qa_score=7.48)],
        releases=[{"id": "r1", "status": "UNKNOWN", "platform": "ozon", "attempts": 1}],
    )
    severities = [item["severity"] for item in items]
    assert severities == sorted(severities, key=lambda s: {"high": 0, "medium": 1, "low": 2}[s])


def test_no_tasks_means_no_retry_advice():
    assert suggest([]) == []

def test_retry_refuses_without_a_queue():
    import asyncio

    from app.intel import actions

    class Session:
        pass

    with pytest.raises(actions.ActionError) as caught:
        asyncio.run(actions.retry_tasks(Session(), ["t1"], None))
    assert caught.value.status == 503
    assert caught.value.code == "intel_action_unavailable"


def test_retry_rejects_oversized_batch():
    from app.intel import actions

    with pytest.raises(actions.ActionError) as caught:
        actions.validate({
            "type": "retry_tasks",
            "params": {"task_ids": [f"t{i}" for i in range(actions.MAX_TASKS_PER_ACTION + 1)]},
        })
    assert caught.value.status == 400


def test_unknown_action_type_is_refused():
    from app.intel import actions

    with pytest.raises(actions.ActionError) as caught:
        actions.validate({"type": "publish_everything", "params": {}})
    assert caught.value.status == 409
