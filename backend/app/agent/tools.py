"""MCP-shaped agent tool registry.

Every v1 tool wraps an existing pure capability instead of re-implementing
business logic:

- commerce.unit_economics -> app.commerce.operations.unit_economics
- commerce.restock_plan   -> app.commerce.operations.restock_plan
- commerce.input_schema   -> app.commerce.operations.input_schema
- listing.preflight       -> app.commerce.ozon_publisher.ozon_preflight_errors
- intel.brief             -> app.intel.collect.build_brief_for_workspace (lazy)
- system.health           -> local placeholder, never touches the database

Design constraints:
- v1 tools are read-only; no marketplace writes, no DB writes.
- missing inputs stay HOLD (delegated to the commerce pure functions);
- handler exceptions are mapped by the router, never by the tool itself;
- every registered tool must declare a known minimum role.
"""
from __future__ import annotations

import inspect
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Callable

from app.commerce import operations as ops
from app.commerce.ozon_publisher import ozon_preflight_errors
from app.commerce.platform_adapters import FIVE_PLATFORMS, preflight_platform_draft

Handler = Callable[[dict[str, Any]], Any]

VALID_ROLES = frozenset({"viewer", "reviewer", "editor", "admin"})
_TOOL_NAME = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")


@dataclass(frozen=True)
class AgentTool:
    """One invocable tool; `handler` stays server-side and is never serialized."""

    name: str
    title: str
    description: str
    input_schema: dict[str, Any]
    required_role: str
    readonly: bool
    handler: Handler

    def __post_init__(self) -> None:
        if not _TOOL_NAME.match(self.name):
            raise ValueError(f"invalid_tool_name:{self.name}")
        if self.required_role not in VALID_ROLES:
            # Fail closed at registration time: no tool may bypass the role policy.
            raise ValueError(f"invalid_tool_role:{self.required_role}")
        if not isinstance(self.readonly, bool):
            raise ValueError(f"invalid_tool_readonly:{self.name}")
        if not isinstance(self.input_schema, dict) or self.input_schema.get("type") != "object":
            raise ValueError(f"invalid_tool_schema:{self.name}")

    def definition(self) -> dict[str, Any]:
        """Public, JSON-serializable descriptor; excludes the handler."""
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "input_schema": self.input_schema,
            "required_role": self.required_role,
            "readonly": self.readonly,
        }


def _listing_preflight(payload: dict[str, Any]) -> dict[str, Any]:
    """Mirror the /api/commerce/listing/preflight contract without any network."""
    platform = str(payload.get("platform") or "ozon")
    draft = payload.get("draft")
    if not isinstance(draft, dict):
        draft = {}
    if platform != "ozon":
        return {
            "ok": False,
            "platform": platform,
            "errors": ["listing_publisher_platform_unsupported"],
        }
    from app.config import get_settings

    errors = ozon_preflight_errors(
        draft,
        currency=str(getattr(get_settings(), "listing_ozon_currency", "RUB") or "RUB"),
    )
    return {"ok": not errors, "platform": platform, "errors": errors}


def _commerce_input_schema(payload: dict[str, Any]) -> dict[str, Any]:
    schemas = {
        "unit_economics": ops.input_schema(ops.UNIT_FIELDS),
        "restock_plan": ops.input_schema(ops.STOCK_FIELDS),
    }
    domain = payload.get("domain")
    if domain:
        return {"domain": domain, "schema": schemas[str(domain)]}
    return {"schemas": schemas}


async def _intel_brief(payload: dict[str, Any]) -> dict[str, Any]:
    """Operations brief for the caller's workspace (read-only, workspace-scoped)."""
    try:
        from app.database import AsyncSessionLocal
        from app.intel.collect import build_brief
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "intel_module_not_available"}

    from app.workbench.workspaces import current_workspace_id

    window_hours = int(payload.get("window_hours") or 24)
    async with AsyncSessionLocal() as session:
        brief = await build_brief(
            session,
            workspace_id=current_workspace_id(),
            window_hours=window_hours,
        )
    return {
        "status": "ok",
        "workspace_id": brief.get("workspace_id"),
        "window_hours": brief.get("window_hours"),
        "throughput": brief.get("throughput"),
        "quality": brief.get("quality"),
        "queue": brief.get("queue"),
        "release": brief.get("release"),
        "collection": brief.get("collection"),
        "suggestions": brief.get("suggestions") or [],
    }


async def _intel_effect(payload: dict[str, Any]) -> dict[str, Any]:
    """Recovery rate of past advice; read-only and workspace-scoped."""
    try:
        from app.database import AsyncSessionLocal
        from app.intel.collect import effect_report
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "intel_module_not_available"}

    from app.workbench.workspaces import current_workspace_id

    days = int(payload.get("days") or 7)
    async with AsyncSessionLocal() as session:
        return await effect_report(
            session,
            workspace_id=current_workspace_id(),
            days=days,
        )


def _intel_readiness(payload: dict[str, Any]) -> dict[str, Any]:
    """Configuration readiness report; read-only and safe without DB."""
    from app.config import get_settings
    from app.intel.readiness import evaluate_settings

    report = evaluate_settings(get_settings())
    return {**report, "marketplace_writes": False}


def _ozon_tool_credentials() -> tuple[str, str, str]:
    from app.commerce.ozon_readback import read_credentials
    from app.config import get_settings
    from app.workbench.workspaces import current_workspace_id

    return read_credentials(current_workspace_id(), settings=get_settings())


def _ozon_not_ready(reason: str) -> dict[str, Any]:
    return {
        "status": "not_ready",
        "reason": reason,
        "marketplace_writes": False,
        "platform": "ozon",
    }


def _ozon_unavailable(reason: str) -> dict[str, Any]:
    return {
        "status": "unavailable",
        "reason": reason,
        "marketplace_writes": False,
        "platform": "ozon",
    }


async def _listing_ozon_lookup(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only Ozon category/type lookup."""
    from app.commerce import ozon_publisher
    from app.commerce.listing_release import ReleaseError

    try:
        client_id, api_key, base_url = _ozon_tool_credentials()
    except ReleaseError as exc:
        return _ozon_not_ready(str(exc))
    query = str(payload.get("query") or "")
    limit = int(payload.get("limit") or 20)
    try:
        rows = await ozon_publisher.fetch_type_rows(client_id, api_key, base_url)
    except ReleaseError as exc:
        return _ozon_unavailable(str(exc))
    matches = ozon_publisher.search_type_rows(rows, query, limit)
    return {
        "status": "ok",
        "query": query,
        "total_types": len(rows),
        "count": len(matches),
        "items": matches,
        "marketplace_writes": False,
        "platform": "ozon",
    }


async def _listing_ozon_attributes(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only Ozon category attribute schema lookup."""
    from app.commerce import ozon_publisher
    from app.commerce.listing_release import ReleaseError

    try:
        client_id, api_key, base_url = _ozon_tool_credentials()
    except ReleaseError as exc:
        return _ozon_not_ready(str(exc))
    cat_id = int(payload["description_category_id"])
    type_id = int(payload["type_id"])
    required_only = bool(payload.get("required_only", True))
    try:
        items = await ozon_publisher.fetch_category_attributes(
            client_id,
            api_key,
            cat_id,
            type_id,
            base_url,
            required_only=required_only,
        )
    except ReleaseError as exc:
        return _ozon_unavailable(str(exc))
    return {
        "status": "ok",
        "description_category_id": cat_id,
        "type_id": type_id,
        "required_only": required_only,
        "count": len(items),
        "items": items,
        "marketplace_writes": False,
        "platform": "ozon",
    }


async def _listing_ozon_card(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only Ozon Seller product card status inspection."""
    from app.commerce import ozon_publisher
    from app.commerce.listing_release import ReleaseError

    try:
        client_id, api_key, base_url = _ozon_tool_credentials()
    except ReleaseError as exc:
        return _ozon_not_ready(str(exc))
    offer_id = str(payload["offer_id"]).strip()
    if not offer_id:
        return {
            "status": "invalid",
            "reason": "listing_ozon_offer_id_missing",
            "marketplace_writes": False,
            "platform": "ozon",
        }
    try:
        card = await ozon_publisher.fetch_ozon_product_card(
            client_id,
            api_key,
            offer_id,
            base_url=base_url,
        )
    except ReleaseError as exc:
        return _ozon_unavailable(str(exc))
    return {
        "status": "ok",
        "offer_id": offer_id,
        "card": card,
        "marketplace_writes": False,
        "platform": "ozon",
    }


def _app_version() -> str:
    try:
        from importlib.metadata import version

        return version("ecom-visual-backend")
    except Exception:
        return "0.1.0"


def _system_health(payload: dict[str, Any]) -> dict[str, Any]:
    """Local health placeholder: no DB, Redis or network probe is performed."""
    return {
        "status": "ok",
        "version": _app_version(),
        "time": datetime.now(timezone.utc).isoformat(),
        "database": "not_checked",
        "tool_count": len(TOOLS),
    }


def _evaluate_queue_capacity(
    *,
    active_jobs: int,
    queued_jobs: int,
    active_workflow_runs: int,
    active_collection_jobs: int,
    configured_max_jobs: int,
) -> dict[str, Any]:
    """Pure queue watermark calculation for capacity observability."""
    max_jobs = max(1, int(configured_max_jobs or 1))
    utilization = round(active_jobs / max_jobs, 3)
    if active_jobs == 0 and queued_jobs == 0 and active_workflow_runs == 0 and active_collection_jobs == 0:
        level = "idle"
    elif active_jobs >= max_jobs or queued_jobs >= max_jobs * 2:
        level = "saturated"
    else:
        level = "healthy"
    return {
        "status": "ok",
        "capacity_level": level,
        "active_jobs": active_jobs,
        "queued_jobs": queued_jobs,
        "active_workflow_runs": active_workflow_runs,
        "active_collection_jobs": active_collection_jobs,
        "configured_max_jobs": max_jobs,
        "utilization_ratio": utilization,
        "marketplace_writes": False,
    }


async def _system_queue_capacity(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only workspace render/workflow/collection queue watermark."""
    try:
        from sqlalchemy import func, select

        from app.config import get_settings
        from app.database import AsyncSessionLocal
        from app.models import CollectionJob, RenderTask, SkuProject, WorkflowRun
        from app.workbench.extras import load
        from app.workbench.workspaces import current_workspace_id
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "queue_capacity_module_not_available", "marketplace_writes": False}

    workspace_id = current_workspace_id()
    document = load()
    engine_max = int((document.get("engineConfig") or {}).get("max_concurrent_jobs") or 0)
    configured_max = engine_max or int(getattr(get_settings(), "arq_max_jobs", 1) or 1)
    try:
        async with AsyncSessionLocal() as session:
            active_jobs = int(
                await session.scalar(
                    select(func.count())
                    .select_from(RenderTask)
                    .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                    .where(
                        SkuProject.workspace_id == workspace_id,
                        RenderTask.status.in_(("RENDERING", "QA_CHECK")),
                    )
                )
                or 0
            )
            queued_jobs = int(
                await session.scalar(
                    select(func.count())
                    .select_from(RenderTask)
                    .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                    .where(
                        SkuProject.workspace_id == workspace_id,
                        RenderTask.status == "PENDING",
                    )
                )
                or 0
            )
            active_workflow_runs = int(
                await session.scalar(
                    select(func.count())
                    .select_from(WorkflowRun)
                    .where(
                        WorkflowRun.workspace_id == workspace_id,
                        WorkflowRun.status.in_(("RUNNING", "CANCELLING")),
                    )
                )
                or 0
            )
            active_collection_jobs = int(
                await session.scalar(
                    select(func.count())
                    .select_from(CollectionJob)
                    .where(
                        CollectionJob.workspace_id == workspace_id,
                        CollectionJob.status.in_(("QUEUED", "RUNNING")),
                    )
                )
                or 0
            )
    except Exception:
        return {"status": "not_ready", "reason": "queue_capacity_db_unavailable", "marketplace_writes": False}

    return {
        "workspace_id": workspace_id,
        **_evaluate_queue_capacity(
            active_jobs=active_jobs,
            queued_jobs=queued_jobs,
            active_workflow_runs=active_workflow_runs,
            active_collection_jobs=active_collection_jobs,
            configured_max_jobs=configured_max,
        ),
    }


async def _maintenance_retention_preview(payload: dict[str, Any]) -> dict[str, Any]:
    """Admin-only read-only workspace retention preview; never mutates records."""
    try:
        from app.database import AsyncSessionLocal
        from app.services.asset_lifecycle import preview_data_retention
        from app.workbench.workspaces import current_workspace_id
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "retention_module_not_available", "marketplace_writes": False}

    older_than_days = int(payload.get("older_than_days") or 30)
    try:
        async with AsyncSessionLocal() as session:
            summary = await preview_data_retention(
                session,
                workspace_id=current_workspace_id(),
                older_than_days=older_than_days,
            )
    except Exception:
        return {"status": "not_ready", "reason": "retention_db_unavailable", "marketplace_writes": False}

    return {"status": "ok", **summary, "marketplace_writes": False}


def _commerce_platform_preflight(payload: dict[str, Any]) -> dict[str, Any]:
    """Unified 5-platform read-only draft preflight (Amazon/TikTok/Ozon/MercadoLibre/Independent)."""
    platform = str(payload.get("platform") or "")
    draft = payload.get("draft")
    if not isinstance(draft, dict):
        draft = {}
    return preflight_platform_draft(
        platform,
        draft,
        market=payload.get("market"),
        store_ref=payload.get("store_ref"),
        currency=payload.get("currency"),
    )


_CREATIVE_MODEL_CONTRACTS: dict[str, dict[str, Any]] = {
    "comfy-image": {
        "model_id": "comfy-image",
        "kind": "image",
        "inputContract": {
            "required": ["positive_prompt"],
            "aspect_ratios": ["1:1", "4:3", "3:4", "16:9", "9:16"],
            "image_sizes": ["1K", "2K", "4K"],
            "max_reference_images": 20,
            "supports_optics": True,
            "supports_anti_text_leak": True,
        },
    },
    "gemini-nano-banana-3": {
        "model_id": "gemini-nano-banana-3",
        "kind": "image",
        "inputContract": {
            "required": ["positive_prompt"],
            "aspect_ratios": ["1:1", "4:3", "3:4", "16:9", "9:16"],
            "image_sizes": ["1K", "2K", "4K"],
            "max_reference_images": 14,
            "supports_optics": True,
            "supports_anti_text_leak": True,
        },
    },
    "kling-v2-video": {
        "model_id": "kling-v2-video",
        "kind": "video",
        "inputContract": {
            "required": ["positive_prompt", "first_frame_ref"],
            "aspect_ratios": ["16:9", "9:16", "1:1"],
            "durations_sec": ["5s", "8s", "10s"],
            "fps": [30, 60],
            "audio_mute_decibel": -60,
            "requires_selection_gate": True,
        },
    },
    "seedance-2.0": {
        "model_id": "seedance-2.0",
        "kind": "video",
        "inputContract": {
            "required": ["positive_prompt", "first_frame_ref"],
            "aspect_ratios": ["9:16", "16:9"],
            "durations_sec": ["5s", "8s", "10s"],
            "fps": [30],
            "requires_portrait_compliance": True,
            "requires_selection_gate": True,
        },
    },
    "3d-box-previs": {
        "model_id": "3d-box-previs",
        "kind": "previs",
        "inputContract": {
            "required": ["camera_config"],
            "view_modes": ["director", "camera"],
            "motion_presets": ["orbit", "push", "pull", "pan", "static"],
            "fps": [30, 60],
            "credit_cost": 0,
        },
    },
}


def _creative_model_contract(payload: dict[str, Any]) -> dict[str, Any]:
    """Return `get_model.inputContract` metadata without invoking generation."""
    model_id = str(payload.get("model_id") or "").strip()
    if model_id:
        contract = _CREATIVE_MODEL_CONTRACTS.get(model_id)
        if contract is None:
            raise ValueError(f"unknown_model_id:{model_id}")
        return {"status": "ok", "contract": contract, "marketplace_writes": False}
    return {
        "status": "ok",
        "contracts": list(_CREATIVE_MODEL_CONTRACTS.values()),
        "marketplace_writes": False,
    }


def _creative_stage_workflow_dry_run(payload: dict[str, Any]) -> dict[str, Any]:
    """Zero-credit `run=false` dry-run stage plan with Selection Gate & 5-platform preflight."""
    sku_code = str(payload.get("sku_code") or "SKU-DRAFT").strip()
    platforms = payload.get("platforms") or list(FIVE_PLATFORMS)
    image_count = int(payload.get("image_count") or 4)
    video_count = int(payload.get("video_count") or 1)
    include_selection_gate = bool(payload.get("include_selection_gate", True))
    stages = [
        {
            "stage": 1,
            "id": "stage_image_render",
            "title": "静图批量渲染",
            "node_count": image_count,
            "run": False,
            "estimated_credits": 0,
        },
        *(
            [
                {
                    "stage": 2,
                    "id": "selection_gate",
                    "title": "Selection Gate 人工选优硬暂停",
                    "top_k": min(2, max(1, image_count)),
                    "blocks_downstream_video_credits": True,
                    "run": False,
                }
            ]
            if include_selection_gate
            else []
        ),
        {
            "stage": 3 if include_selection_gate else 2,
            "id": "stage_video_director",
            "title": "视频生成与 -60dB 静音轨导出",
            "node_count": video_count,
            "run": False,
            "estimated_credits": 0,
        },
        {
            "stage": 4 if include_selection_gate else 3,
            "id": "stage_five_platform_preflight",
            "title": "5 平台草案预检",
            "platforms": [str(p) for p in platforms if str(p) in FIVE_PLATFORMS],
            "run": False,
            "marketplace_writes": False,
        },
    ]
    return {
        "status": "DRY_RUN_PLANNED",
        "run": False,
        "sku_code": sku_code,
        "stages": stages,
        "total_credits_charged": 0,
        "marketplace_writes": False,
    }


async def _intel_autonomous_state(payload: dict[str, Any]) -> dict[str, Any]:
    """Read-only snapshot of workspace autonomous ops policy, cycles, and decisions."""
    try:
        from app.intel.autonomous import get_state
        from app.workbench.workspaces import current_workspace_id
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "autonomous_module_not_available", "marketplace_writes": False}

    state = await get_state(current_workspace_id())
    return {"status": "ok", **state, "marketplace_writes": False}


def _commerce_market_profiles(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import market_profiles
    return market_profiles.list_markets(
        include_deferred=bool(payload.get("include_deferred", False)),
        platform=payload.get("platform"),
        region=payload.get("region"),
    )


async def _commerce_compliance_gate(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import enterprise_ledgers
    from app.workbench.workspaces import current_workspace_id
    return await enterprise_ledgers.evaluate_compliance_gate(
        current_workspace_id(),
        sku_code=str(payload.get("sku_code") or ""),
        market_id=str(payload.get("market_id") or ""),
        category=str(payload.get("category") or "general"),
        fulfillment_mode=str(payload.get("fulfillment_mode") or ""),
        as_of_date=payload.get("as_of_date"),
    )


async def _commerce_canonical_catalog(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import enterprise_ledgers
    from app.workbench.workspaces import current_workspace_id
    return await enterprise_ledgers.get_canonical_catalog(
        current_workspace_id(),
        canonical_sku=payload.get("canonical_sku"),
        market_id=payload.get("market_id"),
    )


async def _commerce_warehouse_lots(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import enterprise_ledgers
    from app.workbench.workspaces import current_workspace_id
    return await enterprise_ledgers.get_warehouse_report(
        current_workspace_id(),
        canonical_sku=payload.get("canonical_sku"),
        market_id=payload.get("market_id"),
        daily_sales_velocity=payload.get("daily_sales_velocity"),
        fifo_preview_sku=payload.get("fifo_preview_sku"),
        fifo_preview_qty=payload.get("fifo_preview_qty"),
    )


def _commerce_packing_plan(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import shipping_models, shipping_packing
    cartons = payload.get("cartons") or [
        shipping_models.model_payload(m) for m in (payload.get("model_ids") or ["carton-s", "carton-m", "carton-l"])
    ]
    plans = shipping_packing.candidates(payload.get("items"), cartons, max_boxes=int(payload.get("max_boxes") or 20))
    return {"candidate_count": len(plans), "best_plan": plans[0] if plans else None, "candidates": plans[:5], "marketplace_writes": False}


async def _commerce_north_star_scorecard(payload: dict[str, Any]) -> dict[str, Any]:
    from app.commerce import enterprise_ledgers
    from app.database import AsyncSessionLocal
    from app.workbench.workspaces import current_workspace_id
    async with AsyncSessionLocal() as session:
        return await enterprise_ledgers.compute_north_star_scorecard(
            session,
            current_workspace_id(),
            window_days=int(payload.get("window_days") or 30),
        )


async def _intel_autonomous_sweep(payload: dict[str, Any]) -> dict[str, Any]:
    """Controlled read-only dry-run autonomous sweep evaluation across 5 platforms."""
    try:
        from app.database import AsyncSessionLocal
        from app.intel.autonomous import run_autonomous_sweep
        from app.workbench.workspaces import current_user_id, current_workspace_id, current_workspace_role
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "autonomous_module_not_available", "marketplace_writes": False}

    platforms = payload.get("platforms")
    async with AsyncSessionLocal() as session:
        result = await run_autonomous_sweep(
            session,
            workspace_id=current_workspace_id(),
            actor_id=current_user_id() or "mcp",
            actor_role=current_workspace_role() or "editor",
            platforms=list(platforms) if isinstance(platforms, list) else None,
            dry_run=True,
        )
    return {"status": "ok", **result, "marketplace_writes": False}


_V1_TOOLS: tuple[AgentTool, ...] = (
    AgentTool(
        name="commerce.unit_economics",
        title="单位经济测算",
        description=(
            "按调用方提供的售价与成本项计算贡献毛利草稿。缺参数返回 HOLD + missing，"
            "不填默认值，也不写平台。"
        ),
        input_schema=ops.input_schema(ops.UNIT_FIELDS),
        required_role="viewer",
        readonly=True,
        handler=ops.unit_economics,
    ),
    AgentTool(
        name="commerce.restock_plan",
        title="补货测算",
        description=(
            "基于观察窗口的库存覆盖与补货量草稿。零销量返回 no_demand_observed，"
            "不创建采购单。"
        ),
        input_schema=ops.input_schema(ops.STOCK_FIELDS),
        required_role="viewer",
        readonly=True,
        handler=ops.restock_plan,
    ),
    AgentTool(
        name="commerce.input_schema",
        title="运营计算输入 schema",
        description="暴露单位经济/补货测算的 JSON Schema，供 agent 或表单生成器构造参数。",
        input_schema={
            "type": "object",
            "properties": {
                "domain": {
                    "type": "string",
                    "enum": ["unit_economics", "restock_plan"],
                    "description": "只取一个域的 schema；省略则返回全部。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_input_schema,
    ),
    AgentTool(
        name="listing.preflight",
        title="上架预检",
        description=(
            "按目标平台必填项逐条预检上架草稿，不联网、不需要凭据；返回全部问题码，"
            "ok=false 表示未通过。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "platform": {
                    "type": "string",
                    "enum": ["ozon"],
                    "description": "目标平台，目前只支持 ozon。",
                },
                "draft": {
                    "type": "object",
                    "additionalProperties": True,
                    "description": "待预检的上架草稿（offer_id/title/price/...）。",
                },
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_listing_preflight,
    ),
    AgentTool(
        name="intel.brief",
        title="运营简报",
        description=(
            "工作区运营简报：产能/质量/队列/上架/采集数字与建议列表。只读，"
            "不执行任何建议；未装配 intel 时返回 not_ready 而不是抛异常。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "window_hours": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 168,
                    "description": "统计窗口（小时），默认 24。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_intel_brief,
    ),
    AgentTool(
        name="intel.effect",
        title="建议效果",
        description=(
            "过去 N 天每次执行建议后的回收率（按规则聚合）：多少被重试的任务重新达标。"
            "只读，用来判断哪条建议值得继续信。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "days": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 90,
                    "description": "回看窗口（天），默认 7。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_intel_effect,
    ),
    AgentTool(
        name="intel.readiness",
        title="配置就绪检查",
        description="检查哪些平台能力已配置、哪些环境变量缺失及解锁效果；只读不改配置。",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role="viewer",
        readonly=True,
        handler=_intel_readiness,
    ),
    AgentTool(
        name="listing.ozon_lookup",
        title="Ozon 类目查询",
        description="按关键词只读检索 Ozon 官方类目树的 description_category_id 与 type_id。",
        input_schema={
            "type": "object",
            "properties": {
                "query": {"type": "string", "maxLength": 120, "description": "品类关键词，如 шарф / scarf。"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "最大返回条数，默认 20。"},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_listing_ozon_lookup,
    ),
    AgentTool(
        name="listing.ozon_attributes",
        title="Ozon 类目属性查询",
        description="只读查询 Ozon 指定类目与类型的必填/全部商品属性及 dictionary_id。",
        input_schema={
            "type": "object",
            "required": ["description_category_id", "type_id"],
            "properties": {
                "description_category_id": {"type": "integer", "minimum": 1},
                "type_id": {"type": "integer", "minimum": 1},
                "required_only": {"type": "boolean", "description": "是否只返回必填属性，默认 true。"},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_listing_ozon_attributes,
    ),
    AgentTool(
        name="listing.ozon_card",
        title="Ozon 商品卡只读核对",
        description="按 offer_id 只读核对 Ozon 后台商品卡的 product_id、图片数量与包装尺寸/重量。",
        input_schema={
            "type": "object",
            "required": ["offer_id"],
            "properties": {
                "offer_id": {"type": "string", "minLength": 1, "maxLength": 120},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_listing_ozon_card,
    ),
    AgentTool(
        name="system.queue_capacity",
        title="队列与并发容量水位",
        description="只读查询当前工作区的渲染任务、工作流运行与采集队列活跃水位及并发上限利用率。",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role="viewer",
        readonly=True,
        handler=_system_queue_capacity,
    ),
    AgentTool(
        name="maintenance.retention_preview",
        title="历史数据保留策略预览",
        description="管理员只读统计当前工作区超过保留窗口的可清理终态运行数与受保护审计/快照计数，不执行删除。",
        input_schema={
            "type": "object",
            "properties": {
                "older_than_days": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 3650,
                    "description": "保留窗口（天），默认 30。",
                }
            },
            "additionalProperties": False,
        },
        required_role="admin",
        readonly=True,
        handler=_maintenance_retention_preview,
    ),
    AgentTool(
        name="commerce.platform_preflight",
        title="五平台统一上架草案预检",
        description=(
            "面向 Amazon / TikTok / Ozon / 美客多 / 独立站的统一只读草案预检，校验标题、配图、价格、币种与 SKU；"
            "不写平台、不猜默认值。"
        ),
        input_schema={
            "type": "object",
            "required": ["platform", "draft"],
            "properties": {
                "platform": {
                    "type": "string",
                    "enum": ["amazon", "tiktok", "ozon", "mercadolibre", "independent"],
                    "description": "目标跨境平台。",
                },
                "market": {"type": "string", "maxLength": 16},
                "store_ref": {"type": "string", "maxLength": 120},
                "currency": {"type": "string", "pattern": "^[A-Z]{3}$"},
                "draft": {"type": "object", "additionalProperties": True},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_platform_preflight,
    ),
    AgentTool(
        name="creative.model_contract",
        title="创意模型输入契约查询",
        description="只读查询生图/视频/3D白模模型的 inputContract（比例、时长、参考图上限与安全锁要求）。",
        input_schema={
            "type": "object",
            "properties": {
                "model_id": {
                    "type": "string",
                    "maxLength": 80,
                    "description": "可选模型 ID；省略则返回全部模型契约。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_creative_model_contract,
    ),
    AgentTool(
        name="creative.stage_workflow_dry_run",
        title="工作流零积分预演编排",
        description="执行 run=false 预编排演练（静图 -> Selection Gate -> 视频 -> 5 平台预检），零积分消耗且不落库。",
        input_schema={
            "type": "object",
            "properties": {
                "sku_code": {"type": "string", "maxLength": 100},
                "image_count": {"type": "integer", "minimum": 1, "maximum": 20},
                "video_count": {"type": "integer", "minimum": 0, "maximum": 10},
                "include_selection_gate": {"type": "boolean"},
                "platforms": {
                    "type": "array",
                    "items": {
                        "type": "string",
                        "enum": ["amazon", "tiktok", "ozon", "mercadolibre", "independent"],
                    },
                },
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_creative_stage_workflow_dry_run,
    ),
    AgentTool(
        name="intel.autonomous_state",
        title="自主运营策略与台账状态",
        description="只读查看当前工作区的自主托管策略、最近巡检周期与待四眼审批草案。",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role="viewer",
        readonly=True,
        handler=_intel_autonomous_state,
    ),
    AgentTool(
        name="intel.autonomous_sweep",
        title="自主运营巡检预演",
        description="以只读 dry_run 模式评估 5 平台合规、毛利警戒与草案就绪情况，不写库不写平台。",
        input_schema={
            "type": "object",
            "properties": {
                "platforms": {
                    "type": "array",
                    "items": {
                        "type": "string",
                        "enum": ["amazon", "tiktok", "ozon", "mercadolibre", "independent"],
                    },
                }
            },
            "additionalProperties": False,
        },
        required_role="editor",
        readonly=True,
        handler=_intel_autonomous_sweep,
    ),
    AgentTool(
        name="commerce.market_profiles",
        title="多区域市场档案与税制合规库",
        description="只读列出 Ozon/Amazon/TikTok/美客多/独立站等 13 个区域市场档案、履约模式、税制与合规红线。",
        input_schema={
            "type": "object",
            "properties": {
                "include_deferred": {"type": "boolean"},
                "platform": {"type": "string", "maxLength": 40},
                "region": {"type": "string", "maxLength": 16},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_market_profiles,
    ),
    AgentTool(
        name="commerce.compliance_gate",
        title="SKU × 市场合规证照硬门禁",
        description="只读结合工作区合规证照金库与目标市场规则，检查 SKU 上架所需的必填证照与到期状态（缺失/过期直接拦截）。",
        input_schema={
            "type": "object",
            "required": ["sku_code", "market_id", "category", "fulfillment_mode"],
            "properties": {
                "sku_code": {"type": "string", "maxLength": 128},
                "market_id": {"type": "string", "maxLength": 64},
                "category": {"type": "string", "maxLength": 64},
                "fulfillment_mode": {"type": "string", "maxLength": 64},
                "as_of_date": {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_compliance_gate,
    ),
    AgentTool(
        name="commerce.canonical_catalog",
        title="多站点统一主商品目录",
        description="只读查看 1 个主 SKU 映射到多平台多站点的 Canonical 目录及实时合规就绪度。",
        input_schema={
            "type": "object",
            "properties": {
                "canonical_sku": {"type": "string", "maxLength": 128},
                "market_id": {"type": "string", "maxLength": 64},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_canonical_catalog,
    ),
    AgentTool(
        name="commerce.warehouse_lots",
        title="多仓 FIFO 到岸成本与库存健康",
        description="只读查询多仓批次精确到岸成本、在途头程、FIFO 摊销试算及 Amazon FBA 28 天低库存费风险。",
        input_schema={
            "type": "object",
            "properties": {
                "canonical_sku": {"type": "string", "maxLength": 128},
                "market_id": {"type": "string", "maxLength": 64},
                "daily_sales_velocity": {"type": "string", "maxLength": 32},
                "fifo_preview_sku": {"type": "string", "maxLength": 128},
                "fifo_preview_qty": {"type": "integer", "minimum": 1, "maximum": 10000000},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_warehouse_lots,
    ),
    AgentTool(
        name="commerce.packing_plan",
        title="3D 智能装箱方案计算",
        description="只读基于精确分数几何算法计算多 SKU 装入纸箱或集装箱的 3D 装箱候选与体积利用率。",
        input_schema={
            "type": "object",
            "required": ["items"],
            "properties": {
                "items": {"type": "array"},
                "model_ids": {"type": "array"},
                "max_boxes": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_packing_plan,
    ),
    AgentTool(
        name="commerce.north_star_scorecard",
        title="8 项北极星 KPI 与 M1/M2/M3 放行记分卡",
        description="只读汇总结算后净贡献、资金占用、端到端自动化率、重复外部动作硬红线等 8 项北极星指标与 M1/M2/M3 放行状态。",
        input_schema={
            "type": "object",
            "properties": {"window_days": {"type": "integer", "minimum": 1, "maximum": 365}},
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_north_star_scorecard,
    ),
    AgentTool(
        name="system.health",
        title="工具面健康",
        description="本工具面的版本、时间与数据库占位状态；不做真实探活，不写库。",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role="viewer",
        readonly=True,
        handler=_system_health,
    ),
)

TOOLS: dict[str, AgentTool] = {tool.name: tool for tool in _V1_TOOLS}


def get_tool(name: str) -> AgentTool | None:
    return TOOLS.get(name)


def list_tool_definitions() -> list[dict[str, Any]]:
    return [tool.definition() for tool in TOOLS.values()]


def _is_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        return False
    if isinstance(value, Decimal):
        return value.is_finite()
    if isinstance(value, float):
        return value == value and value not in (float("inf"), float("-inf"))
    return True


def _is_integer(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, Decimal):
        return value.is_finite() and value == value.to_integral_value()
    if isinstance(value, float):
        return value.is_integer()
    return False


def _matches_type(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return _is_integer(value)
    if expected == "number":
        return _is_number(value)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    return True


def _validate_value(
    value: Any,
    schema: dict[str, Any],
    path: str,
    errors: list[str],
) -> None:
    expected = schema.get("type")
    if isinstance(expected, str) and not _matches_type(value, expected):
        errors.append(f"{path}: expected_{expected}")
        return

    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: value_not_allowed")
        return

    if isinstance(value, str):
        pattern = schema.get("pattern")
        if isinstance(pattern, str) and not re.fullmatch(pattern, value):
            errors.append(f"{path}: pattern_mismatch")
            return
        minimum_length = schema.get("minLength")
        if isinstance(minimum_length, int) and len(value) < minimum_length:
            errors.append(f"{path}: too_short")
        maximum_length = schema.get("maxLength")
        if isinstance(maximum_length, int) and len(value) > maximum_length:
            errors.append(f"{path}: too_long")

    if expected in {"number", "integer"}:
        minimum = schema.get("minimum")
        if minimum is not None and value < minimum:
            errors.append(f"{path}: below_minimum")
        maximum = schema.get("maximum")
        if maximum is not None and value > maximum:
            errors.append(f"{path}: above_maximum")

    if expected == "object":
        properties = schema.get("properties")
        if not isinstance(properties, dict):
            properties = {}
        for key in schema.get("required") or []:
            if key not in value:
                errors.append(f"{path}.{key}: required")
        for key, property_schema in properties.items():
            if key in value and isinstance(property_schema, dict):
                _validate_value(value[key], property_schema, f"{path}.{key}", errors)
        if schema.get("additionalProperties") is False:
            for key in sorted(value):
                if key not in properties:
                    errors.append(f"{path}.{key}: unexpected_property")

    if expected == "array":
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                _validate_value(item, items, f"{path}[{index}]", errors)


def validate_arguments(schema: dict[str, Any], payload: Any) -> list[str]:
    """Minimal JSON-Schema gate (v1 schemas only); returns human-readable problems."""
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["$: expected_object"]
    _validate_value(payload, schema, "$", errors)
    return errors
