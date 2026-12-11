"""Unit tests for TapNow + LibTV + Lovart backend capabilities:
- Deterministic multi-grid storyboard slicer (2x2..4x4, SHA-256, SKU persistence, traversal security)
- LibTV script-to-shot + TapNow 3s Hook A/B Lab + Plot Deduction + Single-Shot Re-Shoot
- Unified 12-Skill Copilot router with white-box trace_steps & honest placeholder_facts
"""

from __future__ import annotations

import asyncio
import base64
import copy
import io
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from app.models import Asset, BrandPreset, RenderTask, SkuArtifact, SkuProject
from app.services import storage as media_storage
from app.workbench import media_grid
from app.workbench.authz import required_write_role
from app.workbench.copilot import (
    LOVART_SKILL_CATALOG,
    UNIFIED_SKILL_CATALOG,
    _ALLOWED_ACTION_KINDS,
    run_copilot_chat,
)
from app.workbench.extras import default_document
from app.workbench.service import WorkbenchError
from app.workbench.shape import sku_to_studio
from app.workbench.storyboard import (
    deduce_storyboard_shot,
    generate_or_save_storyboard,
    get_sku_storyboard,
    reshoot_storyboard_shot,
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
    def __init__(self, results: list[list[Any]] | None = None):
        self._results = list(results or [])
        self.added: list[Any] = []
        self.committed = False

    async def execute(self, _stmt: Any) -> _FakeResult:
        items = self._results.pop(0) if self._results else []
        return _FakeResult(items)

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def commit(self) -> None:
        self.committed = True

    async def flush(self) -> None:
        return None


def _make_sku(
    sku_id: str = "sku-video-1",
    code: str = "KJF-8801",
    name: str = "钛合金便携意式手冲磨豆机",
    brand_id: str | None = "brand-1",
) -> SkuProject:
    now = datetime.now(timezone.utc)
    return SkuProject(
        id=sku_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code=code,
        brand_id=brand_id,
        product_name=name,
        selling_points=[
            "36档精密微调不锈钢磨芯",
            "航空铝一体机身轻至380g",
            "15秒均匀出粉无细粉结块",
        ],
        source_images=["/media/demo_source.png"],
        competitor_images=["/media/demo_comp.png"],
        cutout_image_url="/media/demo_source.png",
        canvas_json={"nodes": [], "edges": []},
        canvas_revision=1,
        status="DRAFT",
        created_at=now,
    )


def _make_brand(brand_id: str = "brand-1") -> BrandPreset:
    now = datetime.now(timezone.utc)
    return BrandPreset(
        id=brand_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        name="北欧精密美学",
        color_palette={
            "primary": "#16181D",
            "accent": "#E5A93C",
            "bg": "#EAE4DC",
            "secondary": "#2B2F3A",
            "text": "#F3F4F6",
        },
        lighting_style="5200K 北窗柔光 + 45度侧逆轮廓光",
        camera_lens="Cooke S4 50mm",
        negative_prompts="no plastic glare, no distorted proportions",
        moodboard_urls=[],
        created_at=now,
    )


def _make_task(sku_id: str = "sku-video-1", task_id: str = "task-1") -> RenderTask:
    now = datetime.now(timezone.utc)
    return RenderTask(
        id=task_id,
        sku_id=sku_id,
        node_id=f"node_{task_id}",
        task_type="main",
        slot_index=0,
        workflow_key="wf_relight_main",
        status="COMPLETED",
        retry_count=0,
        queue_generation=0,
        output_url="/media/demo_grid.png",
        prompt_payload={"title": "主图", "safe_area": "bottom"},
        updated_at=now,
    )


def _make_distinct_grid_png(rows: int = 3, cols: int = 3, cell_size: int = 60) -> bytes:
    """生成每格颜色完全不同的多宫格测试 PNG，确保切分后每格 SHA-256 唯一。"""
    img = Image.new("RGB", (cols * cell_size, rows * cell_size))
    palette = [
        (220, 40, 40),
        (40, 180, 70),
        (45, 95, 225),
        (235, 195, 35),
        (185, 55, 200),
        (35, 190, 205),
        (240, 115, 30),
        (120, 80, 215),
        (60, 145, 115),
        (210, 75, 145),
        (90, 175, 45),
        (145, 120, 65),
        (45, 60, 120),
        (195, 160, 140),
        (80, 195, 155),
        (230, 80, 95),
    ]
    idx = 0
    for r in range(rows):
        for c in range(cols):
            color = palette[idx % len(palette)]
            block = Image.new("RGB", (cell_size, cell_size), color=color)
            img.paste(block, (c * cell_size, r * cell_size))
            idx += 1
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_routes_registered_in_openapi_and_rbac_policy() -> None:
    from app.main import app

    paths = app.openapi()["paths"]
    assert "post" in paths["/api/media/slice-grid"]
    assert "get" in paths["/api/skus/{sku_id}/video-storyboard"]
    assert "post" in paths["/api/skus/{sku_id}/video-storyboard"]
    assert "post" in paths["/api/skus/{sku_id}/video-storyboard/deduce"]
    assert "post" in paths["/api/skus/{sku_id}/video-storyboard/reshoot"]

    assert required_write_role("GET", "/api/skus/sku-1/video-storyboard") is None
    assert required_write_role("POST", "/api/media/slice-grid") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/video-storyboard") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/video-storyboard/deduce") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/video-storyboard/reshoot") == "editor"


def test_grid_slicer_3x3_unique_sha256_and_padding_and_sku_folders(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)

        async def _fake_store(
            filename: str, content: bytes, _content_type: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        monkeypatch.setattr(media_grid, "store_bytes", _fake_store)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) 3x3 from data URL -> 9 unique PNGs with distinct SHA-256
            png_3x3 = _make_distinct_grid_png(rows=3, cols=3, cell_size=60)
            data_url = "data:image/png;base64," + base64.b64encode(png_3x3).decode("ascii")
            sku_out = _make_sku(sku_id="sku-grid-out", code="GRID-OUT")
            session_out = _FakeAsyncSession([[sku_out]])

            res = await media_grid.slice_grid_image(
                session_out,
                {
                    "image_url": data_url,
                    "rows": 3,
                    "cols": 3,
                    "sku_id": sku_out.id,
                    "save_to_folder": "output",
                },
            )
            assert res["rows"] == 3
            assert res["cols"] == 3
            assert res["total"] == 9
            assert len(res["cells"]) == 9
            hashes = {cell["sha256"] for cell in res["cells"]}
            assert len(hashes) == 9
            for idx, cell in enumerate(res["cells"]):
                assert cell["index"] == idx
                assert cell["row"] == idx // 3
                assert cell["col"] == idx % 3
                assert cell["width"] == 60
                assert cell["height"] == 60
                assert len(cell["sha256"]) == 64
                assert cell["url"].startswith("/media/")
                saved_file = tmp_path / cell["url"].removeprefix("/media/")
                assert saved_file.is_file()
                with Image.open(saved_file) as im:
                    assert im.size == (60, 60)

            assert session_out.committed is True
            artifacts = [obj for obj in session_out.added if isinstance(obj, SkuArtifact)]
            assets = [obj for obj in session_out.added if isinstance(obj, Asset)]
            assert len(artifacts) == 9
            assert all(a.artifact_type == "grid_slice" for a in artifacts)
            assert len(assets) == 9

            # 2) 2x2 from local /media/... with signed query string & padding_px -> save to source
            png_2x2 = _make_distinct_grid_png(rows=2, cols=2, cell_size=80)
            local_file = tmp_path / "sheet_2x2.png"
            local_file.write_bytes(png_2x2)
            sku_src = _make_sku(sku_id="sku-grid-src", code="GRID-SRC")
            session_src = _FakeAsyncSession([[sku_src]])

            res2 = await media_grid.slice_grid_image(
                session_src,
                {
                    "image_url": "/media/sheet_2x2.png?sig=test_token",
                    "rows": 2,
                    "cols": 2,
                    "padding_px": 5,
                    "sku_id": sku_src.id,
                    "save_to_folder": "source",
                },
            )
            assert res2["total"] == 4
            assert len({c["sha256"] for c in res2["cells"]}) == 4
            assert all(c["width"] == 70 and c["height"] == 70 for c in res2["cells"])
            assert session_src.committed is True
            assert len(sku_src.source_images) == 1 + 4
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_grid_slicer_rejects_path_traversal_and_invalid_inputs(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        media_dir = tmp_path / "media_root"
        media_dir.mkdir()
        outside_file = tmp_path / "host_secret.png"
        outside_file.write_bytes(_make_distinct_grid_png(2, 2, 20))
        symlink_escape = media_dir / "escape.png"
        os.symlink(outside_file, symlink_escape)

        monkeypatch.setattr(media_storage, "MEDIA_ROOT", media_dir)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", media_dir)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            session = _FakeAsyncSession()
            traversal_urls = [
                "/media/../../etc/passwd",
                "/media/%2e%2e/%2e%2e/etc/passwd",
                "/media/%252e%252e/host_secret.png",
                "/media/escape.png",
                "/etc/passwd",
                "file:///etc/passwd",
                "../../../etc/passwd",
                "http://127.0.0.1:8080/etc/passwd",
            ]
            for bad_url in traversal_urls:
                with pytest.raises(WorkbenchError) as exc:
                    await media_grid.slice_grid_image(
                        session,
                        {"image_url": bad_url, "rows": 3, "cols": 3},
                    )
                assert exc.value.status == 400, f"Expected 400 for {bad_url}, got {exc.value.status}"

            # Cross-workspace isolation inside /media/workspaces/...
            with pytest.raises(WorkbenchError) as ws_exc:
                await media_grid.slice_grid_image(
                    session,
                    {"image_url": "/media/workspaces/other_workspace/grid.png", "rows": 2, "cols": 2},
                )
            assert ws_exc.value.status == 404

            # Invalid grid dimensions & options
            for bad_payload in (
                {"image_url": "/media/a.png", "rows": 1, "cols": 3},
                {"image_url": "/media/a.png", "rows": 5, "cols": 3},
                {"image_url": "/media/a.png", "rows": True, "cols": 3},
                {"image_url": "/media/a.png", "rows": 3, "cols": 3, "padding_px": -2},
                {"image_url": "/media/a.png", "rows": 3, "cols": 3, "save_to_folder": "hacked"},
            ):
                with pytest.raises(WorkbenchError) as val_exc:
                    await media_grid.slice_grid_image(session, bad_payload)
                assert val_exc.value.status == 400
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_storyboard_generation_hooks_ab_deduce_and_isolated_reshoot(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-video-1"] = {
            "target_lang": "en",
            "marketplace_profile": "tiktok",
            "reference_rules": [
                {
                    "url": "/media/demo_source.png",
                    "role": "主商品几何锁真",
                    "attach_when": "全片首帧与微距镜必挂",
                    "never_use_for": "禁止改变磨豆机摇柄与机身比例",
                }
            ],
        }
        save_calls = 0

        def _save(updated: dict) -> None:
            nonlocal save_calls
            save_calls += 1

        monkeypatch.setattr("app.workbench.storyboard.load", lambda: doc)
        monkeypatch.setattr("app.workbench.storyboard.save", _save)

        sku = _make_sku()
        brand = _make_brand()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) GET before generation -> storyboard is None
            initial = await get_sku_storyboard(_FakeAsyncSession([[sku], [brand]]), sku.id)
            assert initial == {"sku_id": sku.id, "storyboard": None}

            # 2) POST generate 15s storyboard -> 3 hooks A/B + 5 shots + asset_locks
            created = await generate_or_save_storyboard(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "platform": "tiktok",
                    "duration_sec": 15,
                    "camera_body": "Arricam LT",
                    "lens": "Cooke S4 50mm",
                    "lighting_kelvin": 5200,
                    "custom_brief": "突出航空铝冷冽光泽与36档咔嗒阻尼感",
                },
            )
            sb = created["storyboard"]
            assert created["sku_id"] == sku.id
            assert sb["platform"] == "tiktok"
            assert sb["aspect_ratio"] == "9:16"
            assert sb["duration_sec"] == 15
            assert sb["active_hook_id"] == "hook_a"
            assert len(sb["hooks_ab"]) == 3
            assert [h["variant"] for h in sb["hooks_ab"]] == ["A", "B", "C"]
            assert [h["angle"] for h in sb["hooks_ab"]] == [
                "痛点反差钩子",
                "微距质感钩子",
                "结果利益钩子",
            ]
            assert all(h["reuse_middle_shots"] is True for h in sb["hooks_ab"])
            assert len(sb["shots"]) == 5
            assert [s["shot_no"] for s in sb["shots"]] == [1, 2, 3, 4, 5]
            assert all(s["status"] == "ready" and s["reshoot_count"] == 0 for s in sb["shots"])
            lock_roles = {lock["role"] for lock in sb["asset_locks"]}
            assert {"product_dna", "reference_rule", "brand_vi", "lighting_lock"} <= lock_roles

            # Expose via sku_to_studio
            studio_view = sku_to_studio(sku, doc["sku_meta"][sku.id])
            assert studio_view["video_storyboard"]["id"] == sb["id"]

            # 3) Save user edits (switch active hook to hook_b)
            edited_sb = {**sb, "active_hook_id": "hook_b"}
            saved_edit = await generate_or_save_storyboard(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {"storyboard": edited_sb},
            )
            assert saved_edit["storyboard"]["active_hook_id"] == "hook_b"

            # 4) LibTV Plot Deduction: BEFORE shot_2
            deduced_before = await deduce_storyboard_shot(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "anchor_shot_id": "shot_2",
                    "direction": "before",
                    "director_hint": "手部自然拧开磨豆机上盖过渡",
                },
            )
            sb_after_before = deduced_before["storyboard"]
            bridge_before = deduced_before["deduced_shot"]
            assert len(sb_after_before["shots"]) == 6
            assert [s["shot_no"] for s in sb_after_before["shots"]] == [1, 2, 3, 4, 5, 6]
            assert sb_after_before["shots"][1]["id"] == bridge_before["id"]
            assert bridge_before["phase"] == "bridge"
            assert bridge_before["status"] == "deduced"
            assert bridge_before["camera_body"] == "Arricam LT"
            assert bridge_before["lens"] == "Cooke S4 50mm"
            assert bridge_before["lighting_kelvin"] == 5200
            assert "手部自然拧开磨豆机上盖过渡" in bridge_before["visual_prompt"]

            # 5) LibTV Plot Deduction: AFTER shot_3
            deduced_after = await deduce_storyboard_shot(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "anchor_shot_id": "shot_3",
                    "direction": "after",
                    "director_hint": "咖啡粉均匀落入粉碗特写承接",
                },
            )
            sb_after_both = deduced_after["storyboard"]
            bridge_after = deduced_after["deduced_shot"]
            assert len(sb_after_both["shots"]) == 7
            assert [s["shot_no"] for s in sb_after_both["shots"]] == [1, 2, 3, 4, 5, 6, 7]
            shot3_idx = next(
                i for i, s in enumerate(sb_after_both["shots"]) if s["id"] == "shot_3"
            )
            assert sb_after_both["shots"][shot3_idx + 1]["id"] == bridge_after["id"]
            assert bridge_after["status"] == "deduced"

            # 6) LibTV Single-Shot Re-Shoot: ONLY targeted shot changes; EVERY other shot is untouched!
            pre_reshoot_others = {
                s["id"]: copy.deepcopy(s)
                for s in sb_after_both["shots"]
                if s["id"] != "shot_2"
            }
            reshoot_res = await reshoot_storyboard_shot(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "shot_id": "shot_2",
                    "director_note": "强化不锈钢磨芯微距金属反光，速度放慢30%",
                    "camera_body": "Sony Venice 2",
                    "lens": "85mm f/2.8 Macro",
                    "lighting_kelvin": 3200,
                },
            )
            updated_shot = reshoot_res["updated_shot"]
            final_shots = reshoot_res["storyboard"]["shots"]
            assert updated_shot["id"] == "shot_2"
            assert updated_shot["reshoot_count"] == 1
            assert updated_shot["status"] == "reshoot_done"
            assert updated_shot["camera_body"] == "Sony Venice 2"
            assert updated_shot["lens"] == "85mm f/2.8 Macro"
            assert updated_shot["lighting_kelvin"] == 3200
            assert "强化不锈钢磨芯微距金属反光" in updated_shot["visual_prompt"]
            assert "Sony Venice 2" in updated_shot["visual_prompt"]
            assert "85mm f/2.8 Macro" in updated_shot["visual_prompt"]
            assert "3200K" in updated_shot["visual_prompt"]

            for shot in final_shots:
                if shot["id"] == "shot_2":
                    continue
                assert shot == pre_reshoot_others[shot["id"]], (
                    f"Shot {shot['id']} was unexpectedly modified during single-shot reshoot!"
                )

            # Second reshoot increments reshoot_count to 2 cleanly
            reshoot_res_2 = await reshoot_storyboard_shot(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "shot_id": "shot_2",
                    "director_note": "微调为 4500K 暖白中性光",
                    "lighting_kelvin": 4500,
                },
            )
            assert reshoot_res_2["updated_shot"]["reshoot_count"] == 2
            assert reshoot_res_2["updated_shot"]["visual_prompt"].count("[Single-Shot Reshoot") == 1
            assert save_calls >= 5
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_12_skill_catalog_and_all_five_tapnow_libtv_skills(monkeypatch) -> None:
    assert len(LOVART_SKILL_CATALOG) == 12
    assert UNIFIED_SKILL_CATALOG is LOVART_SKILL_CATALOG
    assert "open_video_storyboard" in _ALLOWED_ACTION_KINDS
    assert "slice_grid" in _ALLOWED_ACTION_KINDS

    expected_skills = [
        ("cinema-lens", "TapNow · 电影机光学与 3D 布光", "navigate"),
        ("grid-storyboard", "TapNow · 九宫格多景别与切分", "slice_grid"),
        ("hook-ab-lab", "TapNow · 3秒钩子 A/B 实验室", "open_video_storyboard"),
        ("script-to-shot", "LibTV · 剧本转结构化分镜表", "open_video_storyboard"),
        ("plot-deduction", "LibTV · 剧情推演与单镜重拍", "open_video_storyboard"),
    ]

    async def scenario() -> None:
        doc = default_document()
        doc["sku_meta"]["sku-video-1"] = {
            "target_lang": "en",
            "marketplace_profile": "tiktok",
            "reference_rules": [
                {
                    "url": "/media/demo_source.png",
                    "role": "主商品几何锁真",
                    "attach_when": "必挂",
                    "never_use_for": "禁止变形",
                }
            ],
            "video_storyboard": {
                "id": "sb_demo_1",
                "platform": "tiktok",
                "aspect_ratio": "9:16",
                "duration_sec": 15,
                "camera_body": "Arricam LT",
                "lens": "Cooke S4 50mm",
                "lighting_kelvin": 5200,
                "active_hook_id": "hook_b",
                "hooks_ab": [{"id": "hook_a"}, {"id": "hook_b"}, {"id": "hook_c"}],
                "shots": [
                    {"id": "shot_1", "status": "ready", "reshoot_count": 0},
                    {"id": "shot_2", "status": "deduced", "reshoot_count": 0},
                    {"id": "shot_3", "status": "reshoot_done", "reshoot_count": 2},
                ],
            },
        }
        monkeypatch.setattr("app.workbench.copilot.load", lambda: doc)
        monkeypatch.setattr("app.workbench.copilot.provider_ready", lambda: False)

        sku = _make_sku()
        task = _make_task()
        brand = _make_brand()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "viewer")
        try:
            for skill_id, expected_label, expected_action_kind in expected_skills:
                session = _FakeAsyncSession([[sku], [task], [brand]])
                reply = await run_copilot_chat(
                    session,
                    {
                        "message": f"/{skill_id} 请给出执行建议",
                        "history": [],
                        "context": {
                            "active_view": "studio",
                            "sku_id": sku.id,
                            "task_id": task.id,
                        },
                    },
                )
                assert reply["skill_used"] == {"id": skill_id, "label": expected_label}
                assert any(a["kind"] == expected_action_kind for a in reply["actions"]), (
                    f"Skill {skill_id} missing expected action {expected_action_kind}"
                )
                assert len(reply["trace_steps"]) >= 4
                assert any("短视频分镜台" in step["label"] for step in reply["trace_steps"])
                assert isinstance(reply["placeholder_facts"], list)
                assert len(reply["placeholder_facts"]) >= 1
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_main_route_handlers_end_to_end_and_30s_storyboard(
    monkeypatch, tmp_path: Path
) -> None:
    import json
    from app import main as app_main

    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.storyboard.load", lambda: doc)
        monkeypatch.setattr("app.workbench.storyboard.save", lambda _d: None)
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)

        async def _fake_store(
            filename: str, content: bytes, _content_type: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        published_reasons: list[str] = []

        async def _fake_invalidate(_ws_id: str, *, reason: str = "", sku_ids: set[str] | None = None) -> None:
            published_reasons.append(reason)

        monkeypatch.setattr(media_grid, "store_bytes", _fake_store)
        monkeypatch.setattr(app_main.workbench_sse_hub, "publish_invalidate", _fake_invalidate)

        sku = _make_sku(sku_id="sku-e2e-1", code="E2E-30S")
        brand = _make_brand()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) POST /api/media/slice-grid route wrapper -> 200 and 400 on traversal
            png_3x3 = _make_distinct_grid_png(3, 3, 40)
            data_url = "data:image/png;base64," + base64.b64encode(png_3x3).decode("ascii")
            resp_ok = await app_main.post_media_slice_grid(
                {"image_url": data_url, "rows": 3, "cols": 3, "sku_id": sku.id, "save_to_folder": "output"},
                db=_FakeAsyncSession([[sku]]),
            )
            assert resp_ok.status_code == 200
            body_ok = json.loads(resp_ok.body)
            assert body_ok["total"] == 9
            assert len({c["sha256"] for c in body_ok["cells"]}) == 9

            resp_bad = await app_main.post_media_slice_grid(
                {"image_url": "/media/../../etc/passwd", "rows": 3, "cols": 3},
                db=_FakeAsyncSession(),
            )
            assert resp_bad.status_code == 400

            # 2) POST /api/skus/{sku_id}/video-storyboard (30s Ozon video -> 6 shots)
            resp_sb = await app_main.post_video_storyboard(
                sku.id,
                {"platform": "ozon_video", "duration_sec": 30},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert resp_sb.status_code == 200
            sb_body = json.loads(resp_sb.body)
            assert sb_body["storyboard"]["platform"] == "ozon_video"
            assert sb_body["storyboard"]["aspect_ratio"] == "3:4"
            assert sb_body["storyboard"]["duration_sec"] == 30
            assert len(sb_body["storyboard"]["shots"]) == 6

            # 3) GET /api/skus/{sku_id}/video-storyboard
            resp_get = await app_main.get_video_storyboard(
                sku.id, db=_FakeAsyncSession([[sku], [brand]])
            )
            assert resp_get.status_code == 200
            assert json.loads(resp_get.body)["storyboard"]["id"] == sb_body["storyboard"]["id"]

            # 4) POST /deduce & /reshoot via route handlers
            resp_deduce = await app_main.post_video_storyboard_deduce(
                sku.id,
                {"anchor_shot_id": "shot_1", "direction": "after", "director_hint": "微距推轨衔接"},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert resp_deduce.status_code == 200
            assert len(json.loads(resp_deduce.body)["storyboard"]["shots"]) == 7

            resp_reshoot = await app_main.post_video_storyboard_reshoot(
                sku.id,
                {"shot_id": "shot_1", "director_note": "增加正面主光对比度"},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert resp_reshoot.status_code == 200
            assert json.loads(resp_reshoot.body)["updated_shot"]["reshoot_count"] == 1

            # 5) Invalid reshoot without director_note -> 400
            resp_reshoot_bad = await app_main.post_video_storyboard_reshoot(
                sku.id,
                {"shot_id": "shot_1", "director_note": "   "},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert resp_reshoot_bad.status_code == 400

            assert "media_grid_slice" in published_reasons
            assert "video_storyboard_updated" in published_reasons
            assert "video_storyboard_deduced" in published_reasons
            assert "video_storyboard_reshoot" in published_reasons
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())
