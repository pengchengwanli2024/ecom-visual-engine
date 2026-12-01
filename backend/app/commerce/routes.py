"""运营域只读接口。所有路径位于 /api/commerce/*，由全局鉴权中间件保护。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce import operations as ops
from app.commerce.listing_prep import PrepError, evaluate_listing_prep, load_sku_matrix
from app.commerce.operating_contract import (
    catalogue,
    failed_page_keeps_evidence,
    transition_attention,
)
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce", tags=["commerce"])
StrictNumber = StrictFloat | StrictInt


class UnitEconomicsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 全部可选：缺什么就 HOLD 什么，不用默认值代替
    currency: str | None = None
    price: StrictNumber | None = None
    purchase_cost: StrictNumber | None = None
    domestic_shipping: StrictNumber | None = None
    packaging: StrictNumber | None = None
    fulfillment_cost: StrictNumber | None = None
    electronic_fee: StrictNumber | None = None
    commission_rate: StrictNumber | None = None
    payment_rate: StrictNumber | None = None
    return_rate: StrictNumber | None = None
    ad_rate: StrictNumber | None = None


class RestockBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    available: StrictInt | None = None
    sold_units: StrictInt | None = None
    window_days: StrictInt | None = None
    lead_time_days: StrictInt | None = None
    safety_days: StrictInt | None = None
    pack_size: StrictInt | None = None


def _run(fn, payload: dict[str, Any]) -> dict[str, Any]:
    try:
        return fn(payload)
    except ValueError as exc:
        # 非法输入是 400，不是 500：调用方要能看见哪个字段不合法
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/unit-economics")
async def unit_economics(body: UnitEconomicsBody) -> dict[str, Any]:
    """贡献毛利草稿。缺参数返回 HOLD + missing，不返回 0。"""
    return _run(ops.unit_economics, body.model_dump(exclude_none=True))


@router.post("/restock-plan")
async def restock_plan(body: RestockBody) -> dict[str, Any]:
    """补货测算草稿。零销量返回 no_demand_observed。"""
    return _run(ops.restock_plan, body.model_dump(exclude_none=True))


@router.get("/schemas")
async def schemas() -> dict[str, Any]:
    """暴露输入 schema，供前端与 MCP 客户端生成表单。"""
    return {
        "unit_economics": ops.input_schema(ops.UNIT_FIELDS),
        "restock_plan": ops.input_schema(ops.STOCK_FIELDS),
        "operating_contract": catalogue(),
    }


@router.get("/contract")
async def operating_contract() -> dict[str, Any]:
    """运营词表。前端以后只消费这里的值，不另起显示用枚举。"""
    return catalogue()


class AttentionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: str = Field(min_length=1, max_length=32)
    action: str = Field(min_length=1, max_length=32)
    actor_id: str | None = Field(default=None, max_length=64)
    reason: str | None = Field(default=None, max_length=1000)


class ListingPrepBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pack: dict[str, Any]
    evidence_page: dict[str, Any] | None = None


def _principal(request: Request) -> tuple[str, str]:
    user = getattr(request.state, "workbench_user", None) or {}
    workspace_id = str(getattr(request.state, "workspace_id", "") or "")
    user_id = str(user.get("id") or "")
    if not workspace_id or not user_id:
        raise HTTPException(status_code=401, detail="authentication_required")
    return workspace_id, user_id


@router.post("/attention")
async def attention(body: AttentionBody, request: Request) -> dict[str, Any]:
    """推进失败或待办的注意力。已读和已知晓不会变成已解决，也不发送消息。"""
    _principal(request)
    try:
        return transition_attention(
            body.state,
            body.action,
            actor_id=body.actor_id,
            reason=body.reason,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/listing-prep/evaluate")
async def evaluate_prep(
    body: ListingPrepBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """对照矩阵行和视觉产物哈希评估准备包。不写入平台，不创建采购单。"""
    workspace_id, _ = _principal(request)
    try:
        sku_row, artifacts = await load_sku_matrix(session, workspace_id, body.pack)
        result = evaluate_listing_prep(body.pack, sku_row=sku_row, artifacts=artifacts)
        if body.evidence_page is not None:
            existing = body.pack.get("evidence")
            result["evidence_protection"] = failed_page_keeps_evidence(
                existing, body.evidence_page
            )
        return result
    except PrepError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
