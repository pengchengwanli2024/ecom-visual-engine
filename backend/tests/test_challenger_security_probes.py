"""Gate 2 Challenger Shard 1: Adversarial security, RBAC, four-eyes, concurrency, media & gate probes."""
from __future__ import annotations

import asyncio
import base64
import copy
import io
import json
import subprocess
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image

from app.database import get_db_session
from app.intel import autonomous
from app.main import app
from app.models import SkuProject, WorkflowRun, utc_now
from app.services import storage as media_storage
from app.workbench import media_grid, polish, video_director_extra, workflow, workflow_runs
from app.workbench.extras import default_document
from app.workbench.service import WorkbenchError
from app.workbench.workspaces import reset_workspace_context, set_workspace_context


def _make_data_url(w: int = 120, h: int = 120, mode: str = "RGB") -> str:
    if mode == "1":
        img = Image.new("1", (w, h), 0)
    else:
        img = Image.new("RGB", (w, h), (24, 110, 210))
        for y in range(h // 4, 3 * h // 4):
            for x in range(w // 4, 3 * w // 4):
                img.putpixel((x, y), (220, 40, 40))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class _InMemoryExtras:
    def __init__(self, initial: dict[str, Any] | None = None):
        self.docs: dict[str, dict[str, Any]] = {}
        self.base = initial or default_document()

    def load(self) -> dict[str, Any]:
        from app.workbench.workspaces import current_workspace_id

        ws = current_workspace_id()
        if ws not in self.docs:
            self.docs[ws] = copy.deepcopy(self.base)
        return copy.deepcopy(self.docs[ws])

    def save(self, doc: dict[str, Any]) -> None:
        from app.workbench.workspaces import current_workspace_id

        ws = current_workspace_id()
        self.docs[ws] = copy.deepcopy(doc)


def _complete_cost_profile() -> dict[str, Any]:
    return {
        "currency": "USD",
        "price": 50.0,
        "purchase_cost": 10.0,
        "domestic_shipping": 2.0,
        "packaging": 1.0,
        "fulfillment_cost": 4.0,
        "electronic_fee": 1.0,
        "commission_rate": 0.15,
        "payment_rate": 0.02,
        "return_rate": 0.03,
        "ad_rate": 0.05,
    }


def _dummy_sku(ws: str = "ws_probe") -> SkuProject:
    return SkuProject(
        id="sku-probe-1",
        workspace_id=ws,
        sku_code="PROBE-1",
        product_name="ProbeProduct",
        selling_points=["sp1"],
        source_images=[],
        competitor_images=[],
        canvas_json={"nodes": [], "edges": []},
        status="DRAFT",
    )


class _DummySkuSession:
    def __init__(self, sku: SkuProject | None = None):
        self.sku = sku
        self.added: list[Any] = []
        self.committed = False

    async def execute(self, _stmt: Any) -> Any:
        return SimpleNamespace(scalar_one_or_none=lambda: self.sku, scalars=lambda: [])

    async def scalars(self, _stmt: Any) -> list[Any]:
        return []

    async def scalar(self, _stmt: Any) -> Any:
        return None

    async def get(self, _model: Any, _pk: Any) -> Any:
        return self.sku

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def commit(self) -> None:
        self.committed = True

    async def rollback(self) -> None:
        pass


# ---------------------------------------------------------------------------
# 1. RBAC & Four-Eyes Bypass Probes
# ---------------------------------------------------------------------------


def test_rbac_and_four_eyes_end_to_end(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.main as main_mod

    store = _InMemoryExtras()
    store.base["sku_meta"]["sku-1"] = {"compliance_audit": {"verdict": "PASS", "checks": []}}
    monkeypatch.setattr(autonomous.extras, "load", store.load)
    monkeypatch.setattr(autonomous.extras, "save", store.save)
    monkeypatch.setattr(main_mod, "load", store.load)

    users_by_token = {
        "tok_admin": {"id": "u_admin", "email": "admin@test.local", "name": "Admin", "role": "admin", "status": "active"},
        "tok_editor": {"id": "u_editor", "email": "editor@test.local", "name": "Editor", "role": "editor", "status": "active"},
        "tok_reviewer": {"id": "u_reviewer", "email": "rev@test.local", "name": "Reviewer", "role": "reviewer", "status": "active"},
        "tok_viewer": {"id": "u_viewer", "email": "view@test.local", "name": "Viewer", "role": "viewer", "status": "active"},
    }
    role_by_user = {u["id"]: u["role"] for u in users_by_token.values()}

    async def fake_user_for_token(_session: Any, token: str | None, _doc: Any) -> dict[str, Any] | None:
        return users_by_token.get(token or "")

    async def fake_resolve_access(_session: Any, user_id: str, _ws: str | None) -> Any:
        role = role_by_user.get(user_id)
        if not role:
            return None
        return SimpleNamespace(
            workspace=SimpleNamespace(id="ws_probe_1", name="Probe WS"),
            member=SimpleNamespace(role=role),
        )

    class _SessionCtx:
        async def __aenter__(self) -> _DummySkuSession:
            return _DummySkuSession()

        async def __aexit__(self, *args: Any) -> bool:
            return False

    async def fake_inputs(_session: Any, _ws: str) -> dict[str, Any]:
        return {
            "skus": [{
                "id": "sku-1",
                "sku_code": "SKU-001",
                "product_name": "Probe Grinder",
                "cost_profile": _complete_cost_profile(),
                "source_images": ["https://cdn.example.com/a.png"],
            }],
            "tasks": [],
            "releases": [],
            "collections": [],
            "commerce": {"status": "READY", "items": [{"sku": "SKU-001", "stock_state": "LOW_COVER", "available": 5, "days_of_cover": 2}]},
        }

    monkeypatch.setattr(main_mod, "user_for_token", fake_user_for_token)
    monkeypatch.setattr(main_mod, "resolve_workspace_access", fake_resolve_access)
    monkeypatch.setattr(main_mod, "AsyncSessionLocal", lambda: _SessionCtx())
    monkeypatch.setattr(autonomous, "_load_workspace_inputs", fake_inputs)
    app.dependency_overrides[get_db_session] = lambda: _DummySkuSession()

    async def _run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            for tok, code in [("tok_editor", 403), ("tok_reviewer", 403), ("tok_viewer", 403), ("tok_admin", 200)]:
                r = await client.put(
                    "/api/intel/autonomous/policy",
                    headers={"Authorization": f"Bearer {tok}"},
                    json={"mode": "autonomous_guarded"},
                )
                assert r.status_code == code

            r_force = await client.put(
                "/api/intel/autonomous/policy",
                headers={"Authorization": "Bearer tok_admin"},
                json={"guardrails": {"require_four_eyes_for_external_write": False}},
            )
            assert r_force.status_code == 200
            assert r_force.json()["policy"]["guardrails"]["require_four_eyes_for_external_write"] is True

            r_sweep = await client.post(
                "/api/intel/autonomous/sweep",
                headers={"Authorization": "Bearer tok_editor"},
                json={"platforms": ["amazon"]},
            )
            assert r_sweep.status_code == 200
            ext = [
                d for d in r_sweep.json()["state"]["decisions"]
                if d["action_type"] in autonomous.EXTERNAL_WRITE_ACTIONS
            ]
            assert ext
            target_id = ext[0]["id"]

            r_self = await client.post(
                f"/api/intel/autonomous/decisions/{target_id}/approve",
                headers={"Authorization": "Bearer tok_editor"},
                json={"note": "self"},
            )
            assert r_self.status_code == 403

            role_by_user["u_editor"] = "admin"
            r_self_admin = await client.post(
                f"/api/intel/autonomous/decisions/{target_id}/approve",
                headers={"Authorization": "Bearer tok_editor"},
                json={"note": "self-admin"},
            )
            assert r_self_admin.status_code == 403
            role_by_user["u_editor"] = "editor"

            r_viewer = await client.post(
                f"/api/intel/autonomous/decisions/{target_id}/approve",
                headers={"Authorization": "Bearer tok_viewer"},
                json={"note": "viewer"},
            )
            assert r_viewer.status_code == 403

            r_rev = await client.post(
                f"/api/intel/autonomous/decisions/{target_id}/approve",
                headers={"Authorization": "Bearer tok_reviewer"},
                json={"note": "approved"},
            )
            assert r_rev.status_code == 200
            assert r_rev.json()["decision"]["status"] == "approved"

    try:
        asyncio.run(_run())
    finally:
        app.dependency_overrides.pop(get_db_session, None)


# ---------------------------------------------------------------------------
# 2. Concurrency, Idempotency, Retention & Fault Isolation Probes
# ---------------------------------------------------------------------------


def test_autonomous_concurrency_idempotency_retention_and_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _InMemoryExtras()
    monkeypatch.setattr(autonomous.extras, "load", store.load)
    monkeypatch.setattr(autonomous.extras, "save", store.save)

    async def slow_inputs(_session: Any, _ws: str) -> dict[str, Any]:
        await asyncio.sleep(0.005)
        return {
            "skus": [
                {"id": "sku-ok", "sku_code": "OK-1", "product_name": "Good", "cost_profile": _complete_cost_profile(), "source_images": ["https://cdn.example.com/1.png"]},
                {"id": "sku-bad", "sku_code": "BAD-1", "product_name": "Bad", "cost_profile": {**_complete_cost_profile(), "price": ["bad"]}, "source_images": []},
                {"id": "sku-nan", "sku_code": "NAN-1", "product_name": "Nan", "cost_profile": {**_complete_cost_profile(), "price": float("nan")}, "source_images": []},
                {"id": "sku-miss", "sku_code": "MISS-1", "product_name": "Miss", "cost_profile": None, "source_images": []},
            ],
            "tasks": [],
            "releases": [],
            "collections": [],
            "commerce": {"status": "HOLD", "missing": ["sales_snapshot"]},
        }

    monkeypatch.setattr(autonomous, "_load_workspace_inputs", slow_inputs)
    ws = f"ws_conc_{uuid.uuid4().hex[:6]}"

    async def _run() -> None:
        same_key = await asyncio.gather(*[
            autonomous.run_autonomous_sweep(
                _DummySkuSession(),
                workspace_id=ws,
                actor_id=f"u_{i}",
                idempotency_key="shared-idem",
            )
            for i in range(10)
        ])
        reused = [r["reused"] for r in same_key]
        assert reused.count(False) == 1
        assert reused.count(True) == 9

        distinct = await asyncio.gather(*[
            autonomous.run_autonomous_sweep(
                _DummySkuSession(),
                workspace_id=ws,
                actor_id="u_conc",
                idempotency_key=f"distinct-{i}",
            )
            for i in range(25)
        ])
        assert all(not r["reused"] for r in distinct)

        state = await autonomous.get_state(ws)
        assert len(state["cycles"]) == 20
        json.dumps(state, allow_nan=False)
        latest = state["cycles"][-1]
        assert latest["scanned_skus"] == 4
        held_skus = {h["sku_id"] for h in latest["held_items"]}
        assert {"sku-bad", "sku-nan", "sku-miss"} <= held_skus

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# 3. SSRF, Path Traversal, Decompression Bomb & Subprocess Probes
# ---------------------------------------------------------------------------


def test_ssrf_and_path_traversal_blocked_across_media_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)
    store = _InMemoryExtras()
    monkeypatch.setattr(video_director_extra, "load", store.load)
    monkeypatch.setattr(video_director_extra, "save", store.save)

    ws = "ws_sec"
    sku = _dummy_sku(ws)
    tokens = set_workspace_context("u_ed", ws, "editor")
    bad_urls = [
        "http://127.0.0.1/etc/passwd",
        "http://127.0.0.1:8000/api/state",
        "http://localhost/etc/passwd",
        "http://[::1]/etc/passwd",
        "http://[::ffff:127.0.0.1]/etc/passwd",
        "http://0.0.0.0/etc/passwd",
        "http://169.254.169.254/latest/meta-data/",
        "file:///etc/passwd",
        "../../etc/passwd",
        "/media/../../etc/passwd",
        "/media/%2e%2e/%2e%2e/etc/passwd",
        "/studio-assets/../../etc/passwd",
        "/media/workspaces/other_ws/secret.png",
    ]

    async def _run() -> None:
        for url in bad_urls:
            with pytest.raises(WorkbenchError) as exc1:
                await polish.direct_polish_image(_DummySkuSession(sku), {"operation": "split_layers", "image_url": url})
            assert exc1.value.status in (400, 404)

            with pytest.raises(WorkbenchError) as exc2:
                await media_grid.slice_grid_image(_DummySkuSession(sku), {"image_url": url, "rows": 2, "cols": 2})
            assert exc2.value.status in (400, 404)

            with pytest.raises(WorkbenchError) as exc3:
                await video_director_extra.extract_video_frames(_DummySkuSession(sku), sku.id, {"source_ref": url})
            assert exc3.value.status in (400, 404)

            with pytest.raises(WorkbenchError) as exc4:
                await video_director_extra.export_timeline_video(_DummySkuSession(sku), sku.id, {"video_refs": [url]})
            assert exc4.value.status in (400, 404)

            with pytest.raises(WorkbenchError) as exc5:
                await video_director_extra.export_timeline_video(_DummySkuSession(sku), sku.id, {"bgm_ref": url})
            assert exc5.value.status in (400, 404)

    try:
        asyncio.run(_run())
    finally:
        reset_workspace_context(tokens)


def test_media_grid_5x5_vs_5x3_and_100m_pixel_decompression_bomb(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)
    ws = "ws_bomb"
    sku = _dummy_sku(ws)
    tokens = set_workspace_context("u_ed", ws, "editor")
    small_url = _make_data_url(120, 120)
    bomb_100m_url = _make_data_url(10000, 10000, mode="1")

    async def _run() -> None:
        ok = await media_grid.slice_grid_image(_DummySkuSession(sku), {"image_url": small_url, "rows": 5, "cols": 5})
        assert ok["total"] == 25

        with pytest.raises(WorkbenchError) as bad_grid:
            await media_grid.slice_grid_image(_DummySkuSession(sku), {"image_url": small_url, "rows": 5, "cols": 3})
        assert bad_grid.value.status == 400

        with pytest.raises(WorkbenchError) as polish_bomb:
            await polish.direct_polish_image(_DummySkuSession(sku), {"operation": "split_layers", "image_url": bomb_100m_url})
        assert polish_bomb.value.status == 422

        # Regression probe: media_grid must ALSO reject > MAX_SAFE_IMAGE_PIXELS (100M px) instead of only > 2x limit
        with pytest.raises(WorkbenchError) as grid_bomb:
            await media_grid.slice_grid_image(_DummySkuSession(sku), {"image_url": bomb_100m_url, "rows": 2, "cols": 2})
        assert grid_bomb.value.status == 422

    try:
        asyncio.run(_run())
    finally:
        reset_workspace_context(tokens)


def test_ffmpeg_missing_503_hold_and_frame_cap(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)
    store = _InMemoryExtras()
    monkeypatch.setattr(video_director_extra, "load", store.load)
    monkeypatch.setattr(video_director_extra, "save", store.save)

    ws = "ws_ffmpeg"
    sku = _dummy_sku(ws)
    tokens = set_workspace_context("u_ed", ws, "editor")

    mp4_path = tmp_path / "tiny.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=2",
            "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
            "-shortest", "-c:v", "libx264", "-c:a", "aac", str(mp4_path),
        ],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    mp4_url = "data:video/mp4;base64," + base64.b64encode(mp4_path.read_bytes()).decode("ascii")

    async def _run_caps() -> None:
        res = await video_director_extra.extract_video_frames(
            _DummySkuSession(sku),
            sku.id,
            {"source_ref": mp4_url, "max_frames": 99, "timestamps": [0.1 * i for i in range(20)]},
        )
        assert len(res["frames"]) <= 12

    try:
        asyncio.run(_run_caps())

        # Simulated missing ffmpeg -> 503 HOLD
        monkeypatch.setattr(video_director_extra.shutil, "which", lambda _name: None)
        mini = FastAPI()
        mini.include_router(video_director_extra.router)
        mini.dependency_overrides[get_db_session] = lambda: _DummySkuSession(sku)

        async def _run_hold() -> None:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=mini), base_url="http://test") as client:
                r1 = await client.post(f"/api/skus/{sku.id}/video-storyboard/extract-frames", json={"source_ref": mp4_url})
                r2 = await client.post(f"/api/skus/{sku.id}/video-storyboard/export-video", json={})
                assert r1.status_code == 503
                assert r1.json()["status"] == "HOLD"
                assert r1.json()["reason"] == "ffmpeg_unavailable"
                assert r2.status_code == 503
                assert r2.json()["status"] == "HOLD"
                assert r2.json()["reason"] == "ffmpeg_unavailable"

        asyncio.run(_run_hold())
    finally:
        reset_workspace_context(tokens)


def test_export_video_rejects_non_numeric_duration_and_subtitle_timestamps_with_400(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)
    store = _InMemoryExtras()
    monkeypatch.setattr(video_director_extra, "load", store.load)
    monkeypatch.setattr(video_director_extra, "save", store.save)

    ws = "ws_exp_val"
    sku = _dummy_sku(ws)
    tokens = set_workspace_context("u_ed", ws, "editor")

    async def _run() -> None:
        with pytest.raises(WorkbenchError) as e1:
            await video_director_extra.export_timeline_video(
                _DummySkuSession(sku), sku.id, {"duration_sec": "not_a_number"}
            )
        assert e1.value.status == 400

        with pytest.raises(WorkbenchError) as e2:
            await video_director_extra.export_timeline_video(
                _DummySkuSession(sku),
                sku.id,
                {"timeline": {"subtitle_track": [{"text": "hello", "start_sec": "bad"}]}},
            )
        assert e2.value.status == 400

    try:
        asyncio.run(_run())
    finally:
        reset_workspace_context(tokens)


# ---------------------------------------------------------------------------
# 4. Workflow Gate & Group Probes
# ---------------------------------------------------------------------------


def test_workflow_group_skipping_and_selection_gate_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _InMemoryExtras()
    monkeypatch.setattr(workflow_runs, "load", store.load)
    monkeypatch.setattr(workflow_runs, "save", store.save)

    ws = "ws_wf_probe"
    tokens = set_workspace_context("u_ed", ws, "editor")

    canvas = {
        "nodes": [
            {"id": "grp_1", "type": "groupNode", "position": {"x": 0, "y": 0}, "data": {"label": "G1", "nodeIds": ["img_1", "img_2"]}},
            {"id": "src_1", "type": "sourceNode", "position": {"x": 0, "y": 0}, "data": {"label": "S"}},
            {"id": "brd_1", "type": "brandNode", "position": {"x": 0, "y": 0}, "data": {"label": "B"}},
            {"id": "pln_1", "type": "plannerNode", "position": {"x": 0, "y": 0}, "data": {"label": "P"}},
            {"id": "img_1", "type": "renderNode", "position": {"x": 0, "y": 0}, "data": {"label": "I1", "taskId": "t1"}},
            {"id": "img_2", "type": "renderNode", "position": {"x": 0, "y": 0}, "data": {"label": "I2", "taskId": "t2"}},
            {"id": "gate_1", "type": "selectionGateNode", "position": {"x": 0, "y": 0}, "data": {"label": "G1", "topK": 1}},
            {"id": "vid_1", "type": "renderNode", "position": {"x": 0, "y": 0}, "data": {"label": "V1", "taskId": "tv"}},
            {"id": "gate_2", "type": "selectionGateNode", "position": {"x": 0, "y": 0}, "data": {"label": "G2", "topK": 1}},
        ],
        "edges": [
            {"id": "e1", "source": "src_1", "target": "pln_1", "sourceHandle": "image-out", "targetHandle": "image-in"},
            {"id": "e2", "source": "brd_1", "target": "pln_1", "sourceHandle": "brand-out", "targetHandle": "brand-in"},
            {"id": "e3", "source": "pln_1", "target": "img_1", "sourceHandle": "plan-out", "targetHandle": "plan-in"},
            {"id": "e4", "source": "pln_1", "target": "img_2", "sourceHandle": "plan-out", "targetHandle": "plan-in"},
            {"id": "e5", "source": "img_1", "target": "gate_1", "sourceHandle": "render-out", "targetHandle": "render-in"},
            {"id": "e6", "source": "img_2", "target": "gate_1", "sourceHandle": "render-out", "targetHandle": "render-in"},
            {"id": "e7", "source": "gate_1", "target": "vid_1", "sourceHandle": "plan-out", "targetHandle": "plan-in"},
            {"id": "e8", "source": "vid_1", "target": "gate_2", "sourceHandle": "render-out", "targetHandle": "render-in"},
            {"id": "e_grp", "source": "grp_1", "target": "gate_1", "sourceHandle": "image-out", "targetHandle": "render-in"},
        ],
    }
    issues = workflow.validate_workflow(canvas, task_ids={"t1", "t2", "tv"}, source_image_count=1, brand_bound=True)
    assert not [i for i in issues if i["severity"] == "error"]

    trace = workflow_runs._initial_background_trace(canvas, {})
    assert "grp_1" not in [t["nodeId"] for t in trace]

    run = WorkflowRun(
        id="run-g1",
        workspace_id=ws,
        sku_id="sku-1",
        workflow_version=1,
        execution_json={
            "source": "draft",
            "runner": "worker",
            "actor_id": "u_ed",
            "sha256": "abc",
            "inputs": {
                "canvas": canvas,
                "sku": {"id": "sku-1", "sku_code": "KJF-1", "product_name": "Test", "source_images": ["/media/a.png"]},
                "brand": {"id": "b1", "name": "Brand"},
                "tasks": [
                    {"id": "t1", "node_id": "img_1", "task_type": "main", "title": "I1", "status": "COMPLETED", "prompt_payload": {}},
                    {"id": "t2", "node_id": "img_2", "task_type": "scene", "title": "I2", "status": "COMPLETED", "prompt_payload": {}},
                    {"id": "tv", "node_id": "vid_1", "task_type": "video", "title": "V1", "status": "PAUSED_FOR_APPROVAL", "prompt_payload": {}},
                ],
            },
            "observations": {},
        },
        status="PAUSED_FOR_SELECTION",
        node_count=8,
        success_count=5,
        trace_json=workflow_runs._initial_background_trace(canvas, {"outputs": {"src_1": {}, "brd_1": {}, "pln_1": {}, "img_1": {}, "img_2": {}}}),
        checkpoint_json={
            "outputs": {"src_1": {}, "brd_1": {}, "pln_1": {}, "img_1": {}, "img_2": {}},
            "paused_gate_node_id": "gate_1",
            "gate_candidates": {
                "gate_1": [
                    {"node_id": "img_1", "task_id": "t1", "label": "I1", "image_url": "/media/1.png"},
                    {"node_id": "img_2", "task_id": "t2", "label": "I2", "image_url": "/media/2.png"},
                ]
            },
        },
        idempotency_key="gate-g1",
        timeout_seconds=300,
        heartbeat_at=utc_now(),
        started_at=utc_now(),
    )

    class _GateSession:
        async def execute(self, _stmt: Any) -> Any:
            return SimpleNamespace(scalar_one_or_none=lambda: run, scalars=lambda: [])

        async def scalar(self, _stmt: Any) -> Any:
            return run

        async def get(self, _model: Any, _pk: Any) -> Any:
            return SimpleNamespace(sku_code="KJF-1")

        async def commit(self) -> None:
            pass

    gs = _GateSession()

    async def _run() -> None:
        # While paused, worker must NOT claim downstream video node
        assert await workflow_runs.claim_background_workflow_node(gs, run.id) is None

        # Wrong gate node (gate_2) must be rejected while paused at gate_1
        with pytest.raises(WorkbenchError) as wrong_gate:
            await workflow_runs.select_workflow_gate(gs, run.id, "gate_2", {"id": "u_ed"}, selected_node_ids=["img_1"])
        assert wrong_gate.value.status == 409

        # Valid selection via task_ids + idempotent replay with identical task_ids
        r1 = await workflow_runs.select_workflow_gate(
            gs, run.id, "gate_1", {"id": "u_ed"}, selected_node_ids=[], selected_task_ids=["t1"]
        )
        assert r1["idempotency_reused"] is False
        r2 = await workflow_runs.select_workflow_gate(
            gs, run.id, "gate_1", {"id": "u_ed"}, selected_node_ids=[], selected_task_ids=["t1"]
        )
        assert r2["idempotency_reused"] is True

    try:
        asyncio.run(_run())
    finally:
        reset_workspace_context(tokens)
