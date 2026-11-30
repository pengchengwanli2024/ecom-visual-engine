"""运营域只读接口。所有路径位于 /api/commerce/*，由全局鉴权中间件保护。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, StrictFloat, StrictInt

from app.commerce import operations as ops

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
    }
