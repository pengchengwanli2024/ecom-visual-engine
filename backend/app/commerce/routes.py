"""运营域只读接口。所有路径位于 /api/commerce/*，由全局鉴权中间件保护。"""
from __future__ import annotations

from collections import Counter, defaultdict
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, StrictFloat, StrictInt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce import operations as ops
from app.database import get_db_session
from app.models import SkuProject
from app.workbench.workspaces import current_workspace_id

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


def _cost_view(sku: SkuProject) -> dict[str, Any]:
    profile = dict(sku.cost_profile or {})
    return {
        "sku_id": sku.id,
        "sku_code": sku.sku_code,
        "product_name": sku.product_name,
        "cost_profile": profile or None,
        "economics": ops.unit_economics(profile) if profile else None,
    }


async def _workspace_sku(session: AsyncSession, sku_id: str) -> SkuProject | None:
    return (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()


@router.get("/sku-costs")
async def list_sku_costs(session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    """每个 SKU 的成本档案与当前毛利；没录就返回 null，不返回 0。"""
    rows = (
        await session.execute(
            select(SkuProject)
            .where(SkuProject.workspace_id == current_workspace_id())
            .order_by(SkuProject.created_at.desc())
            .limit(500)
        )
    ).scalars()
    items = []
    for sku in rows:
        try:
            items.append(_cost_view(sku))
        except ValueError:
            items.append({
                "sku_id": sku.id,
                "sku_code": sku.sku_code,
                "product_name": sku.product_name,
                "cost_profile": dict(sku.cost_profile or {}),
                "economics": {"status": "INVALID", "missing": [], "review_required": True,
                              "marketplace_writes": False},
            })
    return {"items": items}


class CostCsvBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    csv: str


@router.get("/sku-costs/export")
async def export_sku_costs(session: AsyncSession = Depends(get_db_session)) -> Response:
    """把当前工作区所有 SKU 的成本档案导出成 CSV（未填的行留空，可直接回填）。"""
    from fastapi.responses import PlainTextResponse

    from app.commerce.cost_csv import to_csv

    rows = (
        await session.execute(
            select(SkuProject)
            .where(SkuProject.workspace_id == current_workspace_id())
            .order_by(SkuProject.sku_code)
            .limit(2000)
        )
    ).scalars()
    items = [{"sku_code": sku.sku_code, "cost_profile": dict(sku.cost_profile or {})} for sku in rows]
    return PlainTextResponse(
        to_csv(items),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="sku-costs.csv"'},
    )


@router.post("/sku-costs/import")
async def import_sku_costs(
    body: CostCsvBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """按 sku_code 批量写入成本档案；坏行逐条报告，不影响好行。"""
    from app.commerce.cost_csv import CostCsvError, merge_profile, parse_rows

    try:
        parsed = parse_rows(body.csv)
    except CostCsvError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    codes = Counter(row["sku_code"] for row in parsed if row["profile"])
    by_code: dict[str, list[SkuProject]] = defaultdict(list)
    if codes:
        rows = (
            await session.execute(
                select(SkuProject)
                .where(SkuProject.workspace_id == current_workspace_id(), SkuProject.sku_code.in_(codes))
                .order_by(SkuProject.id)
                .with_for_update()
            )
        ).scalars()
        for sku in rows:
            by_code[sku.sku_code].append(sku)

    applied = 0
    skipped = 0
    results: list[dict[str, Any]] = []
    for item in parsed:
        code = item["sku_code"]
        error = item["error"]
        updates = item["profile"]
        if error is None and updates:
            matches = by_code[code]
            if codes[code] > 1:
                error = "csv_duplicate_sku"
            elif not matches:
                error = "sku_not_found"
            elif len(matches) > 1:
                error = "sku_code_ambiguous"
            else:
                sku = matches[0]
                try:
                    profile = merge_profile(sku.cost_profile, updates)
                except ValueError as exc:
                    error = str(exc)
                else:
                    if profile != sku.cost_profile:
                        sku.cost_profile = profile
                        applied += 1
                    else:
                        skipped += 1
        elif error is None:
            skipped += 1
        results.append({"line": item["line"], "sku_code": code, "ok": error is None, "error": error})
    await session.commit()
    return {"applied": applied, "skipped": skipped, "total": len(results), "rows": results}


@router.get("/sku-costs/{sku_id}")
async def get_sku_cost(sku_id: str, session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    sku = await _workspace_sku(session, sku_id)
    if sku is None:
        raise HTTPException(status_code=404, detail="sku_not_found")
    try:
        return _cost_view(sku)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"sku_cost_invalid: {exc}") from exc


@router.put("/sku-costs/{sku_id}")
async def put_sku_cost(
    sku_id: str,
    body: UnitEconomicsBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """保存成本档案（部分字段合法，缺项会算 HOLD）。非法数值直接 400。"""
    payload = body.model_dump(exclude_none=True)
    try:
        # 不完整是允许的（会算 HOLD），但填了的字段必须合法。
        ops.validate_partial(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"sku_cost_invalid: {exc}") from exc
    sku = await _workspace_sku(session, sku_id)
    if sku is None:
        raise HTTPException(status_code=404, detail="sku_not_found")
    sku.cost_profile = payload
    await session.commit()
    await session.refresh(sku)
    return _cost_view(sku)


@router.delete("/sku-costs/{sku_id}")
async def delete_sku_cost(sku_id: str, session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    sku = await _workspace_sku(session, sku_id)
    if sku is None:
        raise HTTPException(status_code=404, detail="sku_not_found")
    sku.cost_profile = None
    await session.commit()
    return {"sku_id": sku.id, "cost_profile": None, "deleted": True}


@router.get("/schemas")
async def schemas() -> dict[str, Any]:
    """暴露输入 schema，供前端与 MCP 客户端生成表单。"""
    return {
        "unit_economics": ops.input_schema(ops.UNIT_FIELDS),
        "restock_plan": ops.input_schema(ops.STOCK_FIELDS),
    }
