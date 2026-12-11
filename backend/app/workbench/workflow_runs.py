"""Workflow run lifecycle, checkpoints, idempotency and resume."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import copy
from graphlib import CycleError, TopologicalSorter
import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified
from redis.exceptions import RedisError

from app.models import AppUser, RenderTask, SkuProject, WorkflowRun, WorkspaceMember, utc_now
from app.realtime import publish_workspace_invalidation
from app.services.media_review import reference_sha256
from app.services.render_history import retired_render_artifact
from app.services.task_control import render_job_id
from app.services.video_spec import video_settings
from app.workbench.authz import role_allows
from app.workbench.dialog import enrich_logic_node
from app.workbench.node_exec import run_canvas_node
from app.workbench.service import (
    WorkbenchError,
    _log,
    _prepare_task_enqueue,
    _require_sku,
    load_node_context,
    load,
    save,
)
from app.workbench.workflow_inputs import blocked_by_branch, capture_workflow, input_digest
from app.workbench.workspaces import current_workspace_id

_ACTIVE_WORKFLOW_STATUSES = {"RUNNING", "CANCELLING"}
_PAUSED_WORKFLOW_STATUSES = {"PAUSED_FOR_SELECTION"}
_NON_TERMINAL_WORKFLOW_STATUSES = _ACTIVE_WORKFLOW_STATUSES | _PAUSED_WORKFLOW_STATUSES
_TERMINAL_WORKFLOW_STATUSES = {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}
_WORKFLOW_STATUSES = _NON_TERMINAL_WORKFLOW_STATUSES | _TERMINAL_WORKFLOW_STATUSES
logger = logging.getLogger(__name__)
WORKFLOW_RECOVERY_DELAY = timedelta(seconds=20)


def _is_group_node(node: dict[str, Any]) -> bool:
    return str(node.get("type") or "") == "groupNode"


def _runs_in_worker(run: WorkflowRun) -> bool:
    return (run.execution_json or {}).get("runner") == "worker"


def _stamp(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or "")


def _aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def workflow_run_to_dict(run: WorkflowRun, *, include_canvas: bool = False) -> dict:
    execution = run.execution_json or {}
    checkpoint = dict(run.checkpoint_json or {})
    checkpoint.pop("dispatch_token", None)
    result = {
        "id": run.id,
        "sku_id": run.sku_id,
        "workflow_version": int(run.workflow_version or 0),
        "root_run_id": execution.get("root_run_id") or run.id,
        "execution_source": execution.get("source", "legacy"),
        "execution_runner": execution.get("runner", "client"),
        "input_sha256": execution.get("sha256"),
        "resumed_from_run_id": run.resumed_from_run_id,
        "status": run.status,
        "node_count": run.node_count,
        "success_count": run.success_count,
        "error_count": run.error_count,
        "skipped_count": run.skipped_count,
        "trace": list(run.trace_json or []),
        "checkpoint": checkpoint,
        "idempotency_key": run.idempotency_key,
        "timeout_seconds": int(run.timeout_seconds or 300),
        "heartbeat_at": _stamp(run.heartbeat_at) if run.heartbeat_at else None,
        "cancel_requested_at": (
            _stamp(run.cancel_requested_at) if run.cancel_requested_at else None
        ),
        "last_node_id": run.last_node_id,
        "started_at": _stamp(run.started_at),
        "finished_at": _stamp(run.finished_at) if run.finished_at else None,
    }
    if include_canvas and execution:
        result["execution_canvas"] = execution["inputs"]["canvas"]
    return result


def _workflow_run_timed_out(run: WorkflowRun) -> bool:
    if run.status not in _ACTIVE_WORKFLOW_STATUSES:
        return False
    timeout_seconds = max(1, min(int(run.timeout_seconds or 300), 86_400))
    return utc_now() >= _aware_utc(run.started_at) + timedelta(
        seconds=timeout_seconds
    )


def _reconcile_workflow_run_timeout(run: WorkflowRun) -> bool:
    if not _workflow_run_timed_out(run):
        return False
    if _runs_in_worker(run):
        _finish_background_run(run, "TIMED_OUT", "运行已超时")
    else:
        run.status = "TIMED_OUT"
        run.finished_at = utc_now()
    return True


async def _workflow_run_for_workspace(
    session: AsyncSession,
    run_id: str,
    *,
    for_update: bool = False,
) -> WorkflowRun:
    stmt = select(WorkflowRun).where(
        WorkflowRun.id == run_id,
        WorkflowRun.workspace_id == current_workspace_id(),
    )
    if for_update:
        stmt = stmt.with_for_update(of=WorkflowRun)
    run = (await session.execute(stmt)).scalar_one_or_none()
    if not run:
        raise WorkbenchError(404, "运行记录不存在")
    if not _runs_in_worker(run) and _reconcile_workflow_run_timeout(run):
        await session.commit()
    return run


async def start_workflow_run(
    session: AsyncSession,
    sku_id: str,
    actor: dict | None,
    *,
    idempotency_key: str | None = None,
    timeout_seconds: int = 300,
    resume_from_run_id: str | None = None,
    source: str | None = None,
    background: bool = False,
) -> dict:
    sku = await _require_sku(session, sku_id)
    key = (idempotency_key or f"run-{uuid.uuid4().hex}").strip()
    if not key or len(key) > 128:
        raise WorkbenchError(400, "幂等键长度必须为 1-128 个字符")
    try:
        timeout = max(1, min(int(timeout_seconds), 86_400))
    except (TypeError, ValueError):
        raise WorkbenchError(400, "无效的工作流超时时间")

    existing = (
        await session.execute(
            select(WorkflowRun).where(
                WorkflowRun.sku_id == sku.id,
                WorkflowRun.workspace_id == current_workspace_id(),
                WorkflowRun.idempotency_key == key,
            )
        )
    ).scalar_one_or_none()
    if existing:
        if not _runs_in_worker(existing) and _reconcile_workflow_run_timeout(existing):
            await session.commit()
        return {**workflow_run_to_dict(existing, include_canvas=True), "idempotency_reused": True}

    resume_source: WorkflowRun | None = None
    checkpoint: dict[str, Any] = {}
    if resume_from_run_id:
        resume_source = (
            await session.execute(
                select(WorkflowRun).where(
                    WorkflowRun.id == resume_from_run_id,
                    WorkflowRun.workspace_id == current_workspace_id(),
                    WorkflowRun.sku_id == sku.id,
                ).with_for_update()
            )
        ).scalar_one_or_none()
        if not resume_source:
            raise WorkbenchError(404, "要续跑的运行记录不存在")
        if not _runs_in_worker(resume_source) and _reconcile_workflow_run_timeout(resume_source):
            await session.commit()
        if resume_source.status not in _TERMINAL_WORKFLOW_STATUSES:
            raise WorkbenchError(409, "只有已结束的运行才能从断点续跑")
        if not resume_source.execution_json:
            raise WorkbenchError(409, "旧运行没有保存执行参数，请重新运行")
        previous = resume_source.checkpoint_json or {}
        if previous.get("restore_http_review_required"):
            raise WorkbenchError(409, "备份恢复已暂停此断点，请在接收端核对备份之后的业务动作")
        if previous.get("uncertain_http_node_id"):
            raise WorkbenchError(409, "HTTP 写入结果待核对，当前记录无法续跑")
        if previous.get("http_retry"):
            background = True
            continuation = await session.scalar(select(WorkflowRun).where(
                WorkflowRun.resumed_from_run_id == resume_source.id, WorkflowRun.workspace_id == current_workspace_id(),
                WorkflowRun.sku_id == sku.id,
            ).order_by(WorkflowRun.started_at, WorkflowRun.id).limit(1))
            if continuation is not None:
                return {**workflow_run_to_dict(continuation, include_canvas=True), "idempotency_reused": True}
        checkpoint = {
            key: copy.deepcopy(previous[key])
            for key in ("completed_node_ids", "outputs", "branches", "http_retry")
            if key in previous
        }
        execution = copy.deepcopy(resume_source.execution_json)
        version = resume_source.workflow_version
    else:
        source = source or ("published" if sku.published_workflow_json else "draft")
        if source not in {"published", "draft"}:
            raise WorkbenchError(400, "请选择草稿或已发布工作流")
        current = await load_node_context(session, sku.id)
        if source == "published":
            if not sku.published_workflow_json:
                raise WorkbenchError(409, "当前版本没有执行参数，请重新发布工作流")
            inputs = copy.deepcopy(sku.published_workflow_json)
            version = int(sku.canvas_version or 0)
        else:
            inputs = capture_workflow(current)
            version = 0
        executable_nodes = [
            node for node in inputs["canvas"]["nodes"] if not _is_group_node(node)
        ]
        if not executable_nodes:
            raise WorkbenchError(409, "当前工作流没有可执行节点")
        included = {task["id"] for task in inputs["tasks"]}
        observations = {
            task["id"]: {key: task.get(key) for key in ("status", "qa_score", "output_url")}
            for task in current["tasks"] if task["id"] in included
        }
        execution = {
            "source": source, "inputs": inputs, "sha256": input_digest(inputs), "observations": observations,
        }

    execution["runner"] = "worker" if background else "client"
    execution["actor_id"] = (actor or {}).get("id") if background else None
    run_id = str(uuid.uuid4())
    if not execution.get("root_run_id"):
        execution["root_run_id"] = resume_source.id if resume_source else run_id
    trace = _initial_background_trace(execution["inputs"]["canvas"], checkpoint) if background else []
    now = utc_now()
    executable_count = len([
        node for node in execution["inputs"]["canvas"]["nodes"] if not _is_group_node(node)
    ])
    run = WorkflowRun(
        id=run_id,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        workflow_version=version,
        execution_json=execution,
        resumed_from_run_id=resume_source.id if resume_source else None,
        status="RUNNING",
        node_count=executable_count,
        success_count=len(checkpoint.get("outputs") or {}),
        trace_json=trace,
        checkpoint_json=checkpoint,
        idempotency_key=key,
        timeout_seconds=timeout,
        heartbeat_at=now,
        started_at=now,
    )
    session.add(run)
    document = load()
    _log(document, "启动工作流运行", "sku", sku.sku_code, actor)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(
                select(WorkflowRun).where(
                    WorkflowRun.sku_id == sku.id,
                    WorkflowRun.workspace_id == current_workspace_id(),
                    WorkflowRun.idempotency_key == key,
                )
            )
        ).scalar_one_or_none()
        if not existing:
            raise
        return {**workflow_run_to_dict(existing, include_canvas=True), "idempotency_reused": True}
    save(document)
    return {**workflow_run_to_dict(run, include_canvas=True), "idempotency_reused": False}


async def get_workflow_run(session: AsyncSession, run_id: str) -> dict:
    return workflow_run_to_dict(await _workflow_run_for_workspace(session, run_id))


async def execute_workflow_node(
    session: AsyncSession, run_id: str, node_id: str, arq: Any, *, dispatch_token: str | None = None,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id, for_update=True)
    if run.status != "RUNNING" or not run.execution_json:
        raise WorkbenchError(409, "该运行已结束或没有可执行的输入记录")
    inputs = run.execution_json["inputs"]
    canvas = inputs["canvas"]
    nodes = {node["id"]: node for node in canvas["nodes"]}
    node = nodes.get(node_id)
    if not node:
        raise WorkbenchError(404, "该节点不属于本次运行")
    node_type = node.get("type") or "customNode"
    data = node.get("data") or {}
    checkpoint = dict(run.checkpoint_json or {})
    if _runs_in_worker(run):
        if not dispatch_token or checkpoint.get("dispatch_token") != dispatch_token:
            raise WorkbenchError(409, "后台运行由服务器派发节点")
        if run.last_node_id != node_id:
            raise WorkbenchError(409, "该节点的派发已失效")
        if _reconcile_workflow_run_timeout(run):
            await session.commit()
            raise WorkbenchError(409, "运行已超时")
    outputs = dict(checkpoint.get("outputs") or {})
    branches = dict(checkpoint.get("branches") or {})
    if node_id in outputs:
        return {
            "nodeId": node_id, "nodeType": node_type, "status": "ok",
            "durationMs": 0, "summary": "已复用成功结果", "output": outputs[node_id],
            "branch": branches.get(node_id), "ranAt": utc_now().isoformat(),
        }
    if node_type == "groupNode":
        if dispatch_token:
            checkpoint.pop("dispatch_token", None)
        run.checkpoint_json = checkpoint
        run.heartbeat_at = utc_now()
        await session.commit()
        return {
            "nodeId": node_id,
            "nodeType": "groupNode",
            "status": "ok",
            "durationMs": 0,
            "summary": "节点组容器已跳过",
            "output": {"group": True, "skipped": True},
            "ranAt": utc_now().isoformat(),
        }
    if checkpoint.get("uncertain_http_node_id"):
        raise WorkbenchError(409, "HTTP 写入结果待核对，当前记录无法继续执行")
    blocked = blocked_by_branch(canvas, branches)
    if node_id in blocked:
        raise WorkbenchError(409, "该节点不在本次运行的条件分支")
    parents = _selected_parents(canvas, nodes, node_id, blocked, branches)
    if any(parent not in outputs for parent in parents):
        raise WorkbenchError(409, "请先运行本次路径上的上游节点")
    upstream_by_id = {parent: outputs[parent] for parent in parents}
    if node_type == "selectionGateNode":
        prior_selection = (checkpoint.get("gate_selections") or {}).get(node_id)
        if not prior_selection:
            db_tasks = list(
                await session.scalars(
                    select(RenderTask).where(RenderTask.sku_id == run.sku_id)
                )
            )
            tasks_by_id = {task.id: task for task in db_tasks}
            tasks_by_node = {task.node_id: task for task in db_tasks}
            candidates: list[dict[str, Any]] = []
            seen_candidates: set[str] = set()
            for parent_id, val in upstream_by_id.items():
                if not isinstance(val, dict):
                    continue
                task_id = str(val.get("enqueued_task_id") or val.get("task_id") or "")
                db_task = tasks_by_id.get(task_id) or tasks_by_node.get(parent_id)
                if db_task and not task_id:
                    task_id = db_task.id
                image_url = (
                    (db_task.output_url if db_task else None)
                    or val.get("output_url")
                    or val.get("image_url")
                )
                if not image_url and isinstance(val.get("source_images"), list) and val["source_images"]:
                    image_url = val["source_images"][0]
                cand_key = f"{parent_id}:{task_id}"
                if cand_key in seen_candidates:
                    continue
                seen_candidates.add(cand_key)
                candidates.append(
                    {
                        "node_id": parent_id,
                        "task_id": task_id or None,
                        "label": ((db_task.prompt_payload or {}).get("title") if db_task else None)
                        or (nodes[parent_id].get("data") or {}).get("label")
                        or parent_id,
                        "image_url": image_url,
                        "output_url": image_url,
                        "score": db_task.qa_score if db_task else None,
                    }
                )
            gate_candidates = dict(checkpoint.get("gate_candidates") or {})
            gate_candidates[node_id] = candidates
            checkpoint["gate_candidates"] = gate_candidates
            checkpoint["paused_gate_node_id"] = node_id
            checkpoint.pop("dispatch_token", None)
            pause_summary = f"已暂停等待选优（{len(candidates)} 个候选，0 下游积分消耗）"
            if dispatch_token:
                _set_background_result(
                    run,
                    node_id,
                    {"status": "running", "summary": pause_summary},
                )
            run.status = "PAUSED_FOR_SELECTION"
            run.checkpoint_json = checkpoint
            run.last_node_id = node_id
            run.heartbeat_at = utc_now()
            await session.commit()
            return {
                "nodeId": node_id,
                "nodeType": "selectionGateNode",
                "status": "paused",
                "pausedForSelection": True,
                "summary": pause_summary,
                "output": {"candidates": candidates, "paused": True},
                "ranAt": utc_now().isoformat(),
            }
    upstream = {(nodes[parent].get("data") or {}).get("label") or parent: value for parent, value in upstream_by_id.items()}
    queued_task = None
    remaining_seconds = None
    if dispatch_token:
        deadline = _aware_utc(run.started_at) + timedelta(seconds=run.timeout_seconds)
        remaining_seconds = max(0, (deadline - utc_now()).total_seconds())
    async with asyncio.timeout(remaining_seconds):
        if node_type == "renderNode":
            result, queued_task = await _queue_snapshot_render(session, run, inputs, node, upstream_by_id)
        else:
            body = {
                "skuId": run.sku_id, "nodeId": node_id, "nodeType": node_type, "nodeData": data,
                "upstreamOutputs": upstream, "upstreamOutputsById": upstream_by_id,
            }
            observations = run.execution_json.get("observations") or {}
            context = {**inputs, "tasks": [
                {**task, **observations.get(task["id"], {})} for task in inputs["tasks"]
            ]}
            retry = checkpoint.get("http_retry") or {}
            retry_id = retry.get("request_id") if retry.get("node_id") == node_id else None
            result = await enrich_logic_node(body, await run_canvas_node(
                body, context, session=session, workflow_run_id=run.id, retry_http_request_id=retry_id,
            ))
    if result["status"] == "ok":
        outputs[node_id] = result["output"]
        if result.get("branch"):
            branches[node_id] = result["branch"]
        checkpoint.update(outputs=outputs, branches=branches, completed_node_ids=list(outputs))
        skipped_set = set((checkpoint.get("skipped_nodes") or {}).keys())
        run.success_count = sum(1 for nid in outputs if nid not in skipped_set)
    if result.get("outcome_uncertain"):
        checkpoint["uncertain_http_node_id"] = node_id
        if result.get("http_request_id"):
            checkpoint["http_request_id"] = result["http_request_id"]
    if dispatch_token:
        checkpoint.pop("dispatch_token", None)
        _set_background_result(run, node_id, result)
    run.checkpoint_json = checkpoint
    run.last_node_id = node_id
    run.heartbeat_at = utc_now()
    await session.commit()
    if arq is not None and node_type == "renderNode" and (result.get("output") or {}).get("video_spec"):
        try:
            await publish_workspace_invalidation(arq, run.workspace_id, reason="video_plan", sku_ids={run.sku_id})
        except (RedisError, OSError):
            logger.exception("Could not notify Redis about video plan %s", node_id)
    if queued_task is not None and arq is not None:
        try:
            await arq.enqueue_job("execute_render_task", queued_task.id, _job_id=render_job_id(queued_task))
        except (RedisError, OSError):
            if not dispatch_token:
                raise
            logger.exception("Could not notify Redis about render task %s", queued_task.id)
    return {**result, "nodeId": node_id}


def _selected_parents(canvas: dict, nodes: dict, node_id: str, blocked: set, branches: dict) -> list[str]:
    return [
        edge["source"] for edge in canvas["edges"]
        if edge["target"] == node_id and edge["source"] in nodes and edge["source"] not in blocked
        and (edge["source"] not in branches or edge.get("sourceHandle") in (None, "", branches[edge["source"]]))
    ]


def _initial_background_trace(canvas: dict, checkpoint: dict) -> list[dict]:
    nodes = {
        node["id"]: node
        for node in canvas["nodes"]
        if not _is_group_node(node)
    }
    graph = TopologicalSorter({
        node_id: _selected_parents(canvas, nodes, node_id, set(), {}) for node_id in nodes
    })
    try:
        order = list(graph.static_order())
    except CycleError:
        raise WorkbenchError(409, "执行版本包含循环连线，请修正后重新运行") from None
    restored = checkpoint.get("outputs") or {}
    skipped_nodes = checkpoint.get("skipped_nodes") or {}
    return [
        {
            "nodeId": node_id, "nodeType": nodes[node_id].get("type") or "customNode",
            "label": (nodes[node_id].get("data") or {}).get("label") or node_id,
            "status": "skipped" if node_id in skipped_nodes else "ok" if node_id in restored else "pending",
            "startedAt": 0,
            **(
                {"summary": str(skipped_nodes[node_id])}
                if node_id in skipped_nodes
                else {"summary": "断点续跑，已复用成功结果"}
                if node_id in restored
                else {}
            ),
        }
        for node_id in order
    ]


def _store_background_trace(run: WorkflowRun, trace: list[dict]) -> None:
    run.trace_json = trace
    run.error_count = sum(entry["status"] == "error" for entry in trace)
    run.skipped_count = sum(entry["status"] == "skipped" for entry in trace)


def _set_background_result(run: WorkflowRun, node_id: str, result: dict) -> None:
    _store_background_trace(run, [
        {**entry, **{key: result[key] for key in ("status", "summary", "error", "durationMs") if key in result}}
        if entry["nodeId"] == node_id else entry
        for entry in run.trace_json
    ])


def _http_write_node(node: dict) -> bool:
    return node.get("type") == "httpNode" and str((node.get("data") or {}).get("method") or "POST").upper() != "GET"


def _is_http_write(run: WorkflowRun, node_id: str | None) -> bool:
    canvas = run.execution_json["inputs"]["canvas"]
    return any(node["id"] == node_id and _http_write_node(node) for node in canvas["nodes"])


def _finish_background_run(run: WorkflowRun, status: str, reason: str) -> None:
    checkpoint = dict(run.checkpoint_json or {})
    uncertain = (
        run.last_node_id
        if checkpoint.pop("dispatch_token", None) and _is_http_write(run, run.last_node_id)
        else None
    )
    if uncertain:
        checkpoint["uncertain_http_node_id"] = uncertain
    run.checkpoint_json = checkpoint
    trace = []
    for entry in run.trace_json:
        if entry["status"] in {"pending", "running"}:
            entry = {**entry, "status": "skipped", "summary": reason}
            if entry["nodeId"] == uncertain:
                entry.update(status="error", summary="HTTP 写入结果待核对", error="请核对接收端记录")
        trace.append(entry)
    _store_background_trace(run, trace)
    run.status = status
    run.finished_at = utc_now()


def pause_restored_http_writes(run: WorkflowRun) -> bool:
    if not run.execution_json:
        return False
    checkpoint = run.checkpoint_json or {}
    active = run.status in _ACTIVE_WORKFLOW_STATUSES
    if checkpoint.get("restore_http_review_required") or not (active or checkpoint.get("http_retry")):
        return False
    canvas = run.execution_json["inputs"]["canvas"]
    blocked = blocked_by_branch(canvas, checkpoint.get("branches") or {})
    outputs = checkpoint.get("outputs") or {}
    pending_writes = [node["id"] for node in canvas["nodes"]
                      if _http_write_node(node) and node["id"] not in outputs and node["id"] not in blocked]
    if not pending_writes:
        return False
    if active:
        _finish_background_run(run, "FAILED", "备份恢复暂停了未完成的 HTTP 写入，请先核对接收端")
    run.checkpoint_json = {**run.checkpoint_json, "restore_http_review_required": pending_writes}
    return True


async def claim_background_workflow_node(
    session: AsyncSession, run_id: str,
) -> tuple[str, str, str, str, str] | None:
    """Record dispatch before doing work. The token fences restarted queue consumers."""
    run = await session.scalar(
        select(WorkflowRun).where(WorkflowRun.id == run_id).with_for_update(skip_locked=True)
    )
    if not run or not _runs_in_worker(run) or run.status != "RUNNING":
        return None
    if _reconcile_workflow_run_timeout(run):
        await session.commit()
        return None
    now = utc_now()
    checkpoint = dict(run.checkpoint_json or {})
    if checkpoint.get("dispatch_token"):
        if now - _aware_utc(run.heartbeat_at) < WORKFLOW_RECOVERY_DELAY:
            return None
        if _is_http_write(run, run.last_node_id):
            _finish_background_run(run, "FAILED", "HTTP 写入中断，其余节点未执行")
            await session.commit()
            return None

    actor_id = run.execution_json.get("actor_id")
    role = await session.scalar(
        select(WorkspaceMember.role).join(AppUser, AppUser.id == WorkspaceMember.user_id).where(
            WorkspaceMember.user_id == actor_id, WorkspaceMember.workspace_id == run.workspace_id,
            AppUser.status == "active",
        )
    )
    if not role_allows(role, "editor"):
        _finish_background_run(run, "FAILED", "启动人的工作区权限已失效")
        await session.commit()
        return None

    branches = checkpoint.get("branches") or {}
    outputs = checkpoint.get("outputs") or {}
    canvas = run.execution_json["inputs"]["canvas"]
    nodes = {node["id"]: node for node in canvas["nodes"] if not _is_group_node(node)}
    blocked = blocked_by_branch(canvas, branches)
    trace = [dict(entry) for entry in run.trace_json]
    remaining = []
    for entry in trace:
        if entry["status"] not in {"pending", "running"}:
            continue
        node_id = entry["nodeId"]
        if node_id not in nodes:
            entry.update(status="skipped", summary="节点组容器已跳过")
            continue
        if node_id in blocked:
            entry.update(status="skipped", summary="条件分支未选中")
            continue
        remaining.append(entry)
    if not checkpoint.get("uncertain_http_node_id"):
        for entry in remaining:
            node_id = entry["nodeId"]
            parents = _selected_parents(canvas, nodes, node_id, blocked, branches)
            if all(parent in outputs for parent in parents):
                token = uuid.uuid4().hex
                checkpoint["dispatch_token"] = token
                entry.update(status="running", startedAt=int(now.timestamp() * 1000))
                _store_background_trace(run, trace)
                run.checkpoint_json = checkpoint
                run.last_node_id = node_id
                run.heartbeat_at = now
                await session.commit()
                return run.workspace_id, actor_id, role, node_id, token

    _store_background_trace(run, trace)
    reason = "HTTP 写入结果待核对" if checkpoint.get("uncertain_http_node_id") else "上游节点未成功"
    _finish_background_run(run, "FAILED" if remaining or run.error_count else "COMPLETED", reason)
    await session.commit()
    return None


async def record_background_node_error(
    session: AsyncSession, run_id: str, node_id: str, token: str, message: str, *, uncertain: bool = False,
) -> None:
    run = await _workflow_run_for_workspace(session, run_id, for_update=True)
    checkpoint = dict(run.checkpoint_json or {})
    if run.status != "RUNNING" or checkpoint.get("dispatch_token") != token:
        return
    checkpoint.pop("dispatch_token")
    if uncertain and _is_http_write(run, node_id):
        checkpoint["uncertain_http_node_id"] = node_id
        message = "HTTP 写入结果待核对，请检查接收端记录"
    run.checkpoint_json = checkpoint
    _set_background_result(run, node_id, {"status": "error", "summary": "节点执行失败", "error": message})
    run.heartbeat_at = utc_now()
    await session.commit()


async def enqueue_background_workflow(
    arq: Any,
    run_id: str,
    *,
    recovery_slot: int | None = None,
    gate_slot: str | None = None,
) -> None:
    job_id = f"workflow-run-{run_id}"
    if recovery_slot is not None:
        job_id = f"{job_id}-recovery-{recovery_slot}"
    elif gate_slot:
        job_id = f"{job_id}-gate-{gate_slot}"
    if arq is not None:
        try:
            await arq.enqueue_job("execute_background_workflow", run_id, _job_id=job_id)
        except (RedisError, OSError):
            logger.exception("Could not notify Redis about workflow run %s", run_id)


async def _queue_snapshot_render(
    session: AsyncSession, run: WorkflowRun, inputs: dict, node: dict, upstream: dict,
) -> tuple[dict, RenderTask | None]:
    node_id = node["id"]
    data = node.get("data") or {}
    task_ref = data.get("taskId") or node_id
    definition = next(
        (task for task in inputs["tasks"] if task_ref in (task["id"], task["node_id"])), None,
    )
    if not definition:
        raise WorkbenchError(409, "发布时没有此生成任务的参数")
    plan = next(
        (value for value in upstream.values() if isinstance(value, dict) and value.get("port_kind") == "plan"), None,
    )
    plan_tasks = (plan or {}).get("tasks")
    plan_task = next((
        item for item in plan_tasks
        if isinstance(item, dict) and item.get("task_id") == definition["id"]
    ), None) if isinstance(plan_tasks, list) else None
    if not plan_task:
        raise WorkbenchError(409, "生成节点没有收到本次策划任务")
    task = await session.scalar(
        select(RenderTask).where(RenderTask.id == definition["id"], RenderTask.sku_id == run.sku_id)
        .with_for_update(of=RenderTask)
    )
    if task is None or task.task_type != definition["task_type"]:
        raise WorkbenchError(409, "已发布的生成任务已删除或更改类型，请重新发布")
    result = {
        "nodeType": "renderNode", "status": "ok", "durationMs": 0, "ranAt": utc_now().isoformat(),
    }
    if task.status in {"RENDERING", "QA_CHECK"} or (task.status == "PENDING" and task.queue_generation):
        raise WorkbenchError(409, "该生成任务已有运行，请等待结束后重试")
    if task.task_type == "video":
        proof = task.video_check or {}
        if proof.get("origin") == "external_upload":
            expected = video_settings(definition["prompt_payload"], {})
            if proof.get("status") != "DECODED" or proof.get("task_spec") != expected:
                raise WorkbenchError(409, "现有外部成片不符合本次工作流的规格")
            return {
                **result, "summary": "已归档外部成片，审校记录见生产矩阵",
                "output": {
                    "task_id": task.id, "external_video": True,
                    "content_sha256": proof["content_sha256"],
                },
            }, None
    payload = dict(definition["prompt_payload"])
    planner_payload = plan_task.get("prompt_payload")
    if not isinstance(planner_payload, dict):
        planner_payload = {}
    mapping = data.get("planMapping")
    if not isinstance(mapping, dict):
        mapping = {"prompt": True, "safeArea": True, "copy": True}
    for flag, key in (
        ("prompt", "positive_prompt"), ("safeArea", "safe_area"),
        ("copy", "overlay_copy_title"), ("copy", "overlay_copy_sub"),
    ):
        if mapping.get(flag) and isinstance(planner_payload.get(key), str):
            payload[key] = planner_payload[key]
    snapshot = {
        "run_id": run.id, "input_sha256": run.execution_json["sha256"],
        "root_run_id": run.execution_json.get("root_run_id") or run.id,
        "execution_source": run.execution_json["source"], "workflow_version": int(run.workflow_version or 0),
        "run_started_at": _stamp(run.started_at),
        "prompt_payload": payload, "workflow_key": definition["workflow_key"],
        "timeout_seconds": definition["timeout_seconds"], "sku": inputs["sku"], "brand": inputs["brand"],
    }
    if task.task_type == "video":
        previous = task.queued_inputs_json or {}
        if (previous.get("run_started_at", ""), previous.get("run_id", "")) > (snapshot["run_started_at"], run.id):
            raise WorkbenchError(409, "此视频已有更新的工作流运行，请在最新记录中审批首帧")
        sku = await _require_sku(session, run.sku_id)
        if artifact := retired_render_artifact(task, sku, "workflow_video_replanned"):
            session.add(artifact)
        payload.update(video_settings(payload, {}))
        original_ref = (inputs["sku"].get("source_images") or [""])[0]
        snapshot["product_source_sha256"] = await reference_sha256(original_ref, run.workspace_id, raise_on_unavailable=True)
        task.queued_inputs_json = snapshot
        task.status = "PAUSED_FOR_APPROVAL"
        task.source_frame_task_id = None
        task.video_approval = None
        task.video_check = None
        task.media_review = None
        task.output_url = None
        task.qa_feedback = None
        task.qa_score = None
        task.cancel_requested_at = None
        task.started_at = None
        task.finished_at = None
        task.heartbeat_at = None
        return {
            **result, "summary": "已冻结本次视频参数，等待首帧审批",
            "output": {
                "task_id": task.id, "approval_required": True, "run_id": run.id,
                "video_spec": video_settings(payload, {}),
            },
        }, None
    _prepare_task_enqueue(task, reset=True)
    task.queued_inputs_json = snapshot
    return {
        **result, "summary": "生成任务已使用本次运行的参数入队",
        "output": {"enqueued_task_id": task.id, "queue_generation": task.queue_generation},
    }, task


async def cancel_workflow_run(
    session: AsyncSession,
    run_id: str,
    actor: dict | None,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id, for_update=True)
    if run.status in _TERMINAL_WORKFLOW_STATUSES:
        return {**workflow_run_to_dict(run), "cancel_reused": True}
    now = utc_now()
    run.cancel_requested_at = now
    if _runs_in_worker(run):
        _finish_background_run(run, "CANCELLED", "运行已取消")
    else:
        run.status = "CANCELLED"
        run.finished_at = now
    document = load()
    sku = await session.get(SkuProject, run.sku_id)
    _log(
        document,
        "取消工作流运行",
        "sku",
        sku.sku_code if sku else run.sku_id,
        actor,
    )
    await session.commit()
    save(document)
    return {**workflow_run_to_dict(run), "cancel_reused": False}


async def update_workflow_run(
    session: AsyncSession,
    run_id: str,
    body: dict,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id, for_update=True)
    if _runs_in_worker(run):
        raise WorkbenchError(409, "后台运行的进度由服务器维护")
    requested_status = str(body.get("status") or run.status).upper()
    if requested_status not in _WORKFLOW_STATUSES:
        raise WorkbenchError(400, f"无效的工作流运行状态：{requested_status}")
    if (
        run.status in _TERMINAL_WORKFLOW_STATUSES
        and requested_status != run.status
    ):
        raise WorkbenchError(
            409,
            f"运行已结束为 {run.status}，不能再改为 {requested_status}",
        )
    if run.status in _NON_TERMINAL_WORKFLOW_STATUSES:
        if requested_status == "COMPLETED" and run.execution_json:
            canvas = run.execution_json["inputs"]["canvas"]
            checkpoint = run.checkpoint_json or {}
            expected = {
                node["id"]
                for node in canvas["nodes"]
                if not _is_group_node(node)
            } - blocked_by_branch(
                canvas, checkpoint.get("branches") or {},
            )
            if not expected <= set(checkpoint.get("outputs") or {}):
                raise WorkbenchError(409, "仍有未成功的节点，不能将运行标记为完成")
        run.status = requested_status
    for key in ("node_count", "success_count", "error_count", "skipped_count"):
        if run.execution_json and key in {"node_count", "success_count"}:
            continue
        if key in body:
            value = body[key]
            if isinstance(value, bool):
                raise WorkbenchError(400, f"无效的运行字段：{key}")
            try:
                setattr(run, key, int(value))
            except (TypeError, ValueError):
                raise WorkbenchError(400, f"无效的运行字段：{key}")
    if isinstance(body.get("trace"), list):
        run.trace_json = body["trace"][:500]
        flag_modified(run, "trace_json")
    if not run.execution_json and isinstance(body.get("checkpoint"), dict):
        run.checkpoint_json = body["checkpoint"]
        flag_modified(run, "checkpoint_json")
    if isinstance(body.get("last_node_id"), str):
        run.last_node_id = body["last_node_id"][:120]
    if body.get("heartbeat") or run.status in _ACTIVE_WORKFLOW_STATUSES:
        run.heartbeat_at = utc_now()
    if run.status in _TERMINAL_WORKFLOW_STATUSES and not run.finished_at:
        run.finished_at = utc_now()
    await session.commit()
    return workflow_run_to_dict(run)


async def list_workflow_runs(
    session: AsyncSession,
    sku_id: str,
    *,
    limit: int = 20,
) -> list[dict]:
    await _require_sku(session, sku_id)
    result = await session.execute(
        select(WorkflowRun)
        .where(
            WorkflowRun.sku_id == sku_id,
            WorkflowRun.workspace_id == current_workspace_id(),
        )
        .order_by(WorkflowRun.started_at.desc())
        .limit(max(1, min(limit, 100)))
    )
    runs = list(result.scalars().all())
    timed_out = [
        run for run in runs if not _runs_in_worker(run) and _reconcile_workflow_run_timeout(run)
    ]
    if timed_out:
        await session.commit()
    return [workflow_run_to_dict(run) for run in runs]


def _cached_external_output(node: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    node_type = str(node.get("type") or "customNode")
    sku = inputs.get("sku") or {}
    brand = inputs.get("brand") or {}
    tasks = inputs.get("tasks") or []
    data = node.get("data") or {}
    if node_type == "sourceNode":
        return {
            "contract_version": 1,
            "port_kind": "image",
            "cached": True,
            "sku_code": sku.get("sku_code"),
            "product_name": sku.get("product_name"),
            "selling_points": sku.get("selling_points") or [],
            "source_images": sku.get("source_images") or [],
            "competitor_images": sku.get("competitor_images") or [],
            "target_lang": sku.get("target_lang") or "zh",
        }
    if node_type == "brandNode":
        return {
            "contract_version": 1,
            "port_kind": "brand",
            "cached": True,
            "brand_id": brand.get("id"),
            "name": brand.get("name") or "",
            "palette": brand.get("color_palette") or {},
            "lighting_style": brand.get("lighting_style") or "",
            "camera_lens": brand.get("camera_lens") or "",
            "negative_prompts": brand.get("negative_prompts") or "",
        }
    if node_type == "plannerNode":
        return {
            "contract_version": 1,
            "port_kind": "plan",
            "cached": True,
            "sku": sku,
            "brand": brand,
            "tasks": [
                {
                    "task_id": task.get("id"),
                    "node_id": task.get("node_id"),
                    "task_type": task.get("task_type"),
                    "title": task.get("title"),
                    "prompt_payload": task.get("prompt_payload") or {},
                }
                for task in tasks
            ],
        }
    if node_type == "renderNode":
        task_ref = data.get("taskId") or node.get("id")
        matched = next(
            (t for t in tasks if task_ref in (t.get("id"), t.get("node_id"))),
            None,
        )
        return {
            "cached": True,
            "task_id": matched.get("id") if matched else task_ref,
            "node_id": node.get("id"),
        }
    return {"cached": True, "node_id": node.get("id"), "nodeType": node_type}


async def start_group_workflow_run(
    session: AsyncSession,
    sku_id: str,
    group_id: str,
    actor: dict | None,
    *,
    node_ids: list[str] | None = None,
    mode: str | None = None,
    idempotency_key: str | None = None,
    background: bool = True,
) -> dict:
    sku = await _require_sku(session, sku_id)
    current = await load_node_context(session, sku.id)
    inputs = capture_workflow(current)
    canvas = inputs["canvas"]
    all_nodes = canvas.get("nodes") or []
    group_node = next(
        (n for n in all_nodes if n.get("id") == group_id and _is_group_node(n)),
        None,
    )
    raw_member_ids: list[str] = []
    if group_node:
        raw_member_ids = [
            str(nid)
            for nid in ((group_node.get("data") or {}).get("nodeIds") or [])
            if isinstance(nid, str) and nid
        ]
    elif isinstance(node_ids, list):
        raw_member_ids = [str(nid) for nid in node_ids if isinstance(nid, str) and nid]

    if raw_member_ids:
        member_set = set(raw_member_ids)
    elif isinstance(node_ids, list) and node_ids:
        member_set = {str(nid) for nid in node_ids if isinstance(nid, str) and nid}
    else:
        member_set = set()

    executable_nodes = [n for n in all_nodes if not _is_group_node(n)]
    executable_by_id = {n["id"]: n for n in executable_nodes}
    group_nodes = [n for n in executable_nodes if n["id"] in member_set]
    if not group_nodes:
        raise WorkbenchError(404, "节点组不存在或组内没有可执行节点")

    key = (idempotency_key or f"group-{group_id}-{uuid.uuid4().hex[:12]}").strip()
    if not key or len(key) > 128:
        raise WorkbenchError(400, "幂等键长度必须为 1-128 个字符")

    existing = (
        await session.execute(
            select(WorkflowRun).where(
                WorkflowRun.sku_id == sku.id,
                WorkflowRun.workspace_id == current_workspace_id(),
                WorkflowRun.idempotency_key == key,
            )
        )
    ).scalar_one_or_none()
    if existing:
        return {**workflow_run_to_dict(existing, include_canvas=True), "idempotency_reused": True}

    included_tasks = {task["id"] for task in inputs["tasks"]}
    observations = {
        task["id"]: {key_name: task.get(key_name) for key_name in ("status", "qa_score", "output_url")}
        for task in current["tasks"]
        if task["id"] in included_tasks
    }
    outputs: dict[str, Any] = {}
    skipped_nodes: dict[str, str] = {}
    for ext_node in executable_nodes:
        ext_id = ext_node["id"]
        if ext_id not in member_set:
            cached = _cached_external_output(ext_node, inputs)
            if ext_node.get("type") == "renderNode":
                task_ref = (ext_node.get("data") or {}).get("taskId") or ext_id
                obs = observations.get(task_ref) or {}
                if obs.get("output_url"):
                    cached["output_url"] = obs["output_url"]
            outputs[ext_id] = cached
            skipped_nodes[ext_id] = "组外节点已缓存跳过"

    checkpoint: dict[str, Any] = {
        "outputs": outputs,
        "completed_node_ids": list(outputs),
        "skipped_nodes": skipped_nodes,
        "group_id": group_id,
        "group_node_ids": sorted(n["id"] for n in group_nodes),
    }
    execution: dict[str, Any] = {
        "source": "draft",
        "inputs": inputs,
        "sha256": input_digest(inputs),
        "observations": observations,
        "runner": "worker" if background else "client",
        "actor_id": (actor or {}).get("id") if background else None,
        "group_id": group_id,
        "group_mode": mode or "group_only",
        "group_node_ids": sorted(n["id"] for n in group_nodes),
    }
    run_id = str(uuid.uuid4())
    execution["root_run_id"] = run_id
    trace = _initial_background_trace(canvas, checkpoint) if background else []
    now = utc_now()
    run = WorkflowRun(
        id=run_id,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        workflow_version=0,
        execution_json=execution,
        status="RUNNING",
        node_count=len(group_nodes),
        success_count=0,
        skipped_count=len(skipped_nodes),
        trace_json=trace,
        checkpoint_json=checkpoint,
        idempotency_key=key,
        timeout_seconds=300,
        heartbeat_at=now,
        started_at=now,
    )
    session.add(run)
    document = load()
    _log(document, "执行工作流节点组", "sku", sku.sku_code, actor)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(
                select(WorkflowRun).where(
                    WorkflowRun.sku_id == sku.id,
                    WorkflowRun.workspace_id == current_workspace_id(),
                    WorkflowRun.idempotency_key == key,
                )
            )
        ).scalar_one_or_none()
        if not existing:
            raise
        return {**workflow_run_to_dict(existing, include_canvas=True), "idempotency_reused": True}
    save(document)
    return {**workflow_run_to_dict(run, include_canvas=True), "idempotency_reused": False}


async def select_workflow_gate(
    session: AsyncSession,
    run_id: str,
    node_id: str,
    actor: dict | None,
    *,
    selected_node_ids: list[str],
    selected_task_ids: list[str] | None = None,
    arq: Any = None,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id, for_update=True)
    if not run.execution_json:
        raise WorkbenchError(409, "该运行缺少执行上下文")
    inputs = run.execution_json["inputs"]
    canvas = inputs["canvas"]
    gate_node = next(
        (n for n in canvas["nodes"] if n.get("id") == node_id and n.get("type") == "selectionGateNode"),
        None,
    )
    if not gate_node:
        raise WorkbenchError(404, "Selection Gate 节点不存在于本次运行中")

    checkpoint = dict(run.checkpoint_json or {})
    existing_selections = dict(checkpoint.get("gate_selections") or {})
    clean_node_ids = [str(nid).strip() for nid in (selected_node_ids or []) if isinstance(nid, str) and nid.strip()]
    clean_task_ids = [str(tid).strip() for tid in (selected_task_ids or []) if isinstance(tid, str) and tid.strip()]

    candidates = list((checkpoint.get("gate_candidates") or {}).get(node_id) or [])
    candidate_by_node = {str(c.get("node_id") or ""): c for c in candidates if c.get("node_id")}
    candidate_by_task = {str(c.get("task_id") or ""): c for c in candidates if c.get("task_id")}
    tasks_by_id = {str(t.get("id") or ""): t for t in (inputs.get("tasks") or []) if t.get("id")}
    all_canvas_node_ids = {n["id"] for n in canvas["nodes"] if not _is_group_node(n)}

    def _resolve_selection_ids() -> tuple[list[str], list[str]]:
        if clean_node_ids:
            r_nodes = list(clean_node_ids)
        elif candidates:
            r_nodes = [
                str(candidate_by_task[tid]["node_id"])
                for tid in clean_task_ids
                if tid in candidate_by_task and candidate_by_task[tid].get("node_id")
            ]
        else:
            r_nodes = []
            for tid in clean_task_ids:
                t_meta = tasks_by_id.get(tid) or {}
                mapped_nid = str(t_meta.get("node_id") or "").strip()
                if mapped_nid and mapped_nid in all_canvas_node_ids:
                    r_nodes.append(mapped_nid)
                elif tid in all_canvas_node_ids:
                    r_nodes.append(tid)
                elif t_meta:
                    r_nodes.append(mapped_nid or tid)
        if clean_task_ids:
            r_tasks = list(clean_task_ids)
        elif candidates:
            r_tasks = [
                str(candidate_by_node[nid]["task_id"])
                for nid in r_nodes
                if nid in candidate_by_node and candidate_by_node[nid].get("task_id")
            ]
        else:
            r_tasks = [
                str(t.get("id"))
                for t in (inputs.get("tasks") or [])
                if t.get("id") and (t.get("node_id") in r_nodes or t.get("id") in r_nodes)
            ]
        return r_nodes, r_tasks

    resolved_node_ids, resolved_task_ids = _resolve_selection_ids()

    # Idempotent replay check (resolved so task-only replays match stored node IDs)
    prior = existing_selections.get(node_id)
    if prior:
        if list(prior.get("selected_node_ids") or []) == resolved_node_ids and (
            not clean_task_ids or list(prior.get("selected_task_ids") or []) == resolved_task_ids
        ):
            return {**workflow_run_to_dict(run, include_canvas=True), "idempotency_reused": True}
        raise WorkbenchError(409, "该 Selection Gate 节点已放行，不能重复更改")

    if run.status in _TERMINAL_WORKFLOW_STATUSES:
        raise WorkbenchError(409, f"运行已结束（{run.status}），无法放行")
    if run.status != "PAUSED_FOR_SELECTION" or checkpoint.get("paused_gate_node_id") != node_id:
        raise WorkbenchError(409, "当前工作流未暂停在该 Selection Gate 节点")

    if not clean_node_ids and not clean_task_ids:
        raise WorkbenchError(400, "请至少选择 1 个优胜候选节点或任务后再放行下游")

    if candidates:
        for nid in clean_node_ids:
            if nid not in candidate_by_node:
                raise WorkbenchError(400, f"候选节点无效：{nid}")
        for tid in clean_task_ids:
            if tid not in candidate_by_task:
                raise WorkbenchError(400, f"候选任务无效：{tid}")
    else:
        for nid in clean_node_ids:
            if nid not in all_canvas_node_ids:
                raise WorkbenchError(400, f"节点不存在：{nid}")
        for tid in clean_task_ids:
            if tid not in tasks_by_id:
                raise WorkbenchError(400, f"任务不存在：{tid}")

    if not resolved_node_ids:
        raise WorkbenchError(400, "未能匹配到有效的优胜候选节点")

    raw_top_k = (gate_node.get("data") or {}).get("topK")
    try:
        top_k = max(1, int(raw_top_k)) if raw_top_k is not None else 1
    except (TypeError, ValueError):
        top_k = 1
    if len(resolved_node_ids) > top_k:
        raise WorkbenchError(400, f"Selection Gate 最多只能选择 {top_k} 个优胜节点")

    selected_candidates = [
        candidate_by_node[nid] for nid in resolved_node_ids if nid in candidate_by_node
    ]

    observations = run.execution_json.get("observations") or {}
    gate_output = {
        "contract_version": 1,
        "port_kind": "plan",
        "gate_node_id": node_id,
        "selected_node_ids": resolved_node_ids,
        "selected_task_ids": resolved_task_ids,
        "selected_candidates": selected_candidates,
        "sku": inputs.get("sku"),
        "brand": inputs.get("brand"),
        "tasks": [
            {
                "task_id": task.get("id"),
                "node_id": task.get("node_id"),
                "task_type": task.get("task_type"),
                "title": task.get("title"),
                "status": (observations.get(task["id"]) or {}).get("status") or task.get("status"),
                "prompt_payload": task.get("prompt_payload") or {},
            }
            for task in (inputs.get("tasks") or [])
        ],
    }

    outputs = dict(checkpoint.get("outputs") or {})
    outputs[node_id] = gate_output
    existing_selections[node_id] = {
        "selected_node_ids": resolved_node_ids,
        "selected_task_ids": resolved_task_ids,
        "selected_by": (actor or {}).get("id"),
        "selected_at": utc_now().isoformat(),
    }
    checkpoint["outputs"] = outputs
    checkpoint["completed_node_ids"] = list(outputs)
    checkpoint["gate_selections"] = existing_selections
    checkpoint.pop("paused_gate_node_id", None)
    checkpoint.pop("dispatch_token", None)

    summary = f"已选定 {len(resolved_node_ids)} 项优胜结果并放行下游"
    if _runs_in_worker(run):
        _set_background_result(
            run,
            node_id,
            {"status": "ok", "summary": summary, "durationMs": 0},
        )
    has_pending = any(
        entry.get("status") in {"pending", "running"}
        for entry in (run.trace_json or [])
    )
    run.status = "RUNNING" if (has_pending or not _runs_in_worker(run)) else "COMPLETED"
    if run.status == "COMPLETED":
        run.finished_at = utc_now()
    run.checkpoint_json = checkpoint
    skipped_set = set((checkpoint.get("skipped_nodes") or {}).keys())
    run.success_count = sum(1 for nid in outputs if nid not in skipped_set)
    run.last_node_id = node_id
    run.heartbeat_at = utc_now()

    document = load()
    sku = await session.get(SkuProject, run.sku_id)
    _log(document, "Selection Gate 放行下游", "sku", sku.sku_code if sku else run.sku_id, actor)
    await session.commit()
    save(document)

    if run.status == "RUNNING" and _runs_in_worker(run):
        await enqueue_background_workflow(
            arq,
            run.id,
            gate_slot=f"{node_id}-{uuid.uuid4().hex[:6]}",
        )
    return {**workflow_run_to_dict(run, include_canvas=True), "idempotency_reused": False}
