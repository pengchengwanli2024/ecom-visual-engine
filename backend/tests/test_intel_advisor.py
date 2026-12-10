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


@pytest.mark.parametrize(("kind", "label", "control"), [
    ("listing", "上架", "上架审批"),
    ("ozon_price", "改价", "改价审批"),
    ("ozon_fbs", "FBS 备货", "FBS 发货"),
])
def test_unknown_release_suggestion_routes_to_the_original_operation(kind, label, control):
    records = [
        {"id": "unconfirmed", "status": "UNKNOWN", "operation_kind": kind, "store_ref": "my-store", "platform": "ozon"},
        {"id": "waiting", "status": "SUBMITTING", "operation_kind": kind, "store_ref": "my-store", "platform": "ozon"},
    ]
    items = by_id(suggest([], releases=records))

    item = items["unknown_release:unconfirmed"]
    assert label in item["title"] and control in item["detail"]
    assert item["evidence"]["operation_kind"] == kind and item["evidence"]["store_ref"] == "my-store"
    assert item["evidence"]["release_id"] == "unconfirmed" and item["action"] is None
    assert "unknown_release:waiting" not in items


def test_missing_source_images_explains_the_score_ceiling():
    items = suggest(
        [task(id="a", sku_id="sku1")],
        skus=[{"id": "sku1", "product_name": "围巾", "source_images": []}],
    )
    item = by_id(items)["missing_source_images:sku1"]
    assert item["action"] is None
    assert "7.48" in item["detail"]


def test_missing_source_images_title_carries_the_sku_code():
    items = suggest(
        [task(id="a", sku_id="sku1"), task(id="b", sku_id="sku2")],
        skus=[
            {"id": "sku1", "sku_code": "SCARF-01", "product_name": "围巾", "source_images": []},
            {"id": "sku2", "sku_code": "SCARF-02", "product_name": "围巾", "source_images": []},
        ],
    )
    titles = [item["title"] for item in items if item["rule"] == "missing_source_images"]
    assert titles == ["围巾（SCARF-01） 没有货源图", "围巾（SCARF-02） 没有货源图"]
    assert len(set(titles)) == 2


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


def test_approved_release_expiry_suggestions():
    items = suggest([], releases=[
        {"id": "r-expired", "status": "APPROVED", "platform": "ozon",
         "approval_expires_at": NOW - timedelta(minutes=30)},
        {"id": "r-soon", "status": "APPROVED", "platform": "ozon",
         "approval_expires_at": NOW + timedelta(hours=2)},
        {"id": "r-fresh", "status": "APPROVED", "platform": "ozon",
         "approval_expires_at": NOW + timedelta(hours=10)},
    ])
    mapped = by_id(items)
    expired = mapped["expired_approved_release:r-expired"]
    assert expired["severity"] == "high"
    assert expired["action"] is None
    assert "过期" in expired["title"]

    soon = mapped["expiring_approved_release:r-soon"]
    assert soon["severity"] == "medium"
    assert soon["action"] is None
    assert "过期" in soon["title"]

    assert "expired_approved_release:r-fresh" not in mapped
    assert "expiring_approved_release:r-fresh" not in mapped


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

# ---------------------------------------------------------------- 效果降级
def test_effect_penalty_needs_enough_samples():
    from app.intel.advisor import apply_effect_penalty

    items = [{"rule": "near_miss", "severity": "high", "id": "x", "detail": "d"}]
    apply_effect_penalty(items, {"near_miss": {"applies": 4, "recovered": 0, "failed": 4,
                                               "recovery_rate": 0.0}})
    assert items[0]["severity"] == "high"
    assert "effect" not in items[0]


def test_effect_penalty_demotes_a_useless_rule():
    from app.intel.advisor import apply_effect_penalty

    items = [{"rule": "near_miss", "severity": "high", "id": "x", "detail": "可救"}]
    apply_effect_penalty(items, {"near_miss": {"applies": 6, "recovered": 0, "failed": 5,
                                               "recovery_rate": 0.0}})
    assert items[0]["severity"] == "medium"
    assert items[0]["effect"]["downgraded"] is True
    assert "0 个回收" in items[0]["detail"]


def test_effect_penalty_never_upgrades_and_keeps_working_rules():
    from app.intel.advisor import apply_effect_penalty

    items = [{"rule": "near_miss", "severity": "medium", "id": "x", "detail": "d"}]
    apply_effect_penalty(items, {"near_miss": {"applies": 9, "recovered": 7, "failed": 2,
                                               "recovery_rate": 0.7778}})
    assert items[0]["severity"] == "medium"
    assert "effect" not in items[0]


def test_effect_penalty_skips_rules_without_verdicts():
    from app.intel.advisor import apply_effect_penalty

    items = [{"rule": "retry_failed", "severity": "high", "id": "x", "detail": "d"}]
    apply_effect_penalty(items, {"retry_failed": {"applies": 8, "recovered": 0, "failed": 0,
                                                  "recovery_rate": None}})
    assert items[0]["severity"] == "high"


def test_rule_stats_projection():
    from app.intel.effect import rule_stats

    report = {"by_rule": {"near_miss": {"applies": 3, "recovered": 2, "failed": 1,
                                        "recovery_rate": 0.6667}}}
    assert rule_stats(report)["near_miss"]["recovered"] == 2
    assert rule_stats({}) == {}


def test_build_suggestions_accepts_rule_stats():
    from app.intel.advisor import build_suggestions

    items = build_suggestions(
        tasks=[task(id="t1", qa_score=7.48)],
        skus=[], releases=[], collections=[],
        now=NOW, threshold=7.5, window_hours=24,
        rule_stats={"near_miss": {"applies": 6, "recovered": 0, "failed": 6,
                                 "recovery_rate": 0.0}},
    )
    near = next(item for item in items if item["rule"] == "near_miss")
    assert near["severity"] == "medium"
    assert near["action"]["type"] == "retry_tasks"  # 降级但不删除动作

# ---------------------------------------------------------------- 采集建议
def _collection(**kwargs):
    base = {
        "id": "job_12345678", "status": "FAILED", "kind": "sales", "platform": "ozon",
        "attempts": 1, "max_attempts": 2, "lease_expires_at": None,
    }
    base.update(kwargs)
    return base


def test_stalled_running_job_is_informational_only():
    items = suggest([], collections=[_collection(status="RUNNING", attempts=1,
                                                 lease_expires_at=NOW - timedelta(minutes=3))])
    item = by_id(items)["collection_stalled:job_12345678"]
    assert item["action"] is None
    assert item["severity"] == "low"
    assert "守护进程" in item["detail"]


def test_failed_collection_offers_a_retry_action():
    items = suggest([], collections=[_collection(status="FAILED")])
    item = by_id(items)["collection_retry:job_12345678"]
    assert item["action"] == {"type": "retry_collection", "params": {"job_id": "job_12345678"}}
    assert "1/2" in item["detail"]
    assert "确认后点击" in item["detail"]


def test_collection_retry_stops_after_max_attempts():
    items = suggest([], collections=[_collection(status="UNKNOWN", attempts=2, max_attempts=2)])
    assert "collection_retry:job_12345678" not in by_id(items)


def test_healthy_collection_job_is_not_advice():
    items = suggest([], collections=[_collection(status="RUNNING",
                                                 lease_expires_at=NOW + timedelta(minutes=5))])
    assert not [item for item in items if item["rule"].startswith("collection_")]


def test_each_failed_job_gets_its_own_advice():
    items = suggest([], collections=[
        _collection(id="job_a", status="FAILED"),
        _collection(id="job_b", status="UNKNOWN"),
    ])
    ids = sorted(item["id"] for item in items if item["rule"] == "collection_retry")
    assert ids == ["collection_retry:job_a", "collection_retry:job_b"]


# ---------------------------------------------------------------- 动作校验
def test_retry_collection_requires_job_id():
    from app.intel import actions

    with pytest.raises(actions.ActionError) as caught:
        actions.validate({"type": "retry_collection", "params": {}})
    assert caught.value.status == 400


def test_retry_collection_refuses_without_queue():
    import asyncio

    from app.intel import actions

    class Session:
        pass

    with pytest.raises(actions.ActionError) as caught:
        asyncio.run(actions.retry_collection(Session(), "job_1", None))
    assert caught.value.status == 503


def test_retry_collection_uses_the_existing_service(monkeypatch):
    import asyncio

    from app.commerce import collection_pg, collection_service as service_module
    from app.intel import actions

    seen = {}

    class Job:
        id = "job_retry"

    class FakeStore:
        def __init__(self, session, *, commit_creation):
            assert commit_creation is False

        async def get_job(self, workspace_id, job_id, *, for_update):
            assert for_update is True
            return object()

        async def find_job_by_idempotency(self, workspace_id, key):
            return None

    class FakeSession:
        async def get(self, model, job_id):
            assert job_id == "job_retry"
            return None

    class FakeService:
        def __init__(self, store):
            seen["store"] = store

        async def retry(self, workspace_id, job_id, *, actor_id, idempotency_key):
            seen.update(job_id=job_id, actor=actor_id, key=idempotency_key)
            return Job()

    monkeypatch.setattr(collection_pg, "PgSnapshotStore", FakeStore)
    monkeypatch.setattr(service_module, "CollectionService", FakeService)
    result = asyncio.run(actions.retry_collection(FakeSession(), "job_failed", object()))

    assert result["job_id"] == "job_retry" and result["original_job_id"] == "job_failed"
    assert result["enqueued"] is False and result["reused_audit_id"] is None
    assert isinstance(result["collection_job"], Job)
    assert seen["key"] == "intel-retry-job_failed"

# ---------------------------------------------------------------- 毛利建议
def _profile(**kwargs):
    base = {
        "currency": "EUR", "price": 10.0, "purchase_cost": 6.0, "domestic_shipping": 0.0,
        "packaging": 0.0, "fulfillment_cost": 0.0, "electronic_fee": 0.0,
        "commission_rate": 0.3, "payment_rate": 0.0, "return_rate": 0.0, "ad_rate": 0.0,
    }
    base.update(kwargs)
    return base


def test_healthy_margin_produces_no_advice():
    items = suggest(
        [task(id="a", sku_id="sku1")],
        skus=[{"id": "sku1", "sku_code": "A-1", "product_name": "围巾",
               "source_images": ["/a.png"], "cost_profile": _profile(price=20.0, purchase_cost=5.0,
                                                                      commission_rate=0.2)}],
    )
    assert not [item for item in items if item["rule"] in
                {"low_margin", "cost_profile_incomplete", "cost_profile_invalid", "cost_not_configured"}]


def test_low_margin_is_medium():
    items = suggest([task(id="a", sku_id="sku1")],
                    skus=[{"id": "sku1", "product_name": "围巾", "source_images": ["/a.png"],
                           "cost_profile": _profile()}])
    item = by_id(items)["low_margin:sku1"]
    assert item["severity"] == "medium"
    assert "10.0%" in item["title"]
    assert item["action"] is None


def test_negative_margin_is_high():
    items = suggest([task(id="a", sku_id="sku1")],
                    skus=[{"id": "sku1", "product_name": "围巾", "source_images": ["/a.png"],
                           "cost_profile": _profile(price=10.0, purchase_cost=9.0,
                                                    commission_rate=0.3)}])
    item = by_id(items)["low_margin:sku1"]
    assert item["severity"] == "high"


def test_incomplete_profile_names_missing_fields():
    profile = _profile()
    profile.pop("purchase_cost")
    items = suggest([task(id="a", sku_id="sku1")],
                    skus=[{"id": "sku1", "product_name": "围巾", "source_images": ["/a.png"],
                           "cost_profile": profile}])
    item = by_id(items)["cost_profile_incomplete:sku1"]
    assert "purchase_cost" in item["detail"]
    assert item["action"] is None


def test_invalid_profile_is_reported_not_crashed():
    items = suggest([task(id="a", sku_id="sku1")],
                    skus=[{"id": "sku1", "product_name": "围巾", "source_images": ["/a.png"],
                           "cost_profile": _profile(price=-1)}])
    item = by_id(items)["cost_profile_invalid:sku1"]
    assert item["severity"] == "low"


def test_no_profiles_at_all_is_one_aggregate_advice():
    items = suggest([task(id="a", sku_id="sku1"), task(id="b", sku_id="sku2")],
                    skus=[
                        {"id": "sku1", "product_name": "围巾", "source_images": ["/a.png"]},
                        {"id": "sku2", "product_name": "手套", "source_images": ["/b.png"]},
                    ])
    item = by_id(items)["cost_not_configured"]
    assert "2 个 SKU" in item["title"]
    assert item["action"] is None
