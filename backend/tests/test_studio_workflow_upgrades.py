"""Tests for batch SKU edit/delete, Konva design_elements persistence, and Global AI Copilot."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any

import pytest

from app.models import RenderTask, SkuProject
from app.workbench.authz import required_write_role
from app.workbench.copilot import _build_local_advisor_response, run_copilot_chat
from app.workbench.extras import default_document
from app.workbench.service import (
    WorkbenchError,
    delete_sku,
    delete_skus_batch,
    update_profile,
    update_task,
)
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    reset_workspace_context,
    set_workspace_context,
)


class _ScalarList:
    def __init__(self, items: list[Any]):
        self._items = items

    def __iter__(self):
        return iter(self._items)

    def all(self) -> list[Any]:
        return list(self._items)


class _FakeResult:
    def __init__(self, items: list[Any]):
        self._items = items

    def scalar_one_or_none(self) -> Any:
        return self._items[0] if self._items else None

    def scalars(self) -> _ScalarList:
        return _ScalarList(self._items)


class _FakeAsyncSession:
    def __init__(self, results: list[list[Any]]):
        self._results = list(results)
        self.deleted: list[Any] = []
        self.committed = False
        self.executed_statements: list[Any] = []

    async def execute(self, stmt: Any) -> _FakeResult:
        self.executed_statements.append(stmt)
        items = self._results.pop(0) if self._results else []
        return _FakeResult(items)

    async def delete(self, obj: Any) -> None:
        self.deleted.append(obj)

    async def commit(self) -> None:
        self.committed = True

    async def flush(self) -> None:
        return None


def _make_sku(sku_id: str, code: str, name: str) -> SkuProject:
    now = datetime.now(timezone.utc)
    return SkuProject(
        id=sku_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code=code,
        product_name=name,
        selling_points=["便携", "不锈钢磨芯"],
        source_images=["/media/demo.jpg"],
        competitor_images=[],
        cutout_image_url="/media/demo.jpg",
        canvas_json={"nodes": [], "edges": []},
        canvas_revision=1,
        status="DRAFT",
        created_at=now,
    )


def _make_task(sku_id: str, task_id: str, status: str = "COMPLETED") -> RenderTask:
    now = datetime.now(timezone.utc)
    return RenderTask(
        id=task_id,
        sku_id=sku_id,
        node_id=f"node_{task_id}",
        task_type="main",
        slot_index=0,
        workflow_key="wf_relight_main",
        status=status,
        retry_count=0,
        queue_generation=0,
        output_url="/media/demo.png",
        prompt_payload={"title": "主图", "safe_area": "bottom"},
        updated_at=now,
    )


def test_new_routes_rbac_policy() -> None:
    assert required_write_role("DELETE", "/api/skus/sku-1") == "editor"
    assert required_write_role("POST", "/api/skus/batch-delete") == "editor"
    assert required_write_role("POST", "/api/copilot/chat") == "viewer"


def test_new_routes_registered_in_openapi() -> None:
    from app.main import app

    paths = app.openapi()["paths"]
    assert "delete" in paths["/api/skus/{sku_id}"]
    assert "post" in paths["/api/skus/batch-delete"]
    assert "post" in paths["/api/copilot/chat"]


def test_update_profile_edits_sku_code_and_rejects_duplicate(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.service.load", lambda: doc)
        monkeypatch.setattr("app.workbench.service.save", lambda updated: None)

        sku = _make_sku("sku-1", "SKU-OLD", "旧商品名")
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "admin")
        try:
            # Successful edit (no duplicate found -> [])
            session = _FakeAsyncSession([[sku], []])
            updated = await update_profile(
                session,
                "sku-1",
                {
                    "sku_code": "SKU-NEW",
                    "product_name": "旗舰磨豆机 Pro",
                    "selling_points": ["航空铝机身", "36档精调"],
                    "target_lang": "ru",
                    "notes": "Ozon 主推款",
                },
            )
            assert session.committed is True
            assert updated["sku_code"] == "SKU-NEW"
            assert updated["product_name"] == "旗舰磨豆机 Pro"
            assert updated["selling_points"] == ["航空铝机身", "36档精调"]
            assert updated["target_lang"] == "ru"
            assert updated["notes"] == "Ozon 主推款"

            # Duplicate sku_code -> 409
            dup_session = _FakeAsyncSession([[sku], ["other-sku-id"]])
            with pytest.raises(WorkbenchError) as exc:
                await update_profile(dup_session, "sku-1", {"sku_code": "SKU-TAKEN"})
            assert exc.value.status == 409
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_delete_sku_blocks_rendering_and_deletes_idle(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-1"] = {"notes": "temp"}
        monkeypatch.setattr("app.workbench.service.load", lambda: doc)
        monkeypatch.setattr("app.workbench.service.save", lambda updated: None)

        sku = _make_sku("sku-1", "SKU-DEL-01", "待删商品")
        running_task = _make_task("sku-1", "t-run", status="RENDERING")
        done_task = _make_task("sku-1", "t-done", status="COMPLETED")

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "admin")
        try:
            busy_session = _FakeAsyncSession([[sku], [running_task]])
            with pytest.raises(WorkbenchError) as exc:
                await delete_sku(busy_session, "sku-1")
            assert exc.value.status == 409

            idle_session = _FakeAsyncSession([[sku], [done_task], [], [], [], [], [], [], []])
            res = await delete_sku(idle_session, "sku-1")
            assert res == {"ok": True, "deleted_id": "sku-1", "sku_code": "SKU-DEL-01"}
            assert sku in idle_session.deleted
            assert "sku-1" not in doc["sku_meta"]
            assert idle_session.committed is True

            sku2 = _make_sku("sku-2", "SKU-DEL-02", "批量删除商品")
            batch_session = _FakeAsyncSession([[sku2], [], [], [], [], [], []])
            batch_res = await delete_skus_batch(batch_session, ["sku-2"])
            assert batch_res["count"] == 1
            assert batch_res["deleted_ids"] == ["sku-2"]
            assert sku2 in batch_session.deleted
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_update_task_persists_design_elements(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.service.load", lambda: doc)
        task = _make_task("sku-1", "t-1", status="COMPLETED")
        session = _FakeAsyncSession([[task]])

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "admin")
        try:
            res = await update_task(
                session,
                "t-1",
                {
                    "design_elements": [
                        {
                            "id": "el_1",
                            "kind": "badge",
                            "name": "爆款角标",
                            "text": "ХИТ ПРОДАЖ",
                            "x": 24,
                            "y": 24,
                            "width": 140,
                            "height": 36,
                            "rotation": 0,
                            "opacity": 1,
                            "locked": False,
                            "visible": True,
                        }
                    ]
                },
            )
            assert session.committed is True
            elements = res["prompt_payload"]["design_elements"]
            assert len(elements) == 1
            assert elements[0]["text"] == "ХИТ ПРОДАЖ"
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_returns_structured_rationale_and_studio_actions(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-1"] = {"target_lang": "ru", "marketplace_profile": "ozon_product_image"}
        monkeypatch.setattr("app.workbench.copilot.load", lambda: doc)
        monkeypatch.setattr("app.workbench.copilot.provider_ready", lambda: False)

        sku = _make_sku("sku-1", "OZON-001", "便携磨豆机")
        task = _make_task("sku-1", "t-1", status="COMPLETED")
        session = _FakeAsyncSession([[sku], [task]])

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "viewer")
        try:
            reply = await run_copilot_chat(
                session,
                {
                    "message": "帮我加一个俄语促销角标和价签",
                    "history": [],
                    "context": {
                        "active_view": "studio",
                        "sku_id": "sku-1",
                        "task_id": "t-1",
                    },
                },
            )
            assert reply["mode"] == "local-advisor"
            assert "OZON-001" in reply["context_label"]
            assert len(reply["rationale"]) >= 2
            assert any(a["kind"] == "studio_add_element" for a in reply["actions"])
            assert len(reply["follow_ups"]) >= 2
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_engine_troubleshooting_action() -> None:
    ctx = {
        "active_view": "settings",
        "view_label": "系统设置",
        "sku_count": 0,
        "runtime": {
            "vlm_provider": "offline",
            "vlm_ready": False,
            "comfyui_mode": "offline",
            "image_ready": False,
            "video_ready": False,
            "preview_only": True,
        },
        "sku": None,
        "brand": None,
        "task": None,
        "selected_node": None,
    }
    res = _build_local_advisor_response("为什么一直是离线预览？怎么配置模型？", ctx)
    assert any(a["kind"] == "open_engine_settings" for a in res["actions"])
    assert any(r["tone"] == "warn" for r in res["rationale"])


def test_real_product_photo_offline_preview_preserves_dimensions() -> None:
    from io import BytesIO
    from PIL import Image
    from app.services.preview import render_product_preview_png, render_source_png

    source = render_source_png()
    out = render_product_preview_png(
        source,
        "Nordic warm morning sunlight, product on right third",
        width=768,
        height=1024,
    )
    assert out.startswith(b"\x89PNG")
    img = Image.open(BytesIO(out))
    assert img.size == (768, 1024)


def test_build_state_includes_generated_task_and_brand_logo_assets(monkeypatch) -> None:
    from app.models import BrandPreset, utc_now
    from app.workbench import service as wb_service
    from app.workbench.extras import default_document

    async def scenario() -> None:
        sku = _make_sku("sku-asset-1", "ASSET-01", "磨豆机")
        task = _make_task("sku-asset-1", "task-asset-1", status="COMPLETED")
        task.output_url = "/media/outputs/rendered_main.png"
        sku.render_tasks = [task]
        brand = BrandPreset(
            id="brand-1",
            workspace_id=DEFAULT_WORKSPACE_ID,
            name="北欧极简",
            color_palette={"primary": "#111827", "accent": "#E5A93C"},
        )
        brand.created_at = utc_now()
        brand.updated_at = utc_now()

        doc = default_document()
        doc["brand_meta"] = {
            "brand-1": {"logo_url": "/media/logos/nordic.png", "logo_dark_url": ""}
        }

        async def _fake_queue(_session, _ws):
            return {"activeJobs": 0, "queuedJobs": 0, "maxJobs": 2}

        async def _fake_sign(payload):
            return payload

        monkeypatch.setattr(wb_service, "load", lambda: doc)
        monkeypatch.setattr(wb_service, "read_workspace_queue", _fake_queue)
        monkeypatch.setattr(wb_service, "sign_media_refs", _fake_sign)

        class _StateSession(_FakeAsyncSession):
            async def scalar(self, _stmt):
                return 1

        session = _StateSession(
            [
                [sku],      # skus
                [brand],    # brands
                [],         # layouts
                [],         # assets
                [],         # workspace_members
            ]
        )
        tokens = set_workspace_context("", DEFAULT_WORKSPACE_ID, "admin")
        try:
            state = await wb_service.build_state(session)
            by_type = {}
            for item in state["assets"]:
                by_type.setdefault(item["asset_type"], []).append(item["url"])
            assert "/media/outputs/rendered_main.png" in by_type.get("generated", [])
            assert "/media/logos/nordic.png" in by_type.get("logo", [])
            assert "/media/demo.jpg" in by_type.get("source", [])
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_lovart_strategy_wizard_trace_and_placeholders(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-1"] = {
            "target_lang": "en",
            "marketplace_profile": "amazon_product_image",
            "reference_rules": [
                {
                    "url": "/media/demo.jpg",
                    "role": "主商品几何锁真",
                    "attach_when": "所有生图任务必挂",
                    "never_use_for": "严禁抄袭竞品文案与 Logo",
                }
            ],
        }
        monkeypatch.setattr("app.workbench.copilot.load", lambda: doc)
        monkeypatch.setattr("app.workbench.copilot.provider_ready", lambda: False)

        sku = _make_sku("sku-1", "AMZ-778", "无线车载吸尘器")
        task = _make_task("sku-1", "t-1", status="COMPLETED")
        session = _FakeAsyncSession([[sku], [task]])

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            reply = await run_copilot_chat(
                session,
                {
                    "message": "按 3 步向导制定视觉策略",
                    "skill_id": "ecommerce-strategy",
                    "pinned_refs": [
                        {
                            "kind": "reference_board",
                            "label": "参考规则板 (1 条)",
                            "detail": "主商品几何锁真",
                        }
                    ],
                    "wizard_answers": {
                        "channel": "Amazon 主图/A+ (1:1 纯白+场景)",
                        "delivery_mode": "纯净无字底图 + 精修台叠矢量字",
                        "tone": "德系极简高客单科技感",
                    },
                    "history": [],
                    "context": {
                        "active_view": "studio",
                        "sku_id": "sku-1",
                        "task_id": "t-1",
                    },
                },
            )
            assert reply["skill_used"]["id"] == "ecommerce-strategy"
            assert reply["skill_used"]["label"] == "电商视觉策略师"
            assert "Amazon" in reply["reply"]
            assert len(reply["trace_steps"]) >= 3
            assert any(step["status"] == "done" for step in reply["trace_steps"])
            assert isinstance(reply["placeholder_facts"], list)
            assert len(reply["placeholder_facts"]) >= 1
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_update_profile_persists_reference_rules(monkeypatch) -> None:
    from app.workbench import service as wb_service

    async def scenario() -> None:
        doc = default_document()
        saved_docs: list[dict] = []
        monkeypatch.setattr(wb_service, "load", lambda: doc)
        monkeypatch.setattr(wb_service, "save", lambda d: saved_docs.append(d))
        sku = _make_sku("sku-ref-1", "REF-01", "折叠手冲壶")
        sku.render_tasks = []
        session = _FakeAsyncSession([[sku]])

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            res = await wb_service.update_profile(
                session,
                "sku-ref-1",
                {
                    "reference_rules": [
                        {
                            "url": "/media/demo.jpg",
                            "role": "主商品几何锁真",
                            "attach_when": "全流程首帧与场景生图必挂",
                            "never_use_for": "禁止改变壶嘴比例或抄袭竞品标语",
                        }
                    ]
                },
            )
            assert session.committed is True
            assert len(saved_docs) == 1
            assert len(res["reference_rules"]) == 1
            assert res["reference_rules"][0]["role"] == "主商品几何锁真"
            assert "禁止改变壶嘴比例" in res["reference_rules"][0]["never_use_for"]
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_infer_asset_display_localizes_polish_grid_and_preserves_meta() -> None:
    from app.models import Asset
    from app.workbench.service import _infer_asset_display

    polish_bg = Asset(
        id="a-bg",
        workspace_id=DEFAULT_WORKSPACE_ID,
        asset_type="generated",
        url="/media/bg.png",
        tags=["direct_polish", "remove_bg", "SKU-NEW-986"],
    )
    assert _infer_asset_display(polish_bg, {}) == ("发丝去背 RGBA", "SKU-NEW-986")

    polish_4k = Asset(
        id="a-4k",
        workspace_id=DEFAULT_WORKSPACE_ID,
        asset_type="generated",
        url="/media/4k.png",
        tags=["direct_polish", "upscale_4k", "SKU-NEW-986"],
    )
    assert _infer_asset_display(polish_4k, {}) == ("4K 超清放大", "SKU-NEW-986")

    grid_slice = Asset(
        id="a-grid",
        workspace_id=DEFAULT_WORKSPACE_ID,
        asset_type="generated",
        url="/media/slice.png",
        tags=["grid_slice", "3x3", "SKU-NEW-986"],
    )
    assert _infer_asset_display(grid_slice, {}) == ("3x3 分镜切片", "SKU-NEW-986")

    with_meta = Asset(
        id="a-meta",
        workspace_id=DEFAULT_WORKSPACE_ID,
        asset_type="source",
        url="/media/src.png",
        tags=["SKU-NEW-986"],
    )
    assert _infer_asset_display(
        with_meta, {"label": "主图原片", "sku_code": "SKU-NEW-986"}
    ) == ("主图原片", "SKU-NEW-986")


def test_delete_sku_cleans_up_exclusive_assets_and_preserves_shared_or_other_skus(
    monkeypatch,
) -> None:
    from app.models import Asset, SkuArtifact

    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-del"] = {"logo_urls": ["/media/del-logo.png"]}
        doc["asset_meta"]["asset-meta-del"] = {"label": "上传原图", "sku_code": "SKU-E2E-1"}
        doc["asset_meta"]["asset-keep-other"] = {"label": "保留原图", "sku_code": "SKU-KEEP-1"}
        monkeypatch.setattr("app.workbench.service.load", lambda: doc)
        monkeypatch.setattr("app.workbench.service.save", lambda updated: None)

        sku_del = _make_sku("sku-del", "SKU-E2E-1", "待删测试品")
        sku_del.source_images = ["/media/shared.png", "/media/del-only.png"]
        sku_keep = _make_sku("sku-keep", "SKU-KEEP-1", "保留商品")
        sku_keep.source_images = ["/media/shared.png"]

        done_task = _make_task("sku-del", "t-del", status="COMPLETED")
        done_task.output_url = "/media/del-task.png"
        del_art = SkuArtifact(
            id="art-del",
            workspace_id=DEFAULT_WORKSPACE_ID,
            sku_id="sku-del",
            artifact_type="polish_remove_bg",
            url="/media/del-polish.png",
            label="直接精修 · 发丝去背 RGBA",
        )

        asset_polish = Asset(
            id="asset-polish-del",
            workspace_id=DEFAULT_WORKSPACE_ID,
            asset_type="generated",
            url="/media/del-polish.png",
            tags=["direct_polish", "remove_bg", "SKU-E2E-1"],
        )
        asset_grid = Asset(
            id="asset-grid-del",
            workspace_id=DEFAULT_WORKSPACE_ID,
            asset_type="generated",
            url="/media/del-grid.png",
            tags=["grid_slice", "3x3", "SKU-E2E-1"],
        )
        asset_meta_del = Asset(
            id="asset-meta-del",
            workspace_id=DEFAULT_WORKSPACE_ID,
            asset_type="logo",
            url="/media/del-logo.png",
            tags=["SKU-E2E-1"],
        )
        asset_shared = Asset(
            id="asset-shared",
            workspace_id=DEFAULT_WORKSPACE_ID,
            asset_type="source",
            url="/media/shared.png",
            tags=["SKU-E2E-1"],
        )
        asset_keep = Asset(
            id="asset-keep-other",
            workspace_id=DEFAULT_WORKSPACE_ID,
            asset_type="generated",
            url="/media/keep-polish.png",
            tags=["direct_polish", "remove_bg", "SKU-KEEP-1"],
        )

        session = _FakeAsyncSession(
            [
                [sku_del],          # _require_sku
                [done_task],        # select(RenderTask)
                [del_art],          # select(SkuArtifact)
                [],                 # delete(ComfyRenderDispatch)
                [],                 # delete(RenderTask)
                [],                 # delete(SkuArtifact)
                [],                 # delete(AIPatchEvent)
                [],                 # delete(WorkflowHttpDispatch)
                [],                 # delete(WorkflowRun)
                [sku_keep],         # remaining_skus
                [],                 # remaining_artifact_urls
                [],                 # remaining_task_urls
                [
                    asset_polish,
                    asset_grid,
                    asset_meta_del,
                    asset_shared,
                    asset_keep,
                ],                  # workspace_assets
                [],                 # delete(Asset)
            ]
        )

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "admin")
        try:
            res = await delete_sku(session, "sku-del")
            assert res == {"ok": True, "deleted_id": "sku-del", "sku_code": "SKU-E2E-1"}
            delete_asset_stmts = [
                stmt
                for stmt in session.executed_statements
                if "DELETE FROM assets" in str(stmt)
            ]
            assert len(delete_asset_stmts) == 1
            compiled = delete_asset_stmts[0].compile()
            deleted_ids = set(next(iter(compiled.params.values())))
            assert deleted_ids == {"asset-polish-del", "asset-grid-del", "asset-meta-del"}
            assert "asset-shared" not in deleted_ids
            assert "asset-keep-other" not in deleted_ids
            assert "asset-meta-del" not in doc["asset_meta"]
            assert "asset-keep-other" in doc["asset_meta"]
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())




