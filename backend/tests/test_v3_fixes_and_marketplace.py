"""EcomFlow Studio 3.0 Wave 2A Backend Verification Suite:
1. BUG #1: Gradient/scrim-aware remove_bg (>60% clean transparency, product preserved),
   original_output_url preservation on replace_task_output=True, and safe /studio-assets/* read + traversal rejection.
2. BUG #2: Per-call settings & explicit offline branch in translator.py, 7-locale cross-border lexicon/segmenter
   for 示例磨豆机 / 航空铝机身 · 36档精调 / 双击画布文字直接修改卖点, multi-layer POST /api/translate,
   localize_sku text_layers & product_name, and translateNode integration.
3. Audit #6: Native macOS Apple Vision OCR + non-501 graceful fallback on Linux/unavailable engine.
4. Audit #7 & #8: Real offline Pillow masked Inpaint (unmasked pixels byte-identical, no mask clobber)
   and border-bleed Outpaint (exact target canvas expansion & centered subject).
5. Minor Cleanup: suggest_brand palette uses #2563EB / #525866 (zero legacy amber #E5A93C / #C2884D).
6. Marketplace API: 24 real items (Lovart 7 + TapNow 5 + LibTV 6 + E-Commerce 6), filtering,
   workspace-persisted enable/disable toggle + AiSkill sync, launch usage tracking, and Copilot v3 catalog/views.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
import types
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.models import AiSkill, BrandPreset, RenderTask, SkuProject
from app.services import ocr_service, preview, storage as media_storage, translator
from app.services.comfy_client import build_parameterized_workflow
from app.services.image_geometry import outpaint_plan
from app.workbench import copilot, marketplace, media_grid, node_exec, polish, routes, service
from app.workbench.extras import default_document
from app.workbench.service import WorkbenchError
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

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.committed = True


def _png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _png_data_url(img: Image.Image) -> str:
    return "data:image/png;base64," + base64.b64encode(_png_bytes(img)).decode("ascii")


def _make_gradient_scrim_product_image(w: int = 384, h: int = 512) -> Image.Image:
    """Synthetic 3:4 studio preview with vertical gradient + left dark scrim + right-third dark product."""
    bg = Image.new("RGBA", (w, h), (198, 202, 201, 255))
    draw = ImageDraw.Draw(bg, "RGBA")
    for y in range(h):
        t = y / max(1, h - 1)
        r = int(198 + (170 - 198) * t)
        g = int(202 + (176 - 202) * t)
        b = int(201 + (179 - 201) * t)
        draw.line([(0, y), (w - 1, y)], fill=(r, g, b, 255))

    scrim = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(scrim, "RGBA")
    scrim_w = int(w * 0.48)
    for x in range(0, scrim_w, 2):
        alpha = int(125 * (1.0 - x / max(1, scrim_w)) ** 1.4)
        sdraw.rectangle([x, 0, x + 2, h], fill=(15, 23, 42, alpha))
    bg = Image.alpha_composite(bg, scrim).convert("RGB")

    # Dark metallic coffee grinder silhouette in right third
    pdraw = ImageDraw.Draw(bg)
    pdraw.rounded_rectangle(
        [int(w * 0.58), int(h * 0.32), int(w * 0.78), int(h * 0.72)],
        radius=14,
        fill=(24, 26, 30),
    )
    pdraw.rectangle(
        [int(w * 0.65), int(h * 0.25), int(w * 0.86), int(h * 0.29)],
        fill=(48, 50, 56),
    )
    return bg


def _make_sku(sku_id: str = "sku-v3-1") -> SkuProject:
    now = datetime.now(timezone.utc)
    return SkuProject(
        id=sku_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code="KJF-V3-01",
        brand_id=None,
        product_name="示例磨豆机",
        selling_points=["航空铝机身 · 36档精调", "爆款旗舰新品"],
        source_images=["/media/demo_source.png"],
        competitor_images=[],
        cutout_image_url="/media/demo_source.png",
        canvas_json={"nodes": [], "edges": []},
        canvas_revision=1,
        status="COMPLETED",
        created_at=now,
    )


def _make_task(
    sku_id: str = "sku-v3-1",
    task_id: str = "task-v3-1",
    output_url: str = "/media/orig_hero.png",
    payload: dict[str, Any] | None = None,
) -> RenderTask:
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
        output_url=output_url,
        prompt_payload=payload
        or {
            "title": "主图",
            "safe_area": "left",
            "aspect_ratio": "3:4",
            "overlay_copy_title": "示例磨豆机",
            "overlay_copy_sub": "航空铝机身 · 36档精调",
            "text_layers": [
                {"id": "t1", "role": "title", "text": "示例磨豆机", "align": "left"},
                {"id": "t2", "role": "subtitle", "text": "航空铝机身 · 36档精调", "align": "left"},
                {"id": "t3", "role": "callout", "text": "双击画布文字直接修改卖点", "align": "left"},
                {"id": "t4", "role": "custom", "text": "限时直降 · 跨境爆款", "align": "left"},
            ],
        },
        updated_at=now,
    )


# ==================== 1. BUG #1: Gradient-Aware Background Removal & Studio Assets ====================


def test_remove_bg_gradient_and_scrim_backdrop_preserves_product() -> None:
    img = _make_gradient_scrim_product_image(384, 512)
    out, has_alpha = polish._pillow_remove_bg(img, False)
    assert has_alpha is True
    assert out.mode == "RGBA"

    w, h = out.size
    alpha_bytes = out.getchannel("A").tobytes()
    transparent_ratio = sum(1 for a in alpha_bytes if a < 30) / len(alpha_bytes)
    assert transparent_ratio > 0.70, f"Expected >70% transparent on gradient backdrop, got {transparent_ratio:.2%}"

    # All 4 corners must be cleanly transparent (left dark scrim + right bright backdrop)
    for pt in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        assert out.getpixel(pt)[3] == 0, f"Corner {pt} was not removed"

    # Dark product body center must remain solid
    center_alpha = out.getpixel((int(w * 0.68), int(h * 0.52)))[3]
    assert center_alpha > 220, f"Product center eroded: alpha={center_alpha}"


def test_remove_bg_on_real_layout_preview_fixture() -> None:
    fixture = Path(__file__).resolve().parents[1] / "data" / "uploads" / "8cdd17fa80_layout-preview.png"
    if not fixture.is_file():
        pytest.skip("Real layout preview fixture not present in workspace")

    with Image.open(fixture) as raw:
        out, has_alpha = polish._pillow_remove_bg(raw.convert("RGB"), False)

    assert has_alpha is True
    assert out.mode == "RGBA"
    w, h = out.size
    alpha_bytes = out.getchannel("A").tobytes()
    transparent_ratio = sum(1 for a in alpha_bytes if a < 30) / len(alpha_bytes)
    assert transparent_ratio > 0.65, f"Expected >65% transparent on real fixture, got {transparent_ratio:.2%}"
    for pt in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        assert out.getpixel(pt)[3] == 0

    # Grinder body sits around x=66%, y=50%
    grinder_alpha = out.getpixel((int(w * 0.66), int(h * 0.50)))[3]
    assert grinder_alpha > 200, f"Real grinder silhouette eroded: alpha={grinder_alpha}"


def test_direct_polish_replace_task_output_preserves_original_output_url(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        media_dir = tmp_path / "media"
        media_dir.mkdir()
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", media_dir)
        monkeypatch.setattr(media_grid, "MEDIA_ROOT", media_dir)

        async def _fake_store(
            filename: str, content: bytes, _mime: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        monkeypatch.setattr(polish, "store_bytes", _fake_store)

        src_url = _png_data_url(_make_gradient_scrim_product_image(180, 240))
        sku = _make_sku()
        task = _make_task(output_url="/media/orig_hero.png")

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # First direct polish with replace_task_output=True
            res1 = await polish.direct_polish_image(
                _FakeAsyncSession([[sku], [task]]),
                {
                    "operation": "remove_bg",
                    "image_url": src_url,
                    "sku_id": sku.id,
                    "task_id": task.id,
                    "replace_task_output": True,
                },
            )
            assert task.output_url == res1["url"]
            assert task.prompt_payload["original_output_url"] == "/media/orig_hero.png"
            assert task.prompt_payload["last_direct_polish"]["url"] == res1["url"]
            assert res1["original_output_url"] == "/media/orig_hero.png"

            # Second direct polish with replace_task_output=True must NOT overwrite original_output_url
            res2 = await polish.direct_polish_image(
                _FakeAsyncSession([[sku], [task]]),
                {
                    "operation": "clean_texture",
                    "image_url": res1["url"],
                    "sku_id": sku.id,
                    "task_id": task.id,
                    "replace_task_output": True,
                },
            )
            assert task.output_url == res2["url"]
            assert task.prompt_payload["original_output_url"] == "/media/orig_hero.png"
            assert task.prompt_payload["last_direct_polish"]["url"] == res2["url"]
            assert task.prompt_payload["last_direct_polish"]["operation"] == "clean_texture"
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_studio_assets_safe_read_and_traversal_rejection(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        assets_dir = tmp_path / "studio-assets"
        assets_dir.mkdir()
        sample_bytes = _png_bytes(_make_gradient_scrim_product_image(96, 128))
        (assets_dir / "demo-hero.png").write_bytes(sample_bytes)

        outside = tmp_path / "secret.png"
        outside.write_bytes(sample_bytes)
        os.symlink(outside, assets_dir / "escape.png")

        monkeypatch.setattr(media_grid, "STUDIO_ASSETS_ROOT", assets_dir)

        # Valid relative and localhost /studio-assets/<filename>
        raw_rel = await media_grid._load_source_image_bytes(
            "/studio-assets/demo-hero.png?v=1", DEFAULT_WORKSPACE_ID
        )
        assert raw_rel == sample_bytes

        raw_local = await media_grid._load_source_image_bytes(
            "http://127.0.0.1:5273/studio-assets/demo-hero.png", DEFAULT_WORKSPACE_ID
        )
        assert raw_local == sample_bytes

        # Traversal, subpath, encoded dots, symlink escape, non-image, arbitrary localhost blocked with 400
        for bad_url in (
            "/studio-assets/../../etc/passwd",
            "/studio-assets/%2e%2e/secret.png",
            "/studio-assets/%252e%252e/secret.png",
            "/studio-assets/sub/demo-hero.png",
            "/studio-assets/escape.png",
            "/studio-assets/readme.txt",
            "http://127.0.0.1:5273/studio-assets/../../etc/passwd",
            "http://localhost:5273/studio-assets/escape.png",
            "http://127.0.0.1:5273/etc/passwd",
            "file:///etc/passwd",
        ):
            with pytest.raises(WorkbenchError) as exc:
                await media_grid._load_source_image_bytes(bad_url, DEFAULT_WORKSPACE_ID)
            assert exc.value.status == 400, f"Expected 400 for {bad_url}, got {exc.value.status}"

        # Valid filename that does not exist returns 404
        with pytest.raises(WorkbenchError) as missing_exc:
            await media_grid._load_source_image_bytes(
                "/studio-assets/missing-asset.png", DEFAULT_WORKSPACE_ID
            )
        assert missing_exc.value.status == 404

    asyncio.run(scenario())


# ==================== 2. BUG #2: Offline & Multi-Layer Translation ====================


def test_offline_translator_demo_phrases_and_units_all_locales(monkeypatch) -> None:
    # Even when a Gemini key exists, explicit VLM_PROVIDER=offline MUST stay offline
    monkeypatch.setattr(translator, "settings", None)
    monkeypatch.setattr(
        translator,
        "get_settings",
        lambda: types.SimpleNamespace(
            vlm_provider="offline",
            gemini_api_key="AIza_fake_but_long_enough_key_123456",
            openai_api_key="",
            deepseek_api_key="",
            local_vlm_base_url="",
            local_vlm_model="",
        ),
    )
    assert translator._provider_ready() is False

    demo_samples = [
        "示例磨豆机",
        "双击画布文字直接修改卖点",
        "航空铝机身 · 36档精调",
        "爆款旗舰新品",
        "限时直降",
        "精工品质",
        "跨境爆款",
        "手摇咖啡磨豆机",
        "高点击主图",
        "一键成图",
    ]
    for lang in ("en", "ru", "ja", "de", "fr", "ar"):
        for phrase in demo_samples:
            out, did = translator.offline_translate_with_meta(phrase, lang)  # type: ignore[arg-type]
            assert did is True, f"{phrase} was not translated for {lang}"
            assert out != phrase, f"{phrase} echoed verbatim for {lang}"

    # Compound e-commerce copy with numbers, units, and specs
    compound = "36档精密不锈钢磨芯 · 防水 IPX7 · 24小时续航 · 8折包邮"
    en_out, en_did = translator.offline_translate_with_meta(compound, "en")
    assert en_did is True
    assert "36" in en_out and "IPX7" in en_out and "24" in en_out and "20% OFF" in en_out
    assert "Stainless Steel" in en_out and "Waterproof" in en_out and "Free Shipping" in en_out

    ru_out, ru_did = translator.offline_translate_with_meta(compound, "ru")
    assert ru_did is True
    assert "36" in ru_out and "IPX7" in ru_out and "Скидка 20%" in ru_out

    # Unknown arbitrary string still preserved cleanly (backward compat)
    unk_out, unk_did = translator.offline_translate_with_meta("未知文案", "en")
    assert unk_out == "未知文案"
    assert unk_did is False


def test_translate_copy_api_multi_layer_and_localize_sku_and_node(monkeypatch) -> None:
    monkeypatch.setattr(translator, "settings", None)
    monkeypatch.setattr(
        translator,
        "get_settings",
        lambda: types.SimpleNamespace(
            vlm_provider="offline",
            gemini_api_key="",
            openai_api_key="",
            deepseek_api_key="",
            local_vlm_base_url="",
            local_vlm_model="",
        ),
    )

    async def scenario() -> None:
        # 1) Legacy single title/sub call remains 100% backward compatible
        legacy = await service.translate_copy(
            {"title": "示例磨豆机", "sub": "航空铝机身 · 36档精调", "targetLang": "en"}
        )
        assert legacy["title"] == "Demo Coffee Grinder"
        assert "36" in legacy["sub"] and "Aluminum" in legacy["sub"]
        assert legacy["translated"] is True
        assert legacy["engine"] == "offline_lexicon"
        assert legacy["layers"] == []

        # 2) Multi-layer call translates every layer including callout/custom + sets RTL for Arabic
        multi = await service.translate_copy(
            {
                "title": "示例磨豆机",
                "sub": "爆款旗舰新品",
                "targetLang": "ar",
                "layers": [
                    {"id": "l1", "text": "示例磨豆机"},
                    {"id": "l2", "text": "双击画布文字直接修改卖点"},
                    {"id": "l3", "text": "航空铝机身 · 36档精调"},
                ],
            }
        )
        assert multi["direction"] == "rtl"
        assert multi["translated"] is True
        assert multi["engine"] == "offline_lexicon"
        assert len(multi["layers"]) == 3
        assert all(item["translated"] is True and item["text"] != item["original"] for item in multi["layers"])

        # 3) localize_sku updates text_layers & localized_copy[lang]["product_name"]
        doc = default_document()
        saved_docs: list[dict[str, Any]] = []
        monkeypatch.setattr(service, "load", lambda: doc)
        monkeypatch.setattr(service, "save", lambda d: saved_docs.append(d))

        sku = _make_sku()
        task = _make_task()
        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            res_loc = await service.localize_sku(
                _FakeAsyncSession([[sku], [task]]),
                sku.id,
                {"target_lang": "ru", "copy_style": "direct_conversion"},
            )
            assert res_loc["ok"] is True
            assert task.prompt_payload["overlay_copy_title"] != "示例磨豆机"
            assert task.prompt_payload["overlay_copy_sub"] != "航空铝机身 · 36档精调"
            assert len(task.prompt_payload["text_layers"]) == 4
            for layer in task.prompt_payload["text_layers"]:
                assert layer["text"] not in {
                    "示例磨豆机",
                    "航空铝机身 · 36档精调",
                    "双击画布文字直接修改卖点",
                    "限时直降 · 跨境爆款",
                }
            loc_entry = doc["sku_meta"][sku.id]["localized_copy"]["ru"]
            assert loc_entry["product_name"] != "示例磨豆机"
            assert loc_entry["selling_points"][0] != "航空铝机身 · 36档精调"
        finally:
            reset_workspace_context(tokens)

        # 4) translateNode in node_exec uses upgraded translator
        node_body = {
            "nodeType": "translateNode",
            "nodeData": {"targetLang": "de", "copyStyle": "tech_precision"},
        }
        node_ctx = {
            "sku": {"id": "sku-1", "product_name": "示例磨豆机", "selling_points": ["航空铝机身 · 36档精调"]},
            "tasks": [],
        }
        sync_out = node_exec.execute_node(node_body, node_ctx)
        assert sync_out["status"] == "ok"
        assert sync_out["output"]["title"] == "Demo-Kaffeemühle"
        assert sync_out["output"]["translated"] is True
        assert sync_out["output"]["engine"] == "offline_lexicon"

        async_out = await node_exec.run_canvas_node(node_body, node_ctx)
        assert async_out["status"] == "ok"
        assert async_out["output"]["title"] == "Demo-Kaffeemühle"
        assert async_out["output"]["translated"] is True

    asyncio.run(scenario())


# ==================== 3. Audit #6: macOS Apple Vision OCR & Graceful Fallback ====================


def test_ocr_macos_vision_and_non_501_fallback(monkeypatch) -> None:
    async def scenario() -> None:
        # Render crisp bilingual test card
        img = Image.new("RGB", (800, 300), "white")
        draw = ImageDraw.Draw(img)
        font = None
        for fp in (
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/Helvetica.ttc",
        ):
            if Path(fp).is_file():
                try:
                    font = ImageFont.truetype(fp, 44)
                    break
                except Exception:
                    pass
        draw.text((40, 50), "PREMIUM GRINDER", fill="black", font=font)
        draw.text((40, 150), "示例磨豆机", fill="black", font=font)
        raw_png = _png_bytes(img)

        if sys.platform == "darwin":
            res = await ocr_service.recognize_text(raw_png, "auto")
            assert res["engine_language"] in ocr_service.MACOS_VISION_LANGUAGES
            assert len(res["lines"]) >= 1
            joined = " ".join(line["text"] for line in res["lines"])
            assert "GRINDER" in joined.upper() or "磨豆机" in joined
            for line in res["lines"]:
                assert 0.0 <= line["x"] <= 1.0
                assert 0.0 <= line["y"] <= 1.0
                assert 0.0 < line["width"] <= 1.0
                assert 0.0 < line["height"] <= 1.0

        # Simulate Linux with offline VLM -> graceful non-501 fallback
        monkeypatch.setattr(ocr_service.sys, "platform", "linux")
        monkeypatch.setattr(
            ocr_service,
            "get_settings",
            lambda: types.SimpleNamespace(
                vlm_provider="offline",
                gemini_api_key="",
                openai_api_key="",
                local_vlm_base_url="",
                local_vlm_model="",
            ),
        )
        fallback_res = await ocr_service.recognize_text(raw_png, "zh")
        assert fallback_res["engine_language"] == "fallback"
        assert fallback_res["lines"] == []
        assert fallback_res["warning"]

    asyncio.run(scenario())


# ==================== 4. Audit #7 & #8: Real Offline Pillow Inpaint & Outpaint ====================


def test_offline_pillow_inpaint_preserves_unmasked_pixels_and_avoids_mask_clobber(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        media_dir = tmp_path / "media"
        media_dir.mkdir()
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", media_dir)

        async def _fake_store(
            filename: str, content: bytes, _mime: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        monkeypatch.setattr(preview, "store_bytes", _fake_store)

        # Light cream studio image with dark black smudge at top-left and blue product at bottom-right
        src = Image.new("RGB", (200, 200), (238, 232, 220))
        draw = ImageDraw.Draw(src)
        draw.rectangle([30, 30, 75, 75], fill=(12, 12, 12))  # region to erase
        draw.rectangle([120, 120, 175, 175], fill=(30, 95, 210))  # untouched product
        src_bytes = _png_bytes(src)

        # Mask covering ONLY the dark rectangle
        mask = Image.new("RGB", (200, 200), (0, 0, 0))
        ImageDraw.Draw(mask).rectangle([28, 28, 77, 77], fill=(255, 255, 255))
        mask_bytes = _png_bytes(mask)

        executor = preview.LocalPreviewExecutor()
        src_ref = await executor.upload_image(src_bytes, "source.png")
        mask_ref = await executor.upload_image(mask_bytes, "inpaint-mask.png", is_auxiliary=True)

        # Mask upload must NEVER clobber _last_uploaded source image!
        assert executor._last_uploaded == src_bytes

        wf = build_parameterized_workflow(
            "wf_inpaint",
            image_path=src_ref,
            mask_path=mask_ref,
            prompt="erase text cleanly",
            width=200,
            height=200,
        )
        out_url = await executor.submit_and_wait(wf)
        out_path = media_dir / out_url.removeprefix("/media/")
        with Image.open(out_path) as out_img:
            out_rgb = out_img.convert("RGB")
            assert out_rgb.size == (200, 200)
            # Inside masked region: dark (12,12,12) should be replaced with bright surrounding cream (>180)
            erased_px = out_rgb.getpixel((52, 52))
            assert min(erased_px) > 180, f"Inpaint did not clear masked region: {erased_px}"
            # Outside masked region: untouched product pixel must be byte-for-byte identical
            assert out_rgb.getpixel((145, 145)) == (30, 95, 210)
            assert out_rgb.getpixel((10, 190)) == (238, 232, 220)

    asyncio.run(scenario())


def test_offline_pillow_outpaint_expands_canvas_with_seamless_margins(
    monkeypatch, tmp_path: Path
) -> None:
    async def scenario() -> None:
        media_dir = tmp_path / "media"
        media_dir.mkdir()
        monkeypatch.setattr(media_storage, "MEDIA_ROOT", media_dir)

        async def _fake_store(
            filename: str, content: bytes, _mime: str, *, workspace_id: str | None = None
        ) -> str:
            return media_storage.write_local_media(filename, content)

        monkeypatch.setattr(preview, "store_bytes", _fake_store)

        src = Image.new("RGB", (300, 300), (235, 228, 215))
        ImageDraw.Draw(src).rectangle([110, 110, 190, 190], fill=(35, 90, 200))
        src_bytes = _png_bytes(src)

        bounds = outpaint_plan(300, 300, "16:9")
        executor = preview.LocalPreviewExecutor()
        src_ref = await executor.upload_image(src_bytes, "source.png")
        wf = build_parameterized_workflow(
            "wf_outpaint",
            image_path=src_ref,
            prompt="extend studio backdrop",
            width=bounds["base_width"],
            height=bounds["base_height"],
            left=bounds["left"],
            top=bounds["top"],
            right=bounds["right"],
            bottom=bounds["bottom"],
        )
        out_url = await executor.submit_and_wait(wf)
        out_path = media_dir / out_url.removeprefix("/media/")
        with Image.open(out_path) as out_img:
            out_rgb = out_img.convert("RGB")
            assert out_rgb.size == (bounds["output_width"], bounds["output_height"])
            assert out_rgb.width > out_rgb.height
            # Original center product intact
            cx = bounds["left"] + bounds["base_width"] // 2
            cy = bounds["top"] + bounds["base_height"] // 2
            center_px = out_rgb.getpixel((cx, cy))
            assert center_px[2] > 170 and center_px[0] < 70, f"Center subject shifted/corrupted: {center_px}"
            # Expanded left and right margins match warm studio backdrop (non-black!)
            left_px = out_rgb.getpixel((10, cy))
            right_px = out_rgb.getpixel((out_rgb.width - 10, cy))
            assert min(left_px) > 180 and min(right_px) > 180

    asyncio.run(scenario())


# ==================== 5. Minor Cleanup: suggest_brand Palette ====================


def test_suggest_brand_has_no_legacy_amber_palette(monkeypatch) -> None:
    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr(service, "load", lambda: doc)
        monkeypatch.setattr(service, "save", lambda _d: None)

        async def _no_llm(*_args, **_kwargs):
            return None

        monkeypatch.setattr(service, "complete_json", _no_llm)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "admin")
        try:
            seen_accents: set[str] = set()
            for idx in range(12):
                brand = await service.suggest_brand(
                    _FakeAsyncSession(),
                    {"brief": f"Brand Concept {idx}", "category": "咖啡器具"},
                )
                accent = brand["color_palette"]["accent"]
                assert accent not in {"#E5A93C", "#C2884D", "#C88318"}
                seen_accents.add(accent)
            assert seen_accents <= {"#2563EB", "#60A5FA", "#525866"}
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


# ==================== 6. Marketplace API & Copilot v3 Updates ====================


def test_marketplace_24_items_filter_toggle_persist_and_launch(monkeypatch) -> None:
    from app.main import app

    paths = app.openapi()["paths"]
    assert "get" in paths["/api/marketplace/items"]
    assert "patch" in paths["/api/marketplace/items/{item_id}"]
    assert "post" in paths["/api/marketplace/items/{item_id}/launch"]

    async def scenario() -> None:
        doc = default_document()
        save_calls = 0

        def _fake_save(d: dict[str, Any]) -> None:
            nonlocal save_calls
            save_calls += 1
            if d is not doc:
                snapshot = dict(d)
                doc.clear()
                doc.update(snapshot)

        monkeypatch.setattr(marketplace, "load", lambda: doc)
        monkeypatch.setattr(marketplace, "save", _fake_save)

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "editor")
        try:
            # 1) Full catalog: exact 24 items (7 + 5 + 6 + 6)
            listed = marketplace.list_marketplace_items()
            assert len(listed["items"]) == 24
            assert listed["counts"]["total"] == 24
            assert listed["counts"]["enabled"] == 24
            assert listed["counts"]["by_source"] == {
                "lovart": 7,
                "tapnow": 5,
                "libtv": 6,
                "ecommerce": 6,
            }

            canonical_views = {
                "home",
                "smart-ops",
                "workspace",
                "workflow",
                "studio",
                "video",
                "marketplace",
                "research",
                "settings",
            }
            for item in listed["items"]:
                assert item["id"] and item["slug"] and item["title_zh"]
                assert item["source"] in {"lovart", "tapnow", "libtv", "ecommerce"}
                assert item["kind"] in {"skill", "plugin", "template"}
                assert item["capabilities"] and item["contracts"]
                assert item["trigger_keywords"] and item["suggested_prompts"]
                assert item["launch_target"]["view"] in canonical_views

            # 2) Filtering by source, kind, q
            assert len(marketplace.list_marketplace_items(source="lovart")["items"]) == 7
            assert len(marketplace.list_marketplace_items(source="tapnow")["items"]) == 5
            assert len(marketplace.list_marketplace_items(source="libtv")["items"]) == 6
            assert len(marketplace.list_marketplace_items(source="ecommerce")["items"]) == 6
            assert len(marketplace.list_marketplace_items(kind="plugin")["items"]) >= 5
            ozon_hits = marketplace.list_marketplace_items(q="Ozon")["items"]
            assert any(item["id"] == "ecom-ozon-34-compliance" for item in ozon_hits)

            # 3) Toggle off persists to workspace doc & syncs matching AiSkill row
            now = datetime.now(timezone.utc)
            matching_ai_skill = AiSkill(
                id="skill-row-1",
                workspace_id=DEFAULT_WORKSPACE_ID,
                slug="lovart-visual-polish",
                name="2D Direct Polish",
                description="Polish",
                body="...",
                tags=[],
                enabled=True,
                created_at=now,
                updated_at=now,
            )
            fake_session = _FakeAsyncSession([[matching_ai_skill]])
            updated = await marketplace.toggle_marketplace_item(
                fake_session, "lovart-visual-polish", False
            )
            assert updated["enabled"] is False
            assert matching_ai_skill.enabled is False
            assert fake_session.committed is True
            assert doc["marketplace_states"]["lovart-visual-polish"] is False

            reloaded = marketplace.list_marketplace_items()
            assert reloaded["counts"]["enabled"] == 23
            toggled_item = next(
                it for it in reloaded["items"] if it["id"] == "lovart-visual-polish"
            )
            assert toggled_item["enabled"] is False

            # 4) Launch increments usage counter and returns launch_target
            launched = marketplace.launch_marketplace_item("tapnow-cinema-director")
            assert launched["ok"] is True
            assert launched["launch_target"]["view"] == "video"
            assert launched["launch_target"]["sub_tab"] == "optics-reshoot"
            assert launched["item"]["usage_count"] == 1
            assert doc["marketplace_usage"]["tapnow-cinema-director"] == 1

            # 5) Route-level validation (400 for non-bool enabled, 404 for unknown id)
            bad_resp = await routes.patch_marketplace_item(
                "lovart-visual-polish", {"enabled": "yes"}, _FakeAsyncSession()
            )
            assert bad_resp.status_code == 400
            missing_resp = await routes.patch_marketplace_item(
                "nonexistent-skill", {"enabled": False}, _FakeAsyncSession()
            )
            assert missing_resp.status_code == 404
            assert save_calls >= 2
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())


def test_copilot_v3_view_labels_and_marketplace_skill_routing(monkeypatch) -> None:
    # All 8 canonical views + settings + legacy aliases exist in VIEW_LABELS
    assert {
        "home",
        "smart-ops",
        "workspace",
        "workflow",
        "studio",
        "video",
        "marketplace",
        "research",
        "settings",
        "matrix",
        "canvas",
        "brands",
        "assets",
        "commerce",
        "intel",
    } <= set(copilot.VIEW_LABELS.keys())

    # All 24 marketplace IDs + 12 legacy slash skills are wired into ALL_SKILL_CATALOG
    assert len(copilot.MARKETPLACE_SKILL_CATALOG) == 24
    assert len(copilot.ALL_SKILL_CATALOG) == 36

    async def scenario() -> None:
        doc = default_document()
        monkeypatch.setattr(copilot, "load", lambda: doc)
        monkeypatch.setattr(copilot, "provider_ready", lambda: False)
        sku = _make_sku()
        task = _make_task()

        tokens = set_workspace_context("user-1", DEFAULT_WORKSPACE_ID, "viewer")
        try:
            res_polish = await copilot.run_copilot_chat(
                _FakeAsyncSession([[sku], [task]]),
                {
                    "message": "/lovart-visual-polish 清洗当前主图",
                    "context": {"active_view": "studio", "sku_id": sku.id, "task_id": task.id},
                },
            )
            assert res_polish["skill_used"]["id"] == "lovart-visual-polish"
            polish_act = next(a for a in res_polish["actions"] if a["kind"] == "direct_polish")
            assert polish_act["payload"].get("replace_task_output") is True

            res_cinema = await copilot.run_copilot_chat(
                _FakeAsyncSession([[sku], [task]]),
                {
                    "message": "/tapnow-cinema-director 配置棚拍光学",
                    "context": {"active_view": "video", "sku_id": sku.id},
                },
            )
            assert res_cinema["skill_used"]["id"] == "tapnow-cinema-director"
            assert res_cinema["context_label"].startswith("视频导演")

            res_cfo = await copilot.run_copilot_chat(
                _FakeAsyncSession([[sku], [task]]),
                {
                    "message": "/ecom-profit-roi-cfo 评估当前商品毛利",
                    "context": {"active_view": "smart-ops", "sku_id": sku.id},
                },
            )
            assert res_cfo["skill_used"]["id"] == "ecom-profit-roi-cfo"
            assert res_cfo["context_label"].startswith("智能运营")
        finally:
            reset_workspace_context(tokens)

    asyncio.run(scenario())
