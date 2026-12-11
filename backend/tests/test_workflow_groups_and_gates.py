"""M6 Acceptance & Regression Tests: TapNow Group Run, Selection Gate & Port Compatibility."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.database import get_db_session
from app.models import RenderTask, SkuProject, WorkflowRun
from app.workbench import workflow_gate_routes, workflow_runs
from app.workbench.extras import default_document
from app.workbench.service import WorkbenchError
from app.workbench.workflow import validate_workflow
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    reset_workspace_context,
    set_workspace_context,
)


def _base_canvas_with_group_and_gate() -> dict[str, Any]:
    return {
        "nodes": [
            {
                "id": "group_stage1",
                "type": "groupNode",
                "data": {"label": "Stage 1 主图组", "nodeIds": ["render_a", "render_b"]},
            },
            {"id": "source_1", "type": "sourceNode", "data": {"label": "货源图"}},
            {"id": "brand_1", "type": "brandNode", "data": {"label": "品牌"}},
            {"id": "planner_1", "type": "plannerNode", "data": {"label": "策划"}},
            {
                "id": "render_a",
                "type": "renderNode",
                "data": {"label": "主图 A", "taskId": "task-a"},
            },
            {
                "id": "render_b",
                "type": "renderNode",
                "data": {"label": "主图 B", "taskId": "task-b"},
            },
            {
                "id": "gate_1",
                "type": "selectionGateNode",
                "data": {"label": "Top-1 选优门控", "topK": 1},
            },
            {
                "id": "render_video",
                "type": "renderNode",
                "data": {"label": "Stage-2 视频", "taskId": "task-video"},
            },
        ],
        "edges": [
            {
                "id": "e1",
                "source": "source_1",
                "target": "planner_1",
                "sourceHandle": "image-out",
                "targetHandle": "image-in",
            },
            {
                "id": "e2",
                "source": "brand_1",
                "target": "planner_1",
                "sourceHandle": "out:brand",
                "targetHandle": "in:brand",
            },
            {
                "id": "e3a",
                "source": "planner_1",
                "target": "render_a",
                "sourceHandle": "plan-out",
                "targetHandle": "plan-in",
            },
            {
                "id": "e3b",
                "source": "planner_1",
                "target": "render_b",
                "sourceHandle": "out:plan",
                "targetHandle": "in:plan",
            },
            {
                "id": "e4a",
                "source": "render_a",
                "target": "gate_1",
                "sourceHandle": "image-out",
                "targetHandle": "image-in",
            },
            {
                "id": "e4b",
                "source": "render_b",
                "target": "gate_1",
                "sourceHandle": "out:image",
                "targetHandle": "in:image",
            },
            {
                "id": "e5",
                "source": "gate_1",
                "target": "render_video",
                "sourceHandle": "plan-out",
                "targetHandle": "plan-in",
            },
        ],
    }


def test_group_node_skipped_and_port_handle_formats_validated() -> None:
    canvas = _base_canvas_with_group_and_gate()
    # Add an edge touching groupNode — should warn, not fail validation
    canvas["edges"].append(
        {
            "id": "e_group_visual",
            "source": "group_stage1",
            "target": "gate_1",
            "sourceHandle": "group-out",
            "targetHandle": "image-in",
        }
    )

    issues = validate_workflow(
        canvas,
        task_ids={"task-a", "task-b", "task-video"},
        source_image_count=1,
        brand_bound=True,
    )
    errors = [item for item in issues if item["severity"] == "error"]
    assert errors == []
    warnings = {item["code"] for item in issues if item["severity"] == "warning"}
    assert "group_edge_ignored" in warnings

    # Invalid cross-kind wiring in both kind-direction and direction:kind must still fail
    bad_canvas = _base_canvas_with_group_and_gate()
    bad_canvas["edges"].append(
        {
            "id": "e_bad_1",
            "source": "render_video",
            "target": "planner_1",
            "sourceHandle": "video-out",
            "targetHandle": "plan-in",
        }
    )
    bad_canvas["edges"].append(
        {
            "id": "e_bad_2",
            "source": "source_1",
            "target": "brand_1",
            "sourceHandle": "out:image",
            "targetHandle": "in:brand",
        }
    )
    bad_issues = validate_workflow(
        bad_canvas,
        task_ids={"task-a", "task-b", "task-video"},
        source_image_count=1,
        brand_bound=True,
    )
    mismatch_edges = {
        item["edge_id"]
        for item in bad_issues
        if item["severity"] == "error" and item["code"] == "port_type_mismatch"
    }
    assert {"e_bad_1", "e_bad_2"}.issubset(mismatch_edges)


def test_group_node_excluded_from_topological_trace() -> None:
    canvas = _base_canvas_with_group_and_gate()
    trace = workflow_runs._initial_background_trace(canvas, checkpoint={})
    trace_ids = [entry["nodeId"] for entry in trace]
    assert "group_stage1" not in trace_ids
    assert set(trace_ids) == {
        "source_1",
        "brand_1",
        "planner_1",
        "render_a",
        "render_b",
        "gate_1",
        "render_video",
    }
    # Topological ordering: planner before render_a/render_b before gate_1 before render_video
    assert trace_ids.index("planner_1") < trace_ids.index("render_a")
    assert trace_ids.index("render_a") < trace_ids.index("gate_1")
    assert trace_ids.index("gate_1") < trace_ids.index("render_video")


class _FakeScalarList:
    def __init__(self, items: list[Any]) -> None:
        self._items = items

    def __iter__(self):
        return iter(self._items)

    def all(self) -> list[Any]:
        return list(self._items)


class _FakeResult:
    def __init__(self, items: list[Any]) -> None:
        self._items = items

    def scalar_one_or_none(self) -> Any:
        return self._items[0] if self._items else None

    def scalars(self) -> _FakeScalarList:
        return _FakeScalarList(self._items)


class _InMemoryWorkflowSession:
    def __init__(self, sku: SkuProject, tasks: list[RenderTask]) -> None:
        self.sku = sku
        self.tasks = tasks
        self.runs: dict[str, WorkflowRun] = {}
        self.committed = 0

    def add(self, obj: Any) -> None:
        if isinstance(obj, WorkflowRun):
            self.runs[obj.id] = obj

    async def get(self, model: Any, key: str) -> Any:
        if model is SkuProject and key == self.sku.id:
            return self.sku
        if model is WorkflowRun:
            return self.runs.get(key)
        return None

    async def scalars(self, stmt: Any) -> _FakeScalarList:
        sql = str(stmt)
        if "render_tasks" in sql:
            return _FakeScalarList(self.tasks)
        if "workflow_runs" in sql:
            return _FakeScalarList(list(self.runs.values()))
        return _FakeScalarList([])

    async def execute(self, stmt: Any) -> _FakeResult:
        sql = str(stmt)
        if "workflow_runs" in sql:
            # Support idempotency_key lookup or run_id lookup
            params = stmt.compile().params
            matches = list(self.runs.values())
            for val in params.values():
                if isinstance(val, str):
                    if val in self.runs:
                        return _FakeResult([self.runs[val]])
                    by_key = [r for r in self.runs.values() if r.idempotency_key == val]
                    if by_key:
                        return _FakeResult(by_key)
            # If query includes idempotency_key param that didn't match, return empty
            if any("idempotency_key" in k for k in params):
                return _FakeResult([])
            return _FakeResult(matches)
        if "render_tasks" in sql:
            return _FakeResult(self.tasks)
        if "sku_projects" in sql:
            return _FakeResult([self.sku])
        return _FakeResult([])

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        return None


def _build_fixture_sku_and_tasks() -> tuple[SkuProject, list[RenderTask], dict[str, Any]]:
    now = datetime.now(timezone.utc)
    canvas = _base_canvas_with_group_and_gate()
    sku = SkuProject(
        id="sku-gate-1",
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code="GATE-001",
        brand_id="brand-gate-1",
        product_name="无线降噪耳机",
        selling_points=["主动降噪", "40小时续航"],
        source_images=["/media/headphones.png"],
        competitor_images=[],
        cutout_image_url="/media/headphones.png",
        canvas_json=canvas,
        canvas_revision=1,
        status="DRAFT",
        created_at=now,
    )
    tasks = [
        RenderTask(
            id="task-a",
            sku_id="sku-gate-1",
            node_id="render_a",
            task_type="main",
            slot_index=0,
            workflow_key="wf_relight_main",
            status="COMPLETED",
            retry_count=0,
            queue_generation=0,
            qa_score=9.2,
            output_url="/media/main_a.png",
            prompt_payload={"title": "主图 A"},
            updated_at=now,
        ),
        RenderTask(
            id="task-b",
            sku_id="sku-gate-1",
            node_id="render_b",
            task_type="main",
            slot_index=1,
            workflow_key="wf_relight_main",
            status="COMPLETED",
            retry_count=0,
            queue_generation=0,
            qa_score=8.7,
            output_url="/media/main_b.png",
            prompt_payload={"title": "主图 B"},
            updated_at=now,
        ),
        RenderTask(
            id="task-video",
            sku_id="sku-gate-1",
            node_id="render_video",
            task_type="video",
            slot_index=2,
            workflow_key="wf_i2v_video",
            status="PAUSED_FOR_APPROVAL",
            retry_count=0,
            queue_generation=0,
            output_url=None,
            prompt_payload={"title": "Stage-2 视频"},
            updated_at=now,
        ),
    ]
    context = {
        "sku": {
            "id": sku.id,
            "sku_code": sku.sku_code,
            "product_name": sku.product_name,
            "brand_id": sku.brand_id,
            "selling_points": sku.selling_points,
            "source_images": sku.source_images,
            "cutout_image_url": sku.cutout_image_url,
            "competitor_images": sku.competitor_images,
            "target_lang": "zh",
            "copy_style": "minimal",
            "marketplace_profile": "amazon",
            "canvas_json": canvas,
        },
        "brand": {
            "id": "brand-gate-1",
            "name": "AURA",
            "color_palette": {"primary": "#111315", "accent": "#2563EB", "bg": "#F6F7F9"},
            "lighting_style": "5200K 柔光",
            "camera_lens": "50mm",
            "negative_prompts": "no watermark",
            "moodboard_urls": [],
        },
        "tasks": [
            {
                "id": t.id,
                "node_id": t.node_id,
                "slot_index": t.slot_index,
                "title": (t.prompt_payload or {}).get("title") or t.task_type,
                "task_type": t.task_type,
                "workflow_key": t.workflow_key,
                "prompt_payload": t.prompt_payload,
                "timeout_seconds": 180,
                "status": t.status,
                "qa_score": t.qa_score,
                "output_url": t.output_url,
            }
            for t in tasks
        ],
    }
    return sku, tasks, context


def test_group_run_endpoint_executes_only_group_nodes_and_enforces_rbac(monkeypatch) -> None:
    sku, tasks, context = _build_fixture_sku_and_tasks()
    session = _InMemoryWorkflowSession(sku, tasks)
    doc_store = default_document()

    async def fake_require_sku(_session: Any, sku_id: str) -> SkuProject:
        if sku_id != sku.id:
            raise WorkbenchError(404, "商品不存在")
        return sku

    async def fake_load_node_context(_session: Any, _sku_id: str) -> dict[str, Any]:
        return context

    monkeypatch.setattr(workflow_runs, "_require_sku", fake_require_sku)
    monkeypatch.setattr(workflow_runs, "load_node_context", fake_load_node_context)
    monkeypatch.setattr(workflow_runs, "load", lambda: doc_store)
    monkeypatch.setattr(workflow_runs, "save", lambda _d: None)

    app = FastAPI()
    role_holder = {"role": "editor"}

    @app.middleware("http")
    async def inject_state(request: Request, call_next):
        request.state.workspace_role = role_holder["role"]
        request.state.workbench_user = {"id": "user-editor-1", "role": role_holder["role"]}
        tokens = set_workspace_context("user-editor-1", DEFAULT_WORKSPACE_ID, role_holder["role"])
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.include_router(workflow_gate_routes.router)
    app.dependency_overrides[get_db_session] = lambda: session
    client = TestClient(app)

    # Viewer cannot run group
    role_holder["role"] = "viewer"
    denied = client.post(
        f"/api/skus/{sku.id}/workflow/groups/group_stage1/run",
        json={"background": False},
    )
    assert denied.status_code == 403

    # Editor runs group_stage1 -> executes only render_a & render_b, skips external nodes
    role_holder["role"] = "editor"
    resp = client.post(
        f"/api/skus/{sku.id}/workflow/groups/group_stage1/run",
        json={"background": False, "idempotency_key": "grp-run-1"},
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["status"] == "RUNNING"
    assert body["node_count"] == 2
    assert body["idempotency_reused"] is False
    skipped = body["checkpoint"]["skipped_nodes"]
    assert set(skipped.keys()) == {"source_1", "brand_1", "planner_1", "gate_1", "render_video"}
    assert "render_a" not in skipped
    assert "render_b" not in skipped
    assert "group_stage1" not in body["checkpoint"]["outputs"]

    # Idempotent replay returns 200
    replay = client.post(
        f"/api/skus/{sku.id}/workflow/groups/group_stage1/run",
        json={"background": False, "idempotency_key": "grp-run-1"},
    )
    assert replay.status_code == 200
    assert replay.json()["id"] == body["id"]
    assert replay.json()["idempotency_reused"] is True


def test_selection_gate_pauses_before_video_and_idempotently_releases_downstream(
    monkeypatch,
) -> None:
    sku, tasks, context = _build_fixture_sku_and_tasks()
    session = _InMemoryWorkflowSession(sku, tasks)
    doc_store = default_document()
    video_enqueued_calls: list[str] = []

    async def fake_require_sku(_session: Any, sku_id: str) -> SkuProject:
        if sku_id != sku.id:
            raise WorkbenchError(404, "商品不存在")
        return sku

    async def fake_load_node_context(_session: Any, _sku_id: str) -> dict[str, Any]:
        return context

    async def fake_queue_render(_session: Any, _run: Any, _inputs: Any, node: dict, _up: Any):
        task_id = (node.get("data") or {}).get("taskId")
        if task_id == "task-video":
            video_enqueued_calls.append(node["id"])
        return {
            "nodeId": node["id"],
            "nodeType": "renderNode",
            "status": "ok",
            "durationMs": 1,
            "summary": "rendered",
            "output": {"enqueued_task_id": task_id, "output_url": f"/media/{task_id}.png"},
            "ranAt": "2026-12-11T10:00:00Z",
        }, None

    monkeypatch.setattr(workflow_runs, "_require_sku", fake_require_sku)
    monkeypatch.setattr(workflow_runs, "load_node_context", fake_load_node_context)
    monkeypatch.setattr(workflow_runs, "_queue_snapshot_render", fake_queue_render)
    monkeypatch.setattr(workflow_runs, "load", lambda: doc_store)
    monkeypatch.setattr(workflow_runs, "save", lambda _d: None)

    app = FastAPI()

    @app.middleware("http")
    async def inject_state(request: Request, call_next):
        request.state.workspace_role = "editor"
        request.state.workbench_user = {"id": "user-editor-1", "role": "editor"}
        tokens = set_workspace_context("user-editor-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.include_router(workflow_gate_routes.router)
    app.dependency_overrides[get_db_session] = lambda: session
    client = TestClient(app)

    async def drive_until_gate() -> str:
        tokens = set_workspace_context("user-editor-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            run_data = await workflow_runs.start_workflow_run(
                session, sku.id, {"id": "user-editor-1"}, background=False
            )
            run_id = run_data["id"]
            # Group container skipped cleanly if executed
            grp_res = await workflow_runs.execute_workflow_node(
                session, run_id, "group_stage1", None
            )
            assert grp_res["output"]["skipped"] is True

            # Run Stage 1 upstream nodes
            for nid in ("source_1", "brand_1", "planner_1", "render_a", "render_b"):
                res = await workflow_runs.execute_workflow_node(session, run_id, nid, None)
                assert res["status"] == "ok"

            # Execute selectionGateNode -> must pause at PAUSED_FOR_SELECTION with 0 video calls
            gate_res = await workflow_runs.execute_workflow_node(
                session, run_id, "gate_1", None
            )
            assert gate_res["status"] == "paused"
            assert gate_res["pausedForSelection"] is True
            assert len(video_enqueued_calls) == 0

            # Attempting to run Stage-2 video while PAUSED_FOR_SELECTION must fail (409)
            with pytest.raises(WorkbenchError) as exc_info:
                await workflow_runs.execute_workflow_node(
                    session, run_id, "render_video", None
                )
            assert exc_info.value.status == 409
            assert len(video_enqueued_calls) == 0
            return run_id
        finally:
            reset_workspace_context(tokens)

    run_id = asyncio.run(drive_until_gate())
    assert session.runs[run_id].status == "PAUSED_FOR_SELECTION"

    # Empty selection rejected (400)
    empty_resp = client.post(
        f"/api/workflow/runs/{run_id}/gates/gate_1/select",
        json={"selected_node_ids": []},
    )
    assert empty_resp.status_code == 400

    # Non-candidate node rejected (400)
    bad_resp = client.post(
        f"/api/workflow/runs/{run_id}/gates/gate_1/select",
        json={"selected_node_ids": ["non_existent_node"]},
    )
    assert bad_resp.status_code == 400

    # Valid Top-1 selection releases downstream
    select_resp = client.post(
        f"/api/workflow/runs/{run_id}/gates/gate_1/select",
        json={"selected_node_ids": ["render_a"]},
    )
    assert select_resp.status_code == 200
    select_body = select_resp.json()
    assert select_body["status"] == "RUNNING"
    assert select_body["idempotency_reused"] is False
    assert select_body["checkpoint"]["outputs"]["gate_1"]["selected_node_ids"] == ["render_a"]
    assert select_body["checkpoint"]["outputs"]["gate_1"]["selected_task_ids"] == ["task-a"]

    # Idempotent replay with same selection succeeds
    replay_resp = client.post(
        f"/api/workflow/runs/{run_id}/gates/gate_1/select",
        json={"selected_node_ids": ["render_a"]},
    )
    assert replay_resp.status_code == 200
    assert replay_resp.json()["idempotency_reused"] is True

    # Mutating selection after release is rejected (409)
    conflict_resp = client.post(
        f"/api/workflow/runs/{run_id}/gates/gate_1/select",
        json={"selected_node_ids": ["render_b"]},
    )
    assert conflict_resp.status_code == 409

    # Now Stage-2 video node can execute cleanly
    async def run_video() -> dict[str, Any]:
        tokens = set_workspace_context("user-editor-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await workflow_runs.execute_workflow_node(
                session, run_id, "render_video", None
            )
        finally:
            reset_workspace_context(tokens)

    vid_res = asyncio.run(run_video())
    assert vid_res["status"] == "ok"
    assert video_enqueued_calls == ["render_video"]
