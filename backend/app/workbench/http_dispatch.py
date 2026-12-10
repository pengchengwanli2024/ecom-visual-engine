"""Durable reservations and review for outgoing workflow writes."""

from datetime import timedelta
from hashlib import sha256
from uuid import uuid4

from httpx import URL
from sqlalchemy import and_, delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal
from app.models import AuditEvent, WorkflowHttpDispatch, WorkflowRun, utc_now
from app.workbench.workspaces import current_user_id, current_workspace_id, current_workspace_role


HTTP_WRITE_TIMEOUT = 10
INTERRUPTED_WRITE_REVIEW_DELAY = timedelta(seconds=HTTP_WRITE_TIMEOUT * 3)


async def reserve_http_write(
    *, sku_id: str, node_id: str, run_id: str | None, method: str, url: str, retry_id: str | None = None,
) -> tuple[WorkflowHttpDispatch | None, bool]:
    parsed = URL(url)
    host = parsed.host.rstrip(".")
    target = str(parsed.copy_with(host=host, query=None, fragment=None))
    if parsed.path == "/":
        target = target.rstrip("/") + "/"
    target_hash = sha256(target.encode()).hexdigest()
    request_id = str(uuid4())
    workspace_id = current_workspace_id()
    async with AsyncSessionLocal.begin() as session:
        if retry_id:
            # Consume the reviewed reservation atomically with the new dispatch intent.
            reviewed = await session.scalar(select(WorkflowHttpDispatch).where(
                WorkflowHttpDispatch.id == retry_id, WorkflowHttpDispatch.workspace_id == workspace_id,
                WorkflowHttpDispatch.sku_id == sku_id, WorkflowHttpDispatch.node_id == node_id,
                WorkflowHttpDispatch.target_sha256 == target_hash, WorkflowHttpDispatch.method == method,
            ).with_for_update())
            if reviewed is None:
                return None, False
            await session.delete(reviewed)
            await session.flush()
        claim = insert(WorkflowHttpDispatch).values(
            id=request_id, workspace_id=workspace_id, sku_id=sku_id, run_id=run_id,
            actor_id=current_user_id(), node_id=node_id[:120], target_sha256=target_hash,
            target_host=host, method=method,
        ).on_conflict_do_update(
            constraint="uq_workflow_http_dispatch_target",
            set_={"target_sha256": target_hash},
        ).returning(WorkflowHttpDispatch)
        receipt = (await session.scalars(claim)).one()
        return receipt, receipt.id == request_id


async def finish_http_write(session: AsyncSession, receipt_id: str, *, confirmed: bool) -> None:
    receipt = WorkflowHttpDispatch.id == receipt_id
    if confirmed:
        await session.execute(delete(WorkflowHttpDispatch).where(receipt))
    else:
        await session.execute(update(WorkflowHttpDispatch).where(receipt).values(returned_at=utc_now()))


def _awaiting_response(receipt: WorkflowHttpDispatch) -> bool:
    return receipt.returned_at is None and receipt.started_at > utc_now() - INTERRUPTED_WRITE_REVIEW_DELAY


async def list_http_writes(session: AsyncSession, sku_id: str) -> list[dict]:
    rows = await session.execute(select(WorkflowHttpDispatch, WorkflowRun.checkpoint_json).outerjoin(
        WorkflowRun, and_(WorkflowRun.id == WorkflowHttpDispatch.run_id,
                          WorkflowRun.workspace_id == WorkflowHttpDispatch.workspace_id,
                          WorkflowRun.sku_id == WorkflowHttpDispatch.sku_id),
    ).where(WorkflowHttpDispatch.workspace_id == current_workspace_id(), WorkflowHttpDispatch.sku_id == sku_id)
        .order_by(WorkflowHttpDispatch.started_at.desc()))
    is_admin = current_workspace_role() == "admin"
    actor = current_user_id()
    result = []
    for row, checkpoint in rows:
        checkpoint = checkpoint or {}
        awaiting = _awaiting_response(row)
        reviewed = (checkpoint.get("http_retry") or {}).get("request_id") == row.id
        restored_hold = bool(checkpoint.get("restore_http_review_required"))
        result.append({
            "request_id": row.id, "sku_id": row.sku_id, "run_id": row.run_id, "node_id": row.node_id,
            "target_host": row.target_host, "method": row.method, "started_at": row.started_at.isoformat(),
            "awaiting_response": awaiting, "resume_ready": reviewed and not restored_hold,
            "restored_hold": restored_hold,
            "can_review": bool(actor and is_admin and row.actor_id != actor and not awaiting
                               and (not reviewed or restored_hold)),
        })
    return result


async def record_http_write_not_applied(
    session: AsyncSession, request_id: str, evidence_reference: str, *, audit_target: str,
    post_backup_verified: bool = False,
) -> tuple[int, str, bool]:
    receipt_query = select(WorkflowHttpDispatch).where(
        WorkflowHttpDispatch.id == request_id, WorkflowHttpDispatch.workspace_id == current_workspace_id(),
    )
    row = await session.scalar(receipt_query)
    run = None
    if row is not None and row.run_id:
        # The runner locks its checkpoint before touching the dispatch receipt.
        run = await session.scalar(select(WorkflowRun).where(
            WorkflowRun.id == row.run_id, WorkflowRun.workspace_id == current_workspace_id(),
            WorkflowRun.sku_id == row.sku_id,
        ).with_for_update())
    row = await session.scalar(receipt_query.with_for_update().execution_options(populate_existing=True))
    if row is None:
        return 404, "待核对的原请求不存在", False
    if row.actor_id == current_user_id():
        return 403, "请由另一位管理员核对接收端记录", False
    if _awaiting_response(row):
        return 409, "发送仍在等待回执，请稍后再核对", False
    if run is not None and run.status in {"RUNNING", "CANCELLING"}:
        return 409, "请等原运行结束后再记录核对结果", False
    checkpoint = dict(run.checkpoint_json or {}) if run is not None else {}
    reviewed = (checkpoint.get("http_retry") or {}).get("request_id") == row.id
    restored_hold = bool(checkpoint.get("restore_http_review_required"))
    if restored_hold and not post_backup_verified:
        return 409, "请核对备份之后接收端同一业务动作的记录", False
    if reviewed and not restored_hold:
        return 409, "该请求已有核对记录，请查看原运行", False
    resume_ready = bool(run is not None and run.status in {"FAILED", "CANCELLED", "TIMED_OUT"}
                        and (run.execution_json or {}).get("runner") == "worker"
                        and checkpoint.get("uncertain_http_node_id") == row.node_id
                        and checkpoint.get("http_request_id") in (None, row.id)
                        and row.node_id not in (checkpoint.get("outputs") or {})
                        and not restored_hold)
    if resume_ready:
        checkpoint.pop("uncertain_http_node_id", None)
        checkpoint.pop("http_request_id", None)
        checkpoint["http_retry"] = {"request_id": row.id, "node_id": row.node_id}
        run.checkpoint_json = checkpoint
    else:
        await session.delete(row)
    session.add(AuditEvent(
        workspace_id=current_workspace_id(), actor_id=current_user_id(), actor_role=current_workspace_role() or "admin",
        action="WORKFLOW_HTTP_REVIEW", target=audit_target, status_code=200,
        metadata_json={
            "request_id": request_id, "sku_id": row.sku_id, "run_id": row.run_id, "node_id": row.node_id,
            "target_host": row.target_host, "outcome": "NOT_APPLIED", "evidence_reference": evidence_reference,
            "resume_ready": resume_ready, "post_backup_verified": restored_hold and post_backup_verified,
        },
    ))
    await session.commit()
    return 200, "已记录接收端确认未写入", resume_ready
