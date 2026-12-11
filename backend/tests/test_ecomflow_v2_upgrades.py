"""Comprehensive unit & route tests for EcomFlow Studio 2.0 Wave 2 Backend:
- Custom split grid-slicing (row_splits / col_splits / auto_trim_borders + validation)
- Lovart 2D Direct Polish (clean_texture / remove_bg RGBA / upscale_4k, Anti-Noop SHA-256 guard, security, cloud fallback)
- LibTV 4-Axis Continuity Ledger persistence & sku_to_studio exposure
- LibTV Cross-Shot & Claim-Evidence Ripple Impact Checker
- LibTV 4-Axis Competitor Video Breakdown + 4-Track Timeline with -60dB mute enforcement
- Cross-Border Pre-Listing Compliance Redline Audit (DE +25% overflow, prohibited claims, Amazon/Ozon/TikTok, Anti-Text-Leak)
- XSS-Safe 16:9 Launch Proposal HTML (html.escape verification)
- Copilot 12-skill catalog invariant + Wave 2 action kinds & white-box trace steps
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import sys
import types
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageDraw

from app.models import Asset, BrandPreset, RenderTask, SkuArtifact, SkuProject
from app.services import storage as media_storage
from app.workbench import continuity, media_grid, polish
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
    breakdown_competitor_video,
    generate_or_save_storyboard,
    save_storyboard_timeline,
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


def _make_sku(
    sku_id: str = "sku-v2-1",
    code: str = "KJF-V2-01",
    name: str = "钛合金意式手冲磨豆机",
    selling_points: list[str] | None = None,
    brand_id: str | None = "brand-v2-1",
    cost_profile: dict[str, Any] | None = None,
) -> SkuProject:
    now = datetime.now(timezone.utc)
    return SkuProject(
        id=sku_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code=code,
        brand_id=brand_id,
        product_name=name,
        selling_points=(
            selling_points
            if selling_points is not None
            else [
                "36档精密不锈钢磨芯",
                "航空铝机身轻至350g",
                "防水 IPX7 机身可冲洗",
            ]
        ),
        source_images=["/media/demo_source.png"],
        competitor_images=["/media/demo_comp.png"],
        cutout_image_url="/media/demo_source.png",
        cost_profile=cost_profile,
        canvas_json={"nodes": [], "edges": []},
        canvas_revision=1,
        status="DRAFT",
        created_at=now,
    )


def _make_brand(brand_id: str = "brand-v2-1") -> BrandPreset:
    now = datetime.now(timezone.utc)
    return BrandPreset(
        id=brand_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        name="Atelier Precision",
        color_palette={
            "primary": "#16181D",
            "accent": "#C88318",
            "bg": "#F7F7F5",
            "secondary": "#2B2F3A",
            "text": "#F3F4F6",
        },
        lighting_style="5200K 北窗柔光 + 45° 侧逆光",
        camera_lens="Cooke S4 50mm",
        negative_prompts="no plastic glare",
        moodboard_urls=[],
        created_at=now,
    )


def _make_task(
    sku_id: str = "sku-v2-1",
    task_id: str = "task-v2-1",
    task_type: str = "main",
    payload: dict[str, Any] | None = None,
) -> RenderTask:
    now = datetime.now(timezone.utc)
    return RenderTask(
        id=task_id,
        sku_id=sku_id,
        node_id=f"node_{task_id}",
        task_type=task_type,
        slot_index=0,
        workflow_key="wf_relight_main",
        status="COMPLETED",
        retry_count=0,
        queue_generation=0,
        output_url="/media/demo_out.png",
        prompt_payload=payload
        or {
            "title": "主图",
            "safe_area": "left",
            "aspect_ratio": "3:4",
            "positive_prompt": "Studio product shot, clean lighting, no watermark, no burned-in text",
            "overlay_copy_title": "36档精密不锈钢磨芯",
            "overlay_copy_sub": "防水 IPX7 机身可冲洗",
        },
        updated_at=now,
    )


def _png_data_url(img: Image.Image) -> tuple[str, bytes]:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    raw = buf.getvalue()
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii"), raw


def _make_product_on_studio_bg(size: tuple[int, int] = (120, 120)) -> Image.Image:
    img = Image.new("RGB", size, (245, 245, 243))
    draw = ImageDraw.Draw(img)
    w, h = size
    draw.rectangle((w // 4, h // 4, 3 * w // 4, 3 * h // 4), fill=(35, 95, 195))
    draw.ellipse((w // 3, h // 3, 2 * w // 3, 2 * h // 3), fill=(210, 140, 30))
    return img


def test_wave2_routes_registered_in_openapi_and_rbac() -> None:
    from app.main import app

    paths = app.openapi()["paths"]
    assert "post" in paths["/api/media/slice-grid"]
    assert "post" in paths["/api/media/direct-polish"]
    assert "get" in paths["/api/skus/{sku_id}/continuity-ledger"]
    assert "post" in paths["/api/skus/{sku_id}/continuity-ledger"]
    assert "post" in paths["/api/skus/{sku_id}/ripple-check"]
    assert "post" in paths["/api/skus/{sku_id}/video-storyboard/breakdown"]
    assert "post" in paths["/api/skus/{sku_id}/video-storyboard/timeline"]
    assert "get" in paths["/api/skus/{sku_id}/proposal-html"]
    assert "post" in paths["/api/skus/{sku_id}/compliance-audit"]

    assert required_write_role("GET", "/api/skus/sku-1/continuity-ledger") is None
    assert required_write_role("GET", "/api/skus/sku-1/proposal-html") is None
    assert required_write_role("POST", "/api/media/direct-polish") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/continuity-ledger") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/ripple-check") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/video-storyboard/breakdown") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/video-storyboard/timeline") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/compliance-audit") == "editor"


def test_grid_slicer_custom_splits_auto_trim_and_validation(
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
            # 1) Asymmetric row_splits & col_splits on 200x200 image
            sheet = Image.new("RGB", (200, 200), (20, 20, 20))
            draw = ImageDraw.Draw(sheet)
            y_pts = [0, 50, 150, 200]
            x_pts = [0, 60, 140, 200]
            colors = [
                (220, 40, 40), (40, 180, 70), (45, 95, 225),
                (235, 195, 35), (185, 55, 200), (35, 190, 205),
                (240, 115, 30), (120, 80, 215), (60, 145, 115),
            ]
            idx = 0
            for r in range(3):
                for c in range(3):
                    draw.rectangle((x_pts[c], y_pts[r], x_pts[c + 1] - 1, y_pts[r + 1] - 1), fill=colors[idx])
                    idx += 1
            data_url, _ = _png_data_url(sheet)

            res = await media_grid.slice_grid_image(
                _FakeAsyncSession(),
                {
                    "image_url": data_url,
                    "rows": 3,
                    "cols": 3,
                    "row_splits": [0.25, 0.75],
                    "col_splits": [0.3, 0.7],
                    "auto_trim_borders": False,
                },
            )
            assert res["total"] == 9
            assert res["row_splits"] == [0.25, 0.75]
            assert res["col_splits"] == [0.3, 0.7]
            assert res["auto_trim_borders"] is False
            widths_row0 = [c["width"] for c in res["cells"] if c["row"] == 0]
            heights_col0 = [c["height"] for c in res["cells"] if c["col"] == 0]
            assert widths_row0 == [60, 80, 60]
            assert heights_col0 == [50, 100, 50]
            assert len({c["sha256"] for c in res["cells"]}) == 9

            # 2) auto_trim_borders trims black outer gutters cleanly
            gutter_img = Image.new("RGB", (200, 200), (0, 0, 0))
            gdraw = ImageDraw.Draw(gutter_img)
            for r in range(2):
                for c in range(2):
                    x0, y0 = c * 100, r * 100
                    gdraw.rectangle((x0 + 10, y0 + 10, x0 + 89, y0 + 89), fill=colors[r * 2 + c])
            gutter_url, _ = _png_data_url(gutter_img)

            trimmed = await media_grid.slice_grid_image(
                _FakeAsyncSession(),
                {
                    "image_url": gutter_url,
                    "rows": 2,
                    "cols": 2,
                    "auto_trim_borders": True,
                },
            )
            assert trimmed["auto_trim_borders"] is True
            assert all(c["width"] == 80 and c["height"] == 80 for c in trimmed["cells"])

            # 3) Solid-color tile MUST NOT collapse under auto_trim_borders=True
            solid_img = Image.new("RGB", (120, 120), (255, 255, 255))
            solid_url, _ = _png_data_url(solid_img)
            solid_res = await media_grid.slice_grid_image(
                _FakeAsyncSession(),
                {
                    "image_url": solid_url,
                    "rows": 2,
                    "cols": 2,
                    "auto_trim_borders": True,
                },
            )
            assert all(c["width"] == 60 and c["height"] == 60 for c in solid_res["cells"])

            # 4) Reject invalid splits and booleans with 400
            for bad in (
                {"image_url": data_url, "rows": 3, "cols": 3, "row_splits": [0.5]},
                {"image_url": data_url, "rows": 3, "cols": 3, "row_splits": [0.6, 0.4]},
                {"image_url": data_url, "rows": 3, "cols": 3, "row_splits": [0.0, 0.5]},
                {"image_url": data_url, "rows": 3, "cols": 3, "col_splits": [0.5, 1.0]},
                {"image_url": data_url, "rows": 2, "cols": 2, "row_splits": [True]},
                {"image_url": data_url, "rows": 2, "cols": 2, "row_splits": [float("nan")]},
                {"image_url": data_url, "rows": 2, "cols": 2, "col_splits": [float("inf")]},
                {"image_url": data_url, "rows": 2, "cols": 2, "auto_trim_borders": "yes"},
            ):
                with pytest.raises(WorkbenchError) as exc:
                    await media_grid.slice_grid_image(_FakeAsyncSession(), bad)
                assert exc.value.status == 400
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_direct_polish_all_operations_security_and_cloud_fallback(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        media_dir = tmp_path / "media"
        media_dir.mkdir()
        outside_file = tmp_path / "secret.png"
        outside_file.write_bytes(_png_data_url(_make_product_on_studio_bg())[1])
        os.symlink(outside_file, media_dir / "escape.png")

        monkeypatch.setattr(media_storage, "MEDIA_ROOT", media_dir)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", media_dir)

        async def _fake_store(
            filename: str, content: bytes, _content_type: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        monkeypatch.setattr(polish, "store_bytes", _fake_store)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            src_url, src_bytes = _png_data_url(_make_product_on_studio_bg((120, 120)))
            src_sha = hashlib.sha256(src_bytes).hexdigest()

            # 1) remove_bg -> genuine RGBA alpha + changed==True + SKU/Task attachment
            sku = _make_sku()
            task = _make_task()
            session = _FakeAsyncSession([[sku], [task]])
            res_bg = await polish.direct_polish_image(
                session,
                {
                    "operation": "remove_bg",
                    "image_url": src_url,
                    "sku_id": sku.id,
                    "task_id": task.id,
                },
            )
            assert res_bg["operation"] == "remove_bg"
            assert res_bg["engine_used"] == "pillow_local"
            assert res_bg["source_sha256"] == src_sha
            assert res_bg["sha256"] != src_sha
            assert res_bg["changed"] is True
            assert res_bg["has_alpha"] is True
            assert res_bg["artifact_id"] and res_bg["artifact_id"].startswith("art_")
            saved_bg = media_dir / res_bg["url"].removeprefix("/media/")
            with Image.open(saved_bg) as im:
                assert im.mode == "RGBA"
                assert im.getpixel((0, 0))[3] == 0
                assert im.getpixel((60, 60))[3] > 200
            assert session.committed is True
            assert any(isinstance(x, SkuArtifact) and x.artifact_type == "polish_remove_bg" for x in session.added)
            assert any(isinstance(x, Asset) for x in session.added)
            assert task.prompt_payload["last_direct_polish"]["sha256"] == res_bg["sha256"]

            # 2) clean_texture on degenerate flat single-color PNG still enforces changed == True!
            flat_url, flat_bytes = _png_data_url(Image.new("RGB", (64, 64), (128, 128, 128)))
            flat_sha = hashlib.sha256(flat_bytes).hexdigest()
            res_clean = await polish.direct_polish_image(
                _FakeAsyncSession(),
                {"operation": "clean_texture", "image_url": flat_url},
            )
            assert res_clean["changed"] is True
            assert res_clean["source_sha256"] == flat_sha
            assert res_clean["sha256"] != flat_sha

            # 3) upscale_4k doubles dimensions up to 3840 cap
            res_up = await polish.direct_polish_image(
                _FakeAsyncSession(),
                {"operation": "upscale_4k", "image_url": src_url},
            )
            assert res_up["width"] == 240
            assert res_up["height"] == 240
            assert res_up["changed"] is True
            assert res_up["sha256"] != src_sha

            # 4) Cloud path (mocked cloud_media_executor.run_nano_banana_image_edit) + graceful fallback
            fake_cloud_mod = types.ModuleType("app.services.cloud_media_executor")
            edited_img = Image.new("RGB", (120, 120), (80, 140, 220))
            _, edited_bytes = _png_data_url(edited_img)

            async def _ok_cloud(*_args, **_kwargs):
                return edited_bytes, "gemini-nano-banana-3"

            fake_cloud_mod.run_nano_banana_image_edit = _ok_cloud  # type: ignore[attr-defined]
            monkeypatch.setitem(sys.modules, "app.services.cloud_media_executor", fake_cloud_mod)
            monkeypatch.setattr(
                polish,
                "get_settings",
                lambda: types.SimpleNamespace(
                    comfyui_mode="nano_banana",
                    gemini_api_key="real_test_key_123456",
                    nano_banana_model="gemini-nano-banana-3",
                ),
            )
            res_cloud = await polish.direct_polish_image(
                _FakeAsyncSession(),
                {"operation": "clean_texture", "image_url": src_url, "prefer_cloud": True},
            )
            assert res_cloud["engine_used"] == "nano_banana"
            assert res_cloud["changed"] is True

            async def _fail_cloud(*_args, **_kwargs):
                raise RuntimeError("cloud unreachable")

            fake_cloud_mod.run_nano_banana_image_edit = _fail_cloud  # type: ignore[attr-defined]
            res_fallback = await polish.direct_polish_image(
                _FakeAsyncSession(),
                {"operation": "clean_texture", "image_url": src_url, "prefer_cloud": True},
            )
            assert res_fallback["engine_used"] == "pillow_local"
            assert res_fallback["changed"] is True

            # 5) Path traversal, symlink escape, localhost proxy bypass, cross-workspace, and invalid operation guards
            for bad_url in (
                "/media/../../etc/passwd",
                "/media/%252e%252e/secret.png",
                "/media/escape.png",
                "file:///etc/passwd",
                "http://127.0.0.1:8080/secret",
                "http://127.0.0.1:8000/api/media/raw/../../etc/passwd",
                "http://localhost:8000/api/media/raw/%2e%2e/%2e%2e/etc/passwd",
                "http://127.0.0.1:8000/api/media/raw/%252e%252e/secret.png",
                "http://127.0.0.1:8000/api/media/raw/",
                "/api/media/raw/%252e%252e/secret.png",
            ):
                with pytest.raises(WorkbenchError) as exc:
                    await polish.direct_polish_image(
                        _FakeAsyncSession(),
                        {"operation": "remove_bg", "image_url": bad_url},
                    )
                assert exc.value.status == 400, f"Expected 400 for {bad_url}, got {exc.value.status}"
                with pytest.raises(WorkbenchError) as grid_exc:
                    await media_grid.slice_grid_image(
                        _FakeAsyncSession(),
                        {"image_url": bad_url, "rows": 2, "cols": 2},
                    )
                assert grid_exc.value.status == 400, f"Expected 400 in slice_grid for {bad_url}"

            for cross_ws_url in (
                "/media/workspaces/other_ws/a.png",
                "/api/media/raw/workspaces/other_ws/secret.png",
                "http://127.0.0.1:8000/api/media/raw/workspaces/other_ws/secret.png",
                "http://localhost:8000/api/media/raw/workspaces/other_ws/secret.png",
            ):
                with pytest.raises(WorkbenchError) as ws_exc:
                    await polish.direct_polish_image(
                        _FakeAsyncSession(),
                        {"operation": "remove_bg", "image_url": cross_ws_url},
                    )
                assert ws_exc.value.status == 404, f"Expected 404 for {cross_ws_url}, got {ws_exc.value.status}"
                with pytest.raises(WorkbenchError) as ws_grid_exc:
                    await media_grid.slice_grid_image(
                        _FakeAsyncSession(),
                        {"image_url": cross_ws_url, "rows": 2, "cols": 2},
                    )
                assert ws_grid_exc.value.status == 404, f"Expected 404 in slice_grid for {cross_ws_url}"

            with pytest.raises(WorkbenchError) as op_exc:
                await polish.direct_polish_image(
                    _FakeAsyncSession(),
                    {"operation": "magic_wand", "image_url": src_url},
                )
            assert op_exc.value.status == 400
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_continuity_ledger_and_ripple_impact_alerts(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        saves = 0

        def _save(_updated: dict) -> None:
            nonlocal saves
            saves += 1

        monkeypatch.setattr("app.workbench.continuity.load", lambda: doc)
        monkeypatch.setattr("app.workbench.continuity.save", _save)

        sku = _make_sku()
        brand = _make_brand()
        task = _make_task()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) GET before save returns grounded default with persisted=False
            initial = await continuity.get_continuity_ledger(
                _FakeAsyncSession([[sku], [brand]]), sku.id
            )
            assert initial["sku_id"] == sku.id
            assert initial["persisted"] is False
            assert initial["ledger"]["product_lock"]["primary_ref_token"] == "@Image1"
            assert initial["ledger"]["product_lock"]["anti_text_leak_enforced"] is True

            # 2) POST saves sanitized ledger (kelvin clamped, max 12 items) & exposed via sku_to_studio
            saved = await continuity.save_continuity_ledger(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "ledger": {
                        "characters": [
                            {
                                "id": f"char_{i}",
                                "name": f"手模 #{i}",
                                "role": "presenter",
                                "three_view_urls": ["/media/char_front.png"],
                                "micro_features": ["自然哑光甲面"],
                                "wardrobe_lock": "极简灰针织",
                                "voice_id": "voice_warm_01",
                                "voice_tone": "克制专业",
                            }
                            for i in range(15)
                        ],
                        "scene_twins": [
                            {
                                "id": "scene_1",
                                "name": "胡桃木桌面",
                                "view1_url": "/media/s1.png",
                                "view2_url": "/media/s2.png",
                                "empty_plate_locked": True,
                                "lighting_notes": "5200K 北窗柔光",
                            }
                        ],
                        "product_lock": {
                            "primary_ref_token": "@Image1",
                            "source_url": "/media/demo_source.png",
                            "geometry_notes": "锁定金属旋钮与机身比例",
                            "anti_text_leak_enforced": False,
                        },
                        "look_dev": {
                            "lighting": "5200K 北窗柔光",
                            "lens": "Cooke S4 50mm",
                            "palette": ["#16181D", "#C88318"],
                            "texture": "阳极氧化拉丝",
                            "kelvin": 12000,  # should clamp to 8500 -> then test with 5200
                        },
                    }
                },
            )
            assert saved["persisted"] is True
            assert len(saved["ledger"]["characters"]) == 12
            assert saved["ledger"]["look_dev"]["kelvin"] == 8500
            assert saves == 1

            # Update kelvin back to 5200 for ripple test while keeping anti_text_leak_enforced=False
            saved["ledger"]["look_dev"]["kelvin"] = 5200
            doc["sku_meta"][sku.id]["continuity_ledger"] = saved["ledger"]

            # Expose in sku_to_studio
            studio_obj = sku_to_studio(sku, doc["sku_meta"][sku.id])
            assert studio_obj["continuity_ledger"]["product_lock"]["primary_ref_token"] == "@Image1"

            # Attach storyboard with optics drift + reshot shot + blocked claim reference
            doc["sku_meta"][sku.id]["video_storyboard"] = {
                "id": "sb_ripple",
                "platform": "tiktok",
                "aspect_ratio": "9:16",
                "duration_sec": 15,
                "camera_body": "Arricam LT",
                "lens": "Cooke S4 50mm",
                "lighting_kelvin": 5200,
                "hooks_ab": [
                    {"id": "hook_a", "voiceover": "支持防水 IPX7 实测", "opening_visual": "", "on_screen_text": ""}
                ],
                "shots": [
                    {
                        "id": "shot_1",
                        "shot_no": 1,
                        "phase": "hook",
                        "camera_body": "Arricam LT",
                        "lighting_kelvin": 5200,
                        "visual_prompt": "Commercial product shot of grinder",
                        "voiceover": "开场展示防水 IPX7",
                        "reshoot_count": 0,
                    },
                    {
                        "id": "shot_2",
                        "shot_no": 2,
                        "phase": "proof",
                        "camera_body": "Sony Venice 2",
                        "lighting_kelvin": 3200,
                        "visual_prompt": "Close up with street sign logo in background",
                        "voiceover": "防水 IPX7 机身可直接冲洗",
                        "reshoot_count": 1,
                    },
                    {
                        "id": "shot_3",
                        "shot_no": 3,
                        "phase": "demo",
                        "camera_body": "Arricam LT",
                        "lighting_kelvin": 5200,
                        "visual_prompt": "Clean usage demo, product geometry lock",
                        "voiceover": "日常手冲轻松出粉",
                        "reshoot_count": 0,
                    },
                ],
            }

            ripple = await continuity.run_ripple_check(
                _FakeAsyncSession([[sku], [task]]),
                sku.id,
                {
                    "selling_points": ["36档精密不锈钢磨芯", "航空铝机身轻至350g"],
                    "modified_shot_ids": ["shot_2"],
                    "changed_claims": [{"claim": "防水 IPX7", "status": "blocked"}],
                },
            )
            assert ripple["sku_id"] == sku.id
            assert ripple["total_alerts"] >= 4
            assert ripple["high_count"] >= 2
            categories = {a["category"] for a in ripple["alerts"]}
            assert {"claim_drift", "optics_drift", "product_lock", "bridge_continuity"} <= categories

            claim_alert = next(a for a in ripple["alerts"] if a["category"] == "claim_drift")
            assert claim_alert["severity"] == "high"
            assert "shot_2" in claim_alert["impacted_shot_ids"]
            assert task.id in claim_alert["impacted_task_ids"]
            assert claim_alert["suggested_fix"]["action_kind"] == "reshoot_shot"
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_storyboard_four_axis_breakdown_and_minus_60db_timeline_enforcement(
    monkeypatch,
) -> None:
    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.storyboard.load", lambda: doc)
        monkeypatch.setattr("app.workbench.storyboard.save", lambda _d: None)

        sku = _make_sku()
        brand = _make_brand()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) Generate initial storyboard to verify hooks_ab and asset_locks survive breakdown merge
            created = await generate_or_save_storyboard(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {"platform": "tiktok", "duration_sec": 15},
            )
            orig_hooks = created["storyboard"]["hooks_ab"]
            orig_locks = created["storyboard"]["asset_locks"]

            # 2) Empty breakdown input -> 400
            with pytest.raises(WorkbenchError) as bad_bd:
                await breakdown_competitor_video(
                    _FakeAsyncSession([[sku], [brand]]),
                    sku.id,
                    {"source_ref": "   ", "notes": ""},
                )
            assert bad_bd.value.status == 400

            # 3) 4-Axis breakdown merged into storyboard
            bd_res = await breakdown_competitor_video(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "source_ref": "https://cdn.example/viral-grinder.mp4",
                    "notes": "前3秒痛点对比，中段微距磨芯特写，尾帧英雄定格",
                    "duration_sec": 15,
                    "merge_into_storyboard": True,
                },
            )
            assert bd_res["merged"] is True
            bd = bd_res["breakdown"]
            assert len(bd["narrative_beats"]) == 4
            assert len(bd["camera_choreography"]) == 4
            assert len(bd["action_segments"]) == 4
            assert len(bd["audio_cues"]) == 4
            assert all(c["original_audio_decibel"] <= -60 for c in bd["audio_cues"])
            assert bd_res["storyboard"]["hooks_ab"] == orig_hooks
            assert bd_res["storyboard"]["asset_locks"] == orig_locks
            assert len(bd_res["storyboard"]["shots"]) == 4

            # 4) 4-Track Timeline strictly enforces original_audio_decibel <= -60 even if caller sends 0dB!
            tl_res = await save_storyboard_timeline(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {
                    "original_audio_decibel": 0,
                    "mute_enforced": True,
                    "subtitle_safe_zone": "bottom_20pct_right_15pct_clear",
                    "video_track": [
                        {
                            "id": "v1",
                            "shot_id": "shot_1",
                            "label": "镜 #1 钩子",
                            "start_sec": 0,
                            "duration_sec": 3,
                            "original_audio_decibel": -6,
                        }
                    ],
                },
            )
            tl = tl_res["timeline"]
            assert tl["mute_enforced"] is True
            assert tl["original_audio_decibel"] <= -60
            assert tl["video_track"][0]["original_audio_decibel"] <= -60
            assert len(tl["voiceover_track"]) == 4
            assert len(tl["music_track"]) == 1
            assert len(tl["subtitle_track"]) == 4

            # 5) Subsequent storyboard save preserves BOTH breakdown & timeline AND re-enforces -60dB!
            sb_copy = dict(tl_res["storyboard"])
            sb_copy["timeline"] = {**tl, "original_audio_decibel": 0, "mute_enforced": True}
            resaved = await generate_or_save_storyboard(
                _FakeAsyncSession([[sku], [brand]]),
                sku.id,
                {"storyboard": sb_copy},
            )
            assert resaved["storyboard"]["breakdown"]["source_ref"] == "https://cdn.example/viral-grinder.mp4"
            assert resaved["storyboard"]["timeline"]["original_audio_decibel"] <= -60
            assert resaved["storyboard"]["timeline"]["mute_enforced"] is True
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_compliance_audit_de_overflow_prohibited_claims_and_pass_case(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.continuity.load", lambda: doc)
        monkeypatch.setattr("app.workbench.continuity.save", lambda _d: None)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) DE overflow + prohibited claims + Amazon main promo badge -> BLOCKED
            risky_sku = _make_sku(
                sku_id="sku-de-bad",
                code="DE-RISK-01",
                name="Pro Grinder #1 Best Seller",
                selling_points=[
                    "100% cure für Müdigkeit und Heilung",
                    "Edelstahlkaffeemühlenpräzisionsmahlwerk mit 36 Stufen",
                    "航空铝材轻量便携机身",
                ],
            )
            doc["sku_meta"][risky_sku.id] = {
                "target_lang": "de",
                "marketplace_profile": "amazon",
                "claim_evidence": [
                    {
                        "claim": "航空铝材轻量便携机身",
                        "evidence": "出厂称重实测 350g 报告",
                        "status": "model_checked",
                    }
                ],
            }
            risky_task = _make_task(
                sku_id=risky_sku.id,
                task_id="task-de-1",
                task_type="main",
                payload={
                    "title": "Amazon 主图",
                    "aspect_ratio": "1:1",
                    "positive_prompt": "Studio white background product photo with watermark",
                    "overlay_copy_title": "50% OFF SALE Edelstahlkaffeemühlenpräzisionsmahlwerk",
                    "overlay_copy_sub": "FDA approved",
                    "design_elements": [{"kind": "price_tag", "text": "$19.99"}],
                },
            )
            audit_bad = await continuity.run_compliance_audit(
                _FakeAsyncSession([[risky_sku], [risky_task]]),
                risky_sku.id,
                {"marketplace": "amazon", "target_lang": "de"},
            )
            assert audit_bad["verdict"] == "BLOCKED"
            assert audit_bad["claim_counts"]["verified"] == 1
            assert audit_bad["claim_counts"]["blocked"] >= 2
            checks_by_id = {c["id"]: c for c in audit_bad["checks"]}
            assert checks_by_id["claim_redlines"]["severity"] == "blocked"
            assert checks_by_id["amazon_no_main_promo"]["severity"] == "blocked"
            assert checks_by_id["locale_de_overflow"]["severity"] == "warn"
            assert checks_by_id["locale_de_overflow"]["expansion_factor"] == 1.25
            assert len(checks_by_id["locale_de_overflow"]["overflow_items"]) >= 1
            assert checks_by_id["anti_text_leak"]["severity"] == "blocked"

            # Exposed via sku_to_studio
            assert sku_to_studio(risky_sku, doc["sku_meta"][risky_sku.id])["compliance_audit"]["verdict"] == "BLOCKED"

            # 2) Clean verified Ozon SKU -> PASS
            clean_sku = _make_sku(
                sku_id="sku-ozon-ok",
                code="OZON-OK-01",
                name="便携咖啡磨豆机",
                selling_points=["36档不锈钢磨芯", "轻至350g航空铝"],
            )
            doc["sku_meta"][clean_sku.id] = {
                "target_lang": "ru",
                "marketplace_profile": "ozon_product_image",
                "claim_evidence": [
                    {"claim": "36档不锈钢磨芯", "evidence": "质检报告 #A1", "status": "model_checked"},
                    {"claim": "轻至350g航空铝", "evidence": "实拍称重图 #2", "status": "verified"},
                ],
                "continuity_ledger": {
                    "product_lock": {"anti_text_leak_enforced": True},
                    "look_dev": {"kelvin": 5200},
                },
            }
            clean_task = _make_task(
                sku_id=clean_sku.id,
                task_id="task-ozon-1",
                task_type="main",
                payload={
                    "title": "Ozon 主图",
                    "aspect_ratio": "3:4",
                    "positive_prompt": "Clean studio product shot, no watermark, no burned-in text",
                    "overlay_copy_title": "Точный помол",
                    "overlay_copy_sub": "36 ступеней",
                },
            )
            audit_ok = await continuity.run_compliance_audit(
                _FakeAsyncSession([[clean_sku], [clean_task]]),
                clean_sku.id,
                {"marketplace": "ozon", "target_lang": "ru"},
            )
            assert audit_ok["verdict"] == "PASS"
            assert audit_ok["claim_counts"] == {"verified": 2, "pending": 0, "blocked": 0}
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_proposal_html_is_16_9_and_xss_escaped(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        xss_script = '<script>alert("xss")</script>'
        xss_img = '<img src=x onerror=alert(1)>'

        sku = _make_sku(
            sku_id="sku-xss-1",
            code='SKU"><script>evil()</script>',
            name=f"咖啡机 {xss_script}",
            selling_points=[f"卖点 {xss_img}"],
            cost_profile=None,
        )
        brand = _make_brand()
        task = _make_task(
            sku_id=sku.id,
            payload={
                "title": f"主图 {xss_script}",
                "safe_area": "left",
                "overlay_copy_title": xss_img,
            },
        )
        doc["sku_meta"][sku.id] = {
            "target_lang": "de",
            "notes": f"备注 {xss_script}",
            "continuity_ledger": {
                "characters": [{"id": "c1", "name": f"角色 {xss_script}", "role": "host"}],
                "scene_twins": [{"id": "s1", "name": f"场景 {xss_img}", "empty_plate_locked": True}],
                "product_lock": {
                    "primary_ref_token": "@Image1",
                    "geometry_notes": xss_script,
                    "anti_text_leak_clause": "Strict lock",
                    "anti_text_leak_enforced": True,
                },
                "look_dev": {"lighting": "5200K", "lens": "50mm", "kelvin": 5200},
            },
            "video_storyboard": {
                "platform": "tiktok",
                "hooks_ab": [{"label": f"Hook {xss_script}", "opening_visual": xss_img, "voiceover": xss_script}],
                "shots": [{"shot_no": 1, "phase": "hook", "duration_sec": 3, "shot_size": "CU", "camera_movement": "push", "lighting_kelvin": 5200, "voiceover": xss_script}],
                "timeline": {"mute_enforced": True, "original_audio_decibel": -60},
            },
        }
        monkeypatch.setattr("app.workbench.continuity.load", lambda: doc)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "viewer")
        try:
            html_doc = await continuity.render_proposal_html(
                _FakeAsyncSession([[sku], [brand], [task]]), sku.id
            )
            assert "@page { size: 16in 9in landscape; margin: 0; }" in html_doc
            assert html_doc.count('<section class="slide">') == 6
            assert "待补充成本档案" in html_doc
            assert "-60" in html_doc
            # Strict XSS verification: ZERO raw script/img tags injected; escaped entities present
            assert "<script>" not in html_doc
            assert "<img src=x" not in html_doc
            assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in html_doc
            assert "&lt;img src=x onerror=alert(1)&gt;" in html_doc
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_keeps_12_skills_and_surfaces_wave2_actions_and_traces(monkeypatch) -> None:
    assert len(LOVART_SKILL_CATALOG) == 12
    assert UNIFIED_SKILL_CATALOG is LOVART_SKILL_CATALOG
    assert {
        "open_continuity_ledger",
        "run_compliance_audit",
        "run_ripple_check",
        "open_proposal_html",
        "export_proposal_html",
        "direct_polish",
    } <= _ALLOWED_ACTION_KINDS

    async def scenario() -> None:
        doc = default_document()
        doc["engineConfig"]["routing_policy"] = "hybrid_draft_local_final_cloud"
        sku = _make_sku()
        brand = _make_brand()
        task = _make_task()
        doc["sku_meta"][sku.id] = {
            "target_lang": "de",
            "marketplace_profile": "amazon",
            "continuity_ledger": {
                "characters": [{"id": "c1", "name": "主理人"}],
                "scene_twins": [{"id": "s1", "name": "桌面"}],
                "product_lock": {"anti_text_leak_enforced": True},
                "look_dev": {"kelvin": 5200},
            },
            "compliance_audit": {
                "verdict": "WARN",
                "score": 84,
                "marketplace": "amazon",
                "target_lang": "de",
                "claim_counts": {"verified": 2, "pending": 1, "blocked": 0},
            },
            "video_storyboard": {
                "id": "sb_1",
                "platform": "tiktok",
                "aspect_ratio": "9:16",
                "duration_sec": 15,
                "hooks_ab": [{"id": "hook_a"}],
                "shots": [{"id": "shot_1", "status": "ready", "reshoot_count": 0}],
                "timeline": {"mute_enforced": True, "original_audio_decibel": -60},
            },
        }
        monkeypatch.setattr("app.workbench.copilot.load", lambda: doc)
        monkeypatch.setattr("app.workbench.copilot.provider_ready", lambda: False)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "viewer")
        try:
            checks = [
                ("visual-polish", "direct_polish"),
                ("ecommerce-strategy", "run_compliance_audit"),
                ("script-to-shot", "open_continuity_ledger"),
                ("script-to-shot", "open_proposal_html"),
                ("plot-deduction", "run_ripple_check"),
                ("video-commercial", "open_proposal_html"),
            ]
            for skill_id, expected_kind in checks:
                res = await run_copilot_chat(
                    _FakeAsyncSession([[sku], [task], [brand]]),
                    {
                        "message": f"/{skill_id} 请检查当前批次",
                        "history": [],
                        "context": {"active_view": "studio", "sku_id": sku.id, "task_id": task.id},
                    },
                )
                assert any(a["kind"] == expected_kind for a in res["actions"]), (
                    f"Skill {skill_id} missing action {expected_kind}"
                )
                trace_labels = " ".join(s["label"] for s in res["trace_steps"])
                assert "Continuity Ledger" in trace_labels
                assert "合规红线审计" in trace_labels
                assert "hybrid_draft_local_final_cloud" in trace_labels
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_wave2_main_route_handlers_end_to_end(monkeypatch, tmp_path: Path) -> None:
    from app import main as app_main

    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr("app.workbench.continuity.load", lambda: doc)
        monkeypatch.setattr("app.workbench.continuity.save", lambda _d: None)
        monkeypatch.setattr("app.workbench.storyboard.load", lambda: doc)
        monkeypatch.setattr("app.workbench.storyboard.save", lambda _d: None)
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)

        async def _fake_store(
            filename: str, content: bytes, _content_type: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        reasons: list[str] = []

        async def _fake_invalidate(_ws: str, *, reason: str = "", sku_ids: set[str] | None = None) -> None:
            reasons.append(reason)

        monkeypatch.setattr(polish, "store_bytes", _fake_store)
        monkeypatch.setattr(app_main.workbench_sse_hub, "publish_invalidate", _fake_invalidate)

        sku = _make_sku(sku_id="sku-route-v2", code="RT-V2")
        brand = _make_brand()
        task = _make_task(sku_id=sku.id)
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) POST /api/media/direct-polish
            img_url, _ = _png_data_url(_make_product_on_studio_bg((80, 80)))
            r_pol = await app_main.post_media_direct_polish(
                {"operation": "remove_bg", "image_url": img_url, "sku_id": sku.id},
                db=_FakeAsyncSession([[sku]]),
            )
            assert r_pol.status_code == 200
            pol_body = json.loads(r_pol.body)
            assert pol_body["changed"] is True
            assert pol_body["has_alpha"] is True

            # 2) GET + POST /api/skus/{sku_id}/continuity-ledger
            r_get_led = await app_main.get_sku_continuity_ledger(
                sku.id, db=_FakeAsyncSession([[sku], [brand]])
            )
            assert r_get_led.status_code == 200
            assert json.loads(r_get_led.body)["persisted"] is False

            r_post_led = await app_main.post_sku_continuity_ledger(
                sku.id,
                {"look_dev": {"kelvin": 5000}},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert r_post_led.status_code == 200
            assert json.loads(r_post_led.body)["persisted"] is True

            # 3) POST /api/skus/{sku_id}/video-storyboard/breakdown
            r_bd = await app_main.post_video_storyboard_breakdown(
                sku.id,
                {"source_ref": "comp.mp4", "merge_into_storyboard": True},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert r_bd.status_code == 200
            assert len(json.loads(r_bd.body)["breakdown"]["narrative_beats"]) == 4

            # 4) POST /api/skus/{sku_id}/video-storyboard/timeline
            r_tl = await app_main.post_video_storyboard_timeline(
                sku.id,
                {"original_audio_decibel": 0, "mute_enforced": True},
                db=_FakeAsyncSession([[sku], [brand]]),
            )
            assert r_tl.status_code == 200
            assert json.loads(r_tl.body)["timeline"]["original_audio_decibel"] <= -60

            # 5) POST /api/skus/{sku_id}/ripple-check
            r_rip = await app_main.post_sku_ripple_check(
                sku.id,
                {"changed_claims": [{"claim": "防水 IPX7", "status": "blocked"}]},
                db=_FakeAsyncSession([[sku], [task]]),
            )
            assert r_rip.status_code == 200
            assert json.loads(r_rip.body)["total_alerts"] >= 1

            # 6) POST /api/skus/{sku_id}/compliance-audit
            r_aud = await app_main.post_sku_compliance_audit(
                sku.id,
                {"marketplace": "ozon", "target_lang": "ru"},
                db=_FakeAsyncSession([[sku], [task]]),
            )
            assert r_aud.status_code == 200
            assert json.loads(r_aud.body)["verdict"] in {"PASS", "WARN", "BLOCKED"}

            # 7) GET /api/skus/{sku_id}/proposal-html
            r_html = await app_main.get_sku_proposal_html(
                sku.id, db=_FakeAsyncSession([[sku], [brand], [task]])
            )
            assert r_html.status_code == 200
            assert "text/html" in r_html.headers.get("content-type", "")
            assert r_html.headers.get("cache-control") == "no-store"
            html_body = r_html.body.decode("utf-8")
            style_block = html_body.split("<style>", 1)[1].split("</style>", 1)[0]
            assert "EcomFlow Studio" in html_body
            assert "EcomFlow Studio 2.0" not in html_body
            assert "#C88318" not in style_block
            assert "background: #111315;" in style_block

            assert {
                "media_direct_polish",
                "continuity_ledger_updated",
                "video_storyboard_breakdown",
                "video_storyboard_timeline",
                "compliance_audit_updated",
            } <= set(reasons)
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_studio_canvas_render_nodes_do_not_overlap_vertically():
    from app.workbench.shape import studio_canvas

    tasks = [
        {"id": f"task-{idx}", "node_id": f"node-{idx}", "title": f"镜 {idx}", "status": "COMPLETED"}
        for idx in range(8)
    ]
    canvas = studio_canvas("sku-layout-check", tasks)
    render_nodes = [n for n in canvas["nodes"] if n["type"] == "renderNode"]
    assert len(render_nodes) == 8

    # Group by column x and assert every adjacent row has >= 260px vertical clearance
    by_col: dict[int, list[int]] = {}
    for node in render_nodes:
        by_col.setdefault(int(node["position"]["x"]), []).append(int(node["position"]["y"]))

    assert len(by_col) == 2
    for ys in by_col.values():
        ys_sorted = sorted(ys)
        for prev_y, next_y in zip(ys_sorted, ys_sorted[1:]):
            assert next_y - prev_y >= 260

