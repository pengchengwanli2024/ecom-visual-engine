"""Advice rules: turn signals into a short list of things worth doing today.

Each suggestion carries the evidence it was derived from and, when the platform is
allowed to act by itself, an explicit `action`. Rules never guess: anything that
needs a human decision is emitted with `action: None` instead of a fake automaton.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.commerce.collection_service import SNAPSHOT_TIME_ERRORS
from app.commerce.listing_release import LISTING_OPERATION, OZON_FBS_OPERATION, OZON_PRICE_OPERATION
from app.intel.signals import (
    STALE_FROZEN_HOURS,
    STALL_PENDING_MINUTES,
    STALL_RENDERING_MINUTES,
    aware,
    in_window,
    minutes_between,
    task_anchor,
)

SEVERITY_RANK = {"high": 0, "medium": 1, "low": 2}
SEVERITY_DOWNGRADE = {"high": "medium", "medium": "low", "low": "low"}

# A rule that was applied this many times without recovering a single task is
# demoted instead of trusted: advice that never pays off trains operators to
# ignore the panel.
EFFECT_MIN_SAMPLES = 5

# How close to the pass line a task must be before the gap is worth retrying.
NEAR_MISS_GAP = 0.3
MAX_TASK_IDS_PER_SUGGESTION = 10
QUALITY_DROP_FLOOR = 0.6
QUALITY_DROP_MIN_SAMPLE = 5
APPROVAL_EXPIRING_SOON_HOURS = 4
RELEASE_LABELS = {
    LISTING_OPERATION: ("上架", "上架审批"),
    OZON_PRICE_OPERATION: ("改价", "改价审批"),
    OZON_FBS_OPERATION: ("FBS 备货", "FBS 发货"),
}


def _suggestion(
    *,
    suggestion_id: str,
    rule: str,
    severity: str,
    title: str,
    detail: str,
    evidence: dict[str, Any],
    action: dict[str, Any] | None,
    impact: str,
) -> dict[str, Any]:
    return {
        "id": suggestion_id,
        "rule": rule,
        "severity": severity,
        "title": title,
        "detail": detail,
        "evidence": evidence,
        "action": action,
        "impact": impact,
        "auto_applicable": action is not None,
    }


def _retry_action(task_ids: list[str]) -> dict[str, Any]:
    return {"type": "retry_tasks", "params": {"task_ids": task_ids[:MAX_TASK_IDS_PER_SUGGESTION]}}


def _group_failed(tasks: list[dict[str, Any]], now: datetime, window_hours: float) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for task in tasks:
        if str(task.get("status") or "") not in {"FAILED", "TIMED_OUT"}:
            continue
        if not in_window(task_anchor(task), now, window_hours):
            continue
        grouped.setdefault(str(task.get("sku_id")), []).append(task)
    return grouped


MAX_STOCK_SUGGESTIONS = 5
STOCK_STATE_ORDER = {"OUT_OF_STOCK": 0, "LOW_COVER": 1, "INCOMPLETE": 2}

# Contribution-margin thresholds. Below REVIEW the price deserves a second look;
# below CRITICAL the SKU may be losing money after fees.
MARGIN_REVIEW = 0.15
MARGIN_CRITICAL = 0.05


def _commerce_suggestions(overview: dict[str, Any] | None) -> list[dict[str, Any]]:
    """经营域：库存与销售快照。没有数据就明说没接，不编造库存。

    Nothing here is auto-executable: purchasing and changing platform stock are
    business decisions, not maintenance.
    """
    if not overview:
        return []
    status = str(overview.get("status") or "")
    if status == "HOLD":
        missing = overview.get("missing") or []
        if SNAPSHOT_TIME_ERRORS.intersection(missing):
            return [_suggestion(
                suggestion_id="commerce_snapshot_time_invalid",
                rule="commerce_snapshot_time_invalid",
                severity="medium",
                title="经营快照时间待核对",
                detail="请核对网关的采集时间、时区和销售观察期，再重新采集有问题的快照。",
                evidence={"missing": missing},
                action=None,
                impact="销售观察期和库存采集时间可核对后才能生成补货建议",
            )]
        if {"sales_snapshot_source_ref", "inventory_snapshot_source_ref"}.intersection(missing):
            return [_suggestion(
                suggestion_id="commerce_snapshot_source_missing",
                rule="commerce_snapshot_source_missing",
                severity="medium",
                title="经营快照来源待核对",
                detail="请核对网关返回的来源编号并重新采集销售和库存快照。",
                evidence={"missing": missing},
                action=None,
                impact="来源可追溯后才能依据快照生成库存建议",
            )]
        if missing:
            return [_suggestion(
                suggestion_id="commerce_not_connected",
                rule="commerce_not_connected",
                severity="low",
                title="经营数据未接入",
                detail=(
                    "尚未取得授权店铺的销售/库存快照（缺 "
                    + "、".join(missing)
                    + "），因此无法给出库存与覆盖天数建议。"
                    "在「经营测算 / 采集」里发起一次采集后这里会出现库存建议。"
                ),
                evidence={"missing": missing},
                action=None,
                impact="没有快照就不要猜库存，避免误补货",
            )]
        return [_suggestion(
            suggestion_id="commerce_snapshot_stale",
            rule="commerce_snapshot_stale",
            severity="medium",
            title="销售/库存快照已过期",
            detail="最近一次快照超过 24 小时，覆盖天数与净销售已不可信；请重新发起采集。",
            evidence={"stale": True},
            action=None,
            impact="过期数据会让补货判断失真",
        )]

    items: list[dict[str, Any]] = []
    candidates = [item for item in (overview.get("items") or []) if item.get("stock_state") in STOCK_STATE_ORDER]
    candidates.sort(key=lambda item: (
        STOCK_STATE_ORDER.get(str(item.get("stock_state")), 9),
        item.get("days_of_cover") if item.get("days_of_cover") is not None else 10**6,
        str(item.get("sku")),
    ))
    for item in candidates[:MAX_STOCK_SUGGESTIONS]:
        sku = str(item.get("sku"))
        state = str(item.get("stock_state"))
        cover = item.get("days_of_cover")
        if state == "OUT_OF_STOCK":
            items.append(_suggestion(
                suggestion_id=f"stock_out:{sku}",
                rule="stock_out",
                severity="high",
                title=f"{sku} 已缺货",
                detail="库存为 0，但仍有销量记录；需要人工决定补货量，系统不会自动改平台库存。",
                evidence={"sku": sku, "available": item.get("available"),
                          "velocity_per_day": item.get("velocity_per_day")},
                action=None,
                impact="持续缺货会掉排名并丢失销量",
            ))
        elif state == "LOW_COVER":
            items.append(_suggestion(
                suggestion_id=f"low_cover:{sku}",
                rule="low_cover",
                severity="medium",
                title=f"{sku} 库存仅够 {cover} 天",
                detail=(
                    f"按观察期销量外推，可覆盖天数 {cover} 天低于 7 天；"
                    "是否需要补货要结合交期和资金，系统只提示不代采。"
                ),
                evidence={"sku": sku, "days_of_cover": cover, "available": item.get("available"),
                          "velocity_per_day": item.get("velocity_per_day")},
                action=None,
                impact="交期长时可能来不及补货",
            ))
        else:  # INCOMPLETE
            items.append(_suggestion(
                suggestion_id=f"inventory_incomplete:{sku}",
                rule="inventory_incomplete",
                severity="low",
                title=f"{sku} 的销售或库存数据缺失",
                detail="这个 SKU 只在销售或只在库存快照里出现，覆盖天数无法计算；补一次采集可补齐。",
                evidence={"sku": sku},
                action=None,
                impact="数据不全会让经营概览保持 HOLD",
            ))
    store = overview.get("store")
    if store:
        for suggestion in items:
            suggestion["detail"] = f'{store["platform"]} · {store["store_ref"]}。{suggestion["detail"]}'
            suggestion["evidence"]["store"] = store
            suggestion["evidence"]["snapshot_sources"] = overview.get("snapshot_sources", {})
    return items


def _margin_suggestions(
    skus: list[dict[str, Any]],
    task_counts: dict[str, int],
) -> list[dict[str, Any]]:
    """毛利建议只基于已录入的成本档案；没录就明说没录，不假设成本为 0。"""
    from app.commerce import operations as ops

    items: list[dict[str, Any]] = []
    configured = 0
    for sku in skus:
        profile = sku.get("cost_profile") or {}
        if not profile:
            continue
        configured += 1
        sku_id = str(sku.get("id"))
        name = str(sku.get("product_name") or sku_id)
        code = str(sku.get("sku_code") or "").strip()
        label = f"{name}（{code}）" if code and code != name else name
        try:
            economics = ops.unit_economics(dict(profile))
        except ValueError as exc:
            items.append(_suggestion(
                suggestion_id=f"cost_profile_invalid:{sku_id}",
                rule="cost_profile_invalid",
                severity="low",
                title=f"{label} 的成本档案有非法数值",
                detail=f"保存的值无法计算（{exc}）；修正后才会产生毛利建议。",
                evidence={"sku_id": sku_id},
                action=None,
                impact="错误成本会算出错误的毛利",
            ))
            continue
        if economics["status"] != "CALCULATED":
            missing = economics.get("missing") or []
            items.append(_suggestion(
                suggestion_id=f"cost_profile_incomplete:{sku_id}",
                rule="cost_profile_incomplete",
                severity="low",
                title=f"{label} 的成本档案不完整",
                detail=(
                    "缺少 " + "、".join(missing) + "，无法计算贡献毛利；"
                    "补齐后才会出现毛利与定价建议。"
                ),
                evidence={"sku_id": sku_id, "missing": missing},
                action=None,
                impact="缺成本只能给 HOLD，不会猜 0",
            ))
            continue
        rate = float(economics["contribution_rate"])
        if rate >= MARGIN_REVIEW:
            continue
        critical = rate < MARGIN_CRITICAL
        items.append(_suggestion(
            suggestion_id=f"low_margin:{sku_id}",
            rule="low_margin",
            severity="high" if critical else "medium",
            title=f"{label} 贡献毛利率仅 {rate:.1%}",
            detail=(
                f"按已录入成本与费率计算：售价 {economics['price']}，总成本 "
                f"{economics['total_cost']}，贡献 {economics['contribution']}"
                f"（{rate:.1%}）。低于 {MARGIN_CRITICAL:.0%} 视为可能亏损，"
                f"低于 {MARGIN_REVIEW:.0%} 建议复核定价或采购成本。"
            ),
            evidence={
                "sku_id": sku_id,
                "currency": economics.get("currency"),
                "price": economics["price"],
                "total_cost": economics["total_cost"],
                "contribution": economics["contribution"],
                "contribution_rate": rate,
            },
            action=None,
            impact="先看定价与采购价，再决定是否继续投放",
        ))

    if configured == 0:
        pending = [sku for sku in skus if task_counts.get(str(sku.get("id")), 0) > 0]
        if pending:
            items.append(_suggestion(
                suggestion_id="cost_not_configured",
                rule="cost_not_configured",
                severity="low",
                title=f"{len(pending)} 个 SKU 还没录成本",
                detail=(
                    "没有售价与成本就无法计算贡献毛利；这里不会用默认成本代替。"
                    "在 SKU 上保存成本档案后，毛利与定价建议才会出现。"
                ),
                evidence={"skus": len(pending)},
                action=None,
                impact="毛利、定价与投放判断都缺一块",
            ))
    return items


def apply_effect_penalty(
    items: list[dict[str, Any]],
    rule_stats: dict[str, dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Demote rules that were applied often and recovered nothing.

    Only measured rules are demoted (they have `applies` rows); manual advice has
    no execution history and is left alone. Never upgrades: a rule can only lose
    priority automatically, never gain it.
    """
    if not rule_stats:
        return items
    for item in items:
        stats = rule_stats.get(str(item.get("rule"))) or {}
        applies = int(stats.get("applies") or 0)
        judged = int(stats.get("recovered") or 0) + int(stats.get("failed") or 0)
        rate = stats.get("recovery_rate")
        if applies < EFFECT_MIN_SAMPLES or judged <= 0:
            continue
        if rate is not None and float(rate) > 0:
            continue
        item["severity"] = SEVERITY_DOWNGRADE.get(item["severity"], item["severity"])
        item["effect"] = {
            "applies": applies,
            "recovered": int(stats.get("recovered") or 0),
            "judged": judged,
            "recovery_rate": rate,
            "downgraded": True,
        }
        item["detail"] = (
            f"{item['detail']}（过去 {applies} 次有结论的执行、{judged} 个任务里 0 个回收，"
            f"已自动降低优先级）"
        )
    return items


def build_suggestions(
    *,
    tasks: list[dict[str, Any]],
    skus: list[dict[str, Any]],
    releases: list[dict[str, Any]],
    collections: list[dict[str, Any]],
    now: datetime,
    threshold: float,
    window_hours: float,
    max_items: int = 50,
    rule_stats: dict[str, dict[str, Any]] | None = None,
    commerce: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    now = aware(now) or datetime.now(timezone.utc)
    items: list[dict[str, Any]] = []
    sku_names = {str(s.get("id")): str(s.get("product_name") or s.get("sku_code") or s.get("id")) for s in skus}

    # --- per-SKU retry advice -------------------------------------------------
    for sku_id, failed in _group_failed(tasks, now, window_hours).items():
        near = [
            t for t in failed
            if t.get("qa_score") is not None and threshold - NEAR_MISS_GAP <= float(t["qa_score"]) < threshold
        ]
        hard = [t for t in failed if t not in near]
        name = sku_names.get(sku_id, sku_id)

        if near:
            worst = min(float(t["qa_score"]) for t in near)
            items.append(_suggestion(
                suggestion_id=f"near_miss:{sku_id}",
                rule="near_miss",
                severity="high",
                title=f"{name} 有 {len(near)} 个任务差 {threshold - worst:.2f} 分达标",
                detail=(
                    f"最近 {int(window_hours)} 小时内 {len(near)} 个任务分数落在 "
                    f"{threshold - NEAR_MISS_GAP:.2f}~{threshold:.2f} 之间，属可救范围，不是质量问题。"
                ),
                evidence={
                    "sku_id": sku_id,
                    "task_ids": [str(t["id"]) for t in near][:MAX_TASK_IDS_PER_SUGGESTION],
                    "scores": [round(float(t["qa_score"]), 2) for t in near][:MAX_TASK_IDS_PER_SUGGESTION],
                    "threshold": threshold,
                },
                action=_retry_action([str(t["id"]) for t in near]),
                impact=f"预计再跑 1 次可回收 {len(near)} 个成品",
            ))

        if hard:
            items.append(_suggestion(
                suggestion_id=f"retry_failed:{sku_id}",
                rule="retry_failed",
                severity="medium",
                title=f"{name} 有 {len(hard)} 个失败任务可重试",
                detail="失败任务仍保留可复用输入；自动重试不会重复提交到任何平台。",
                evidence={
                    "sku_id": sku_id,
                    "task_ids": [str(t["id"]) for t in hard][:MAX_TASK_IDS_PER_SUGGESTION],
                    "statuses": sorted({str(t.get("status")) for t in hard}),
                },
                action=_retry_action([str(t["id"]) for t in hard]),
                impact=f"重试 {len(hard)} 个任务",
            ))

    # --- per-SKU data gaps ----------------------------------------------------
    task_counts: dict[str, int] = {}
    for task in tasks:
        task_counts[str(task.get("sku_id"))] = task_counts.get(str(task.get("sku_id")), 0) + 1
    for sku in skus:
        sku_id = str(sku.get("id"))
        if task_counts.get(sku_id, 0) == 0 or (sku.get("source_images") or []):
            continue
        # Two SKUs may share a product name; carry the code so the title is unique.
        name = str(sku.get("product_name") or sku_id)
        code = str(sku.get("sku_code") or "").strip()
        label = f"{name}（{code}）" if code and code != name else name
        items.append(_suggestion(
            suggestion_id=f"missing_source_images:{sku_id}",
            rule="missing_source_images",
            severity="medium",
            title=f"{label} 没有货源图",
            detail=(
                "没有货源图时几何保真度只能给中性分，评分天花板约 7.48，会长期卡在通过线下方；"
                "补图后重试可复检，这不是渲染质量问题。"
            ),
            evidence={"sku_id": sku_id, "tasks": task_counts.get(sku_id, 0)},
            action=None,
            impact="补图后同类任务通过率明显提升",
        ))

    # --- queue / throughput ---------------------------------------------------
    pending = [t for t in tasks if t.get("status") == "PENDING"]
    stalled = 0
    for task in pending:
        age = minutes_between(task.get("created_at"), now)
        if age is not None and age > STALL_PENDING_MINUTES:
            stalled += 1
    for task in tasks:
        if task.get("status") != "RENDERING":
            continue
        age = minutes_between(task.get("heartbeat_at") or task.get("started_at"), now)
        if age is not None and age > STALL_RENDERING_MINUTES:
            stalled += 1
    if stalled:
        items.append(_suggestion(
            suggestion_id="stalled_queue",
            rule="stalled_queue",
            severity="high",
            title=f"{stalled} 个任务长时间没有进展",
            detail="排队超过 10 分钟或渲染心跳超过 5 分钟，通常是 worker 未运行或 GPU 租约被占用。",
            evidence={"stalled": stalled, "pending": len(pending)},
            action=None,
            impact="不处理会持续占用队列并推迟交付",
        ))

    completed = [t for t in tasks if t.get("status") == "COMPLETED" and in_window(task_anchor(t), now, window_hours)]
    failed = [t for t in tasks if str(t.get("status") or "") in {"FAILED", "TIMED_OUT"} and in_window(task_anchor(t), now, window_hours)]
    sample = len(completed) + len(failed)
    if sample >= QUALITY_DROP_MIN_SAMPLE:
        rate = len(completed) / sample
        if rate < QUALITY_DROP_FLOOR:
            items.append(_suggestion(
                suggestion_id="quality_drop",
                rule="quality_drop",
                severity="high",
                title=f"质检通过率降到 {rate:.0%}",
                detail="通过率跌破 60%，优先检查提示词规则与货源图，而不是继续加队列。",
                evidence={"pass_rate": round(rate, 4), "completed": len(completed), "failed": len(failed)},
                action=None,
                impact="继续按当前配置跑会放大废片成本",
            ))

    # --- releases -------------------------------------------------------------
    for release in releases:
        status = str(release.get("status") or "")
        release_id = str(release.get("id"))
        kind = str(release.get("operation_kind") or LISTING_OPERATION)
        if kind not in RELEASE_LABELS:
            continue
        label, tab = RELEASE_LABELS[kind]
        evidence = {
            "release_id": release_id, "operation_kind": kind,
            "platform": release.get("platform"), "store_ref": release.get("store_ref"),
        }
        if status == "UNKNOWN":
            items.append(_suggestion(
                suggestion_id=f"unknown_release:{release_id}",
                rule="unknown_release",
                severity="high",
                title=f"{label}结果待核对",
                detail=f"请在「{tab}」打开原申请并回读平台结果，核对后记录结论。结果未知时禁止重发。",
                evidence={**evidence, "attempts": release.get("attempts")},
                action=None,
                impact="原申请将暂停提交，直到平台结果核清",
            ))
        elif status == "FROZEN":
            age = minutes_between(
                aware(release.get("approved_at")) or aware(release.get("updated_at")) or aware(release.get("created_at")),
                now,
            )
            if age is not None and age > STALE_FROZEN_HOURS * 60:
                items.append(_suggestion(
                    suggestion_id=f"stale_frozen_release:{release_id}",
                    rule="stale_frozen_release",
                    severity="medium",
                    title=f"{label}申请已冻结 {age / 60:.1f} 小时未审批",
                    detail=f"请由另一位成员在「{tab}」核对已冻结的申请并批准。",
                    evidence={**evidence, "age_hours": round(age / 60, 2)},
                    action=None,
                    impact="长期冻结会让快照内容与当前商品信息脱节",
                ))
        elif status == "APPROVED":
            expires_at = aware(release.get("approval_expires_at"))
            if expires_at is None:
                continue
            remaining_seconds = (expires_at - now).total_seconds()
            if remaining_seconds <= 0:
                items.append(_suggestion(
                    suggestion_id=f"expired_approved_release:{release_id}",
                    rule="expired_approved_release",
                    severity="high",
                    title=f"{label}申请的批准已过期",
                    detail=f"请在「{tab}」按当前数据重新冻结，再由另一位成员批准。",
                    evidence={**evidence, "approval_expires_at": expires_at.isoformat()},
                    action=None,
                    impact="原申请已失去提交资格",
                ))
            elif remaining_seconds <= APPROVAL_EXPIRING_SOON_HOURS * 3600:
                remaining_minutes = remaining_seconds / 60.0
                window_text = (
                    f"{max(1, int(round(remaining_minutes)))} 分钟"
                    if remaining_minutes < 60
                    else f"{remaining_minutes / 60:.1f} 小时"
                )
                items.append(_suggestion(
                    suggestion_id=f"expiring_approved_release:{release_id}",
                    rule="expiring_approved_release",
                    severity="medium",
                    title=f"{label}申请的批准将在 {window_text}内过期",
                    detail=f"请在「{tab}」核对原申请。批准到期后须重新冻结并审批。",
                    evidence={**evidence, "remaining_minutes": round(remaining_minutes, 1)},
                    action=None,
                    impact="逾期将失去提交资格并需重走四眼审批",
                ))

    # --- collection -----------------------------------------------------------
    stalled_jobs = [
        c for c in collections
        if str(c.get("status") or "") == "RUNNING"
        and (aware(c.get("lease_expires_at")) is None or aware(c.get("lease_expires_at")) < now)
    ]
    for job in stalled_jobs:
        job_id = str(job.get("id"))
        items.append(_suggestion(
            suggestion_id=f"collection_stalled:{job_id}",
            rule="collection_stalled",
            severity="low",
            title=f"采集任务 {job_id[:8]} 的租约已过期",
            detail=(
                "采集 job 的租约过期但状态仍是 RUNNING，通常是 worker 中断。"
                "守护进程每分钟会把这类任务标记为 UNKNOWN，之后这里会出现「可重试」建议；"
                "还在 RUNNING 的任务不能直接重试，也不需要人工取消。"
            ),
            evidence={
                "job_id": job_id,
                "kind": job.get("kind"),
                "platform": job.get("platform"),
                "lease_expires_at": str(job.get("lease_expires_at") or ""),
            },
            action=None,
            impact="一般 1 分钟内由守护进程自动收敛，无需操作",
        ))

    # Terminal failures are the ones the collection service actually accepts as
    # `retry_of`, so this is where a one-click retry belongs. Skip jobs that
    # already have a child retry job to prevent stale duplicate advice.
    already_retried = {
        str(c.get("retry_of"))
        for c in collections
        if c.get("retry_of")
    }
    for job in collections:
        status = str(job.get("status") or "")
        if status not in {"FAILED", "UNKNOWN"}:
            continue
        job_id = str(job.get("id"))
        if job_id in already_retried or job.get("retry_submitted"):
            continue
        attempts = int(job.get("attempts") or 0)
        max_attempts = int(job.get("max_attempts") or 1)
        if attempts >= max_attempts:
            continue
        items.append(_suggestion(
            suggestion_id=f"collection_retry:{job_id}",
            rule="collection_retry",
            severity="medium",
            title=f"采集任务 {job_id[:8]} 失败，可重试",
            detail=(
                f"该采集任务已尝试 {attempts}/{max_attempts} 次后进入 {status}。"
                "重试会重新发起一次只读采集（会请求数据网关），请确认后点击；"
                "同一任务重复点击复用同一个重试 job，不会重复请求。"
            ),
            evidence={
                "job_id": job_id,
                "status": status,
                "attempts": attempts,
                "max_attempts": max_attempts,
                "kind": job.get("kind"),
                "platform": job.get("platform"),
            },
            action={"type": "retry_collection", "params": {"job_id": job_id}},
            impact="重试成功才会更新销售/库存快照",
        ))

    items.extend(_commerce_suggestions(commerce))
    items.extend(_margin_suggestions(skus, task_counts))
    apply_effect_penalty(items, rule_stats)
    items.sort(key=lambda item: (SEVERITY_RANK.get(item["severity"], 9), item["rule"], item["id"]))
    return items[:max_items]
