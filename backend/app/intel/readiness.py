"""Configuration readiness: which capabilities are blocked, and by which env vars.

Every blocked item names the exact variables to fill and what becomes possible
afterwards. This exists because the honest answer to "why can't the platform do X"
should be visible in the product, not only in a handoff document.
"""
from __future__ import annotations

from typing import Any, Iterable, Mapping

from app.commerce.collection_scope import parse_collection_scopes

# Each capability is satisfied when *any* of its groups is fully configured.
CAPABILITIES: tuple[dict[str, Any], ...] = (
    {
        "id": "listing_publish",
        "title": "真实上架（Ozon 直连或网关）",
        "any_of": (
            ("LISTING_OZON_CLIENT_ID", "LISTING_OZON_API_KEY"),
            ("LISTING_PUBLISHER_URL", "LISTING_PUBLISHER_TOKEN"),
        ),
        "unlocks": "提交会拿到平台真实回执（CONFIRMED / REJECTED / UNKNOWN）",
        "blocked": "上架停在本地模拟（SIMULATED），不会产生任何真实平台回执",
        "blocked_effect": "第 3 项交付目标无法闭环",
    },
    {
        "id": "ozon_media_https",
        "title": "商品图外链（Ozon 只抓取公网 https 图片）",
        "any_of": (("S3_PUBLIC_BASE_URL",),),
        "require_https": True,
        "unlocks": "冻结的草稿能直接提交，平台抓得到图片",
        "blocked": "图片是 http 或局域网地址，提交时平台抓不到图",
        "blocked_effect": "真实上架卡在最后一步（草稿校验能过，平台侧会失败）",
    },
    {
        "id": "digest_delivery",
        "title": "日报推送",
        "any_of": ((
            "INTEL_DIGEST_WEBHOOK", "INTEL_DIGEST_WORKSPACE_ID",
            "INTEL_DIGEST_CHANNEL_REF", "INTEL_DIGEST_AUTHORIZATION_VERSION",
        ),),
        "unlocks": "向授权工作区的指定渠道推送日报，收到匹配的回执后显示送达",
        "blocked": "日报保存在工作区，尚未配置可用的渠道和发送范围",
        "blocked_effect": "无人值守闭环缺最后一跳",
    },
    {
        "id": "ai_bridge",
        "title": "共享记忆/技能桥（chat hub）",
        "any_of": (("AI_BRIDGE_TOKEN",),),
        "unlocks": "chat hub 与工作台共用同一套记忆与技能，一处置改两处生效",
        "blocked": "hub 只能用自己的 SQLite，记忆/技能两边各一份",
        "blocked_effect": "两个项目的数据无法合并",
    },
    {
        "id": "commerce_data",
        "title": "经营数据（销售 / 库存快照）",
        "any_of": ((
            "COMMERCE_DATA_GATEWAY_URL", "COMMERCE_DATA_GATEWAY_TOKEN", "COMMERCE_DATA_GATEWAY_SCOPES",
        ),),
        "unlocks": "采集真实快照后产生缺货 / 低覆盖建议与净销售统计",
        "blocked": "经营域只有「未接入」提示，库存建议无法产生",
        "blocked_effect": "经营智能停在占位",
    },
)


HTTPS_URL_VARS = frozenset(
    {
        "S3_PUBLIC_BASE_URL",
        "LISTING_PUBLISHER_URL",
        "INTEL_DIGEST_WEBHOOK",
        "COMMERCE_DATA_GATEWAY_URL",
    }
)


def _filled(values: Mapping[str, Any], name: str) -> bool:
    value = str(values.get(name) or "").strip()
    if name == "COMMERCE_DATA_GATEWAY_SCOPES":
        try:
            return bool(parse_collection_scopes(value))
        except ValueError:
            return False
    return bool(value)


def _https_ok(values: Mapping[str, Any], name: str) -> bool:
    if name not in HTTPS_URL_VARS:
        return True
    return str(values.get(name) or "").strip().lower().startswith("https://")


def evaluate(values: Mapping[str, Any], *, digest_delivery_enabled: bool = True) -> dict[str, Any]:
    """Pure evaluation over a name -> value mapping (tests never touch settings)."""
    configured: list[dict[str, Any]] = []
    blocked: list[dict[str, Any]] = []
    for capability in CAPABILITIES:
        if capability["id"] == "digest_delivery" and not digest_delivery_enabled:
            blocked.append({
                "id": capability["id"],
                "title": capability["title"],
                "env": ["INTEL_DIGEST_DELIVERY_ENABLED"],
                "effect": "日报推送已暂停，仍可在工作区查阅",
                "blocked_effect": "日报不会发送到通知渠道",
                "unlocks": capability["unlocks"],
                "reason": "paused",
            })
            continue
        groups: Iterable[tuple[str, ...]] = capability["any_of"]
        require_https = bool(capability.get("require_https"))
        satisfied = None
        for group in groups:
            if not all(_filled(values, name) for name in group):
                continue
            if not all(_https_ok(values, name) for name in group):
                continue
            if require_https and not str(values.get(group[0]) or "").strip().lower().startswith(
                "https://"
            ):
                continue
            satisfied = group
            break
        if satisfied is not None:
            configured.append({
                "id": capability["id"],
                "title": capability["title"],
                "configured_by": list(satisfied),
            })
            continue
        blocked_entry = {
            "id": capability["id"],
            "title": capability["title"],
            "env": [name for group in groups for name in group],
            "effect": capability["blocked"],
            "blocked_effect": capability["blocked_effect"],
            "unlocks": capability["unlocks"],
        }
        bad_https = [
            name
            for group in groups
            for name in group
            if _filled(values, name) and not _https_ok(values, name)
        ]
        if bad_https:
            # 配了但不是 https：说清楚是"填了但格式不对"，不是"没填"
            blocked_entry["reason"] = "requires_https"
            blocked_entry["env"] = bad_https
        blocked.append(blocked_entry)
    return {
        "configured": configured,
        "blocked": blocked,
        "blocked_count": len(blocked),
        "configured_count": len(configured),
    }


def evaluate_settings(settings: Any) -> dict[str, Any]:
    """Adapter for pydantic settings: env names are upper-case, fields lower-case."""
    names = {name for cap in CAPABILITIES for group in cap["any_of"] for name in group}
    values = {name: getattr(settings, name.lower(), "") for name in sorted(names)}
    return evaluate(values, digest_delivery_enabled=settings.intel_digest_delivery_enabled)
