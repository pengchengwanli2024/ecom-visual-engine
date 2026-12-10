"""Operations intelligence endpoints (/api/intel).

Reads are workspace-scoped and side-effect free. The single mutating endpoint
(`apply`) only runs allow-listed actions, re-checks the live state first, and
writes a business-level audit row.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db_session
from app.intel import actions, collect, digest
from app.intel.brief import render_markdown
from app.models import utc_now
from app.workbench.workspaces import current_user_id, current_workspace_id, current_workspace_role

router = APIRouter(prefix="/api/intel", tags=["intel"])


class ReportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    window_hours: int = Field(default=24, ge=1, le=168)


class PushReportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_delivery_id: str | None = Field(default=None, min_length=1, max_length=36)


class ApplyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    window_hours: int = Field(default=24, ge=1, le=168)


def _arq(request: Request) -> Any:
    return getattr(request.app.state, "arq_pool", None)


@router.get("/brief")
async def get_brief(
    window_hours: int = Query(default=24, ge=1, le=168),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """当下的产能/质量/队列/上架/采集快照和建议。缺数据返回 null，不返回 0。"""
    return await collect.build_brief(
        session,
        workspace_id=current_workspace_id(),
        window_hours=window_hours,
    )


@router.get("/suggestions")
async def get_suggestions(
    window_hours: int = Query(default=24, ge=1, le=168),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    brief = await collect.build_brief(
        session,
        workspace_id=current_workspace_id(),
        window_hours=window_hours,
    )
    return {
        "generated_at": brief.get("generated_at"),
        "window_hours": brief.get("window_hours"),
        "items": brief.get("suggestions") or [],
    }


@router.post("/suggestions/{suggestion_id}/apply")
async def apply_suggestion(
    suggestion_id: str,
    request: Request,
    body: ApplyBody | None = None,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """执行一条已允许的重试建议。建议失效返回 409。

    `window_hours` 必须和产生这条建议时的窗口一致，否则重算结果对不上会返回 409。
    """
    window_hours = body.window_hours if body is not None else 24
    try:
        result = await collect.apply_suggestion(
            session,
            suggestion_id,
            workspace_id=current_workspace_id(),
            window_hours=window_hours,
            arq=_arq(request),
            actor_id=current_user_id(),
            actor_role=current_workspace_role(),
        )
        # apply_suggestion wrote the business-level audit row for this request.
        request.state.audit_written = True
        return result
    except actions.ActionError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@router.get("/readiness")
async def get_readiness() -> dict[str, Any]:
    """哪些能力被缺配置挡住、缺哪个环境变量、补上之后能做什么。"""
    from app.config import get_settings
    from app.intel.readiness import evaluate_settings

    return evaluate_settings(get_settings())


@router.get("/effect")
async def get_effect(
    days: int = Query(default=7, ge=1, le=90),
    limit: int = Query(default=100, ge=1, le=500),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """过去 N 天内每次 `apply` 的回收率（按规则聚合），用来淘汰无效建议。"""
    return await collect.effect_report(
        session,
        workspace_id=current_workspace_id(),
        days=days,
        limit=limit,
    )


@router.get("/reports")
async def list_reports(
    limit: int = Query(default=20, ge=1, le=100),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    rows = await collect.list_reports(session, workspace_id=current_workspace_id(), limit=limit)
    now = utc_now()
    items = []
    for row in rows:
        delivery = digest.public_delivery((row.payload_json or {}).get("delivery"), now)
        items.append({
            "id": row.id,
            "generated_at": row.generated_at.isoformat() if row.generated_at else None,
            "window_hours": row.window_hours,
            "created_by": row.created_by,
            "restore_held_at": row.restore_held_at.isoformat() if row.restore_held_at else None,
            "summary": row.summary_json or {},
            "delivery": delivery,
            "already_sent": digest.verified_delivery(delivery),
        })
    return {"items": items}


@router.post("/reports", status_code=201)
async def create_report(
    body: ReportBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    report = await collect.create_report(
        session,
        workspace_id=current_workspace_id(),
        window_hours=body.window_hours,
        created_by=current_user_id(),
    )
    return {
        "id": report.id,
        "generated_at": report.generated_at.isoformat() if report.generated_at else None,
        "window_hours": report.window_hours,
        "markdown": report.markdown,
        "summary": report.summary_json or {},
    }


@router.post("/reports/{report_id}/push")
async def push_report(
    report_id: str,
    request: Request,
    body: PushReportBody | None = None,
    force: bool = Query(default=False, description="按指定回执显式重发已送达日报"),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Push to the configured relay and return its verified delivery status."""
    result = await collect.push_report_digest(
        session,
        report_id,
        workspace_id=current_workspace_id(),
        actor_id=current_user_id(),
        actor_role=current_workspace_role(),
        force=force,
        expected_delivery_id=body.expected_delivery_id if body is not None else None,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="intel_report_not_found")
    request.state.audit_written = True
    return result


@router.get("/reports/{report_id}")
async def get_report(
    report_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    report = await collect.get_report(session, report_id, workspace_id=current_workspace_id())
    if report is None:
        raise HTTPException(status_code=404, detail="intel_report_not_found")
    payload = dict(report.payload_json or {})
    if "delivery" in payload:
        payload["delivery"] = digest.public_delivery(payload["delivery"], utc_now())
    return {
        "id": report.id,
        "generated_at": report.generated_at.isoformat() if report.generated_at else None,
        "window_hours": report.window_hours,
        "markdown": report.markdown,
        "summary": report.summary_json or {},
        "payload": payload,
        "restore_held_at": report.restore_held_at.isoformat() if report.restore_held_at else None,
    }


@router.get("/render-preview")
async def render_preview(
    window_hours: int = Query(default=24, ge=1, le=168),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """调试用：返回和日报同源的 Markdown，不落库。"""
    brief = await collect.build_brief(
        session,
        workspace_id=current_workspace_id(),
        window_hours=window_hours,
    )
    return {"markdown": render_markdown(brief), "summary": collect.summarize(brief)}
