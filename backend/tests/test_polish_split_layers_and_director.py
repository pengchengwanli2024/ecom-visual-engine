"""M6 Acceptance & Regression Tests: Split Layers, Upscale 4K Bounds, 5x5 Grid, Video Director Extra & Compliance."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.database import get_db_session
from app.main import post_media_direct_polish
from app.models import AiSkill, BrandPreset, RenderTask, SkuArtifact, SkuProject
from app.services import storage as media_storage
from app.workbench import continuity, media_grid, polish, video_director_extra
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

    async def commit(self) -> None:
        self.committed = True

    async def flush(self) -> None:
        return None


def _make_product_png_bytes(w: int = 160, h: int = 160) -> bytes:
    img = Image.new("RGB", (w, h), (242, 243, 245))
    draw = ImageDraw.Draw(img)
    draw.rectangle((42, 34, w - 42, h - 34), fill=(36, 40, 48))
    draw.ellipse((58, 52, w - 58, h - 52), fill=(37, 99, 235))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_grid_png_bytes(rows: int = 5, cols: int = 5, cell: int = 32) -> bytes:
    img = Image.new("RGB", (cols * cell, rows * cell))
    draw = ImageDraw.Draw(img)
    for r in range(rows):
        for c in range(cols):
            color = ((r * 47 + 25) % 255, (c * 53 + 40) % 255, ((r + c) * 37 + 60) % 255)
            draw.rectangle((c * cell, r * cell, (c + 1) * cell - 1, (r + 1) * cell - 1), fill=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_sku(sku_id: str = "sku-dir-1", **overrides: Any) -> SkuProject:
    now = datetime.now(timezone.utc)
    defaults = dict(
        id=sku_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        sku_code="DIR-01",
        brand_id="brand-dir-1",
        product_name="航空铝手冲咖啡磨豆机",
        selling_points=["36档精密微调", "一体成型机身"],
        source_images=["/media/source_coffee.png"],
        competitor_images=[],
        cutout_image_url="/media/source_coffee.png",
        canvas_json={"nodes": [], "edges": []},
        canvas_revision=1,
        status="DRAFT",
        created_at=now,
    )
    defaults.update(overrides)
    return SkuProject(**defaults)


def _make_brand(brand_id: str = "brand-dir-1") -> BrandPreset:
    return BrandPreset(
        id=brand_id,
        workspace_id=DEFAULT_WORKSPACE_ID,
        name="NORDIC Brew",
        color_palette={"primary": "#111315", "accent": "#2563EB", "bg": "#F6F7F9"},
        lighting_style="5200K 棚拍柔光",
        camera_lens="Cooke S4 50mm",
        negative_prompts="no watermark",
        moodboard_urls=[],
        created_at=datetime.now(timezone.utc),
    )


def _patch_local_media(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(media_storage, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_grid, "MEDIA_ROOT", tmp_path)
    monkeypatch.setattr(media_storage, "object_storage_reachable", lambda: False)


def test_direct_polish_split_layers_returns_fg_bg_and_backward_compat(
    monkeypatch, tmp_path: Path
) -> None:
    _patch_local_media(monkeypatch, tmp_path)
    src_bytes = _make_product_png_bytes(160, 160)
    src_sha = hashlib.sha256(src_bytes).hexdigest()
    src_data_url = "data:image/png;base64," + base64.b64encode(src_bytes).decode("ascii")

    sku = _make_sku()
    task = RenderTask(
        id="task-polish-1",
        sku_id=sku.id,
        node_id="render_1",
        task_type="main",
        slot_index=0,
        workflow_key="wf_relight_main",
        status="COMPLETED",
        retry_count=0,
        queue_generation=0,
        output_url=src_data_url,
        prompt_payload={"title": "主图"},
        updated_at=datetime.now(timezone.utc),
    )
    session = _FakeAsyncSession([[sku], [task]])

    app = FastAPI()

    @app.middleware("http")
    async def inject_ctx(request: Request, call_next):
        tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.post("/api/media/direct-polish")(post_media_direct_polish)
    app.dependency_overrides[get_db_session] = lambda: session
    client = TestClient(app)

    resp = client.post(
        "/api/media/direct-polish",
        json={
            "operation": "split_layers",
            "image_url": src_data_url,
            "sku_id": sku.id,
            "task_id": task.id,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["operation"] == "split_layers"
    assert body["foreground_url"]
    assert body["background_url"]
    assert body["foreground_url"] != body["background_url"]
    # Backward-compatible keys
    assert body["url"] == body["foreground_url"]
    assert body["has_alpha"] is True
    assert body["sha256"] == body["foreground_sha256"]
    assert body["foreground_sha256"] != src_sha
    assert body["background_sha256"] != src_sha
    assert body["changed"] is True
    assert body["foreground_artifact_id"]
    assert body["background_artifact_id"]
    assert session.committed is True
    artifact_types = {
        item.artifact_type for item in session.added if isinstance(item, SkuArtifact)
    }
    assert {"polish_split_layers_fg", "polish_split_layers_bg"}.issubset(artifact_types)


def test_upscale_4k_preserves_2x_default_and_caps_4096_on_replace(
    monkeypatch, tmp_path: Path
) -> None:
    _patch_local_media(monkeypatch, tmp_path)
    src_bytes = _make_product_png_bytes(120, 120)
    src_sha = hashlib.sha256(src_bytes).hexdigest()
    src_data_url = "data:image/png;base64," + base64.b64encode(src_bytes).decode("ascii")

    async def run_upscale(replace_flag: bool, task_obj: RenderTask | None = None) -> dict[str, Any]:
        tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
        try:
            sku = _make_sku()
            results = [[sku]] if task_obj is None else [[sku], [task_obj]]
            session = _FakeAsyncSession(results)
            return await polish.direct_polish_image(
                session,
                {
                    "operation": "upscale_4k",
                    "image_url": src_data_url,
                    "sku_id": sku.id,
                    "task_id": task_obj.id if task_obj else None,
                    "replace_task_output": replace_flag,
                },
            )
        finally:
            reset_workspace_context(tokens)

    res_default = asyncio.run(run_upscale(False))
    assert res_default["width"] == 240
    assert res_default["height"] == 240
    assert res_default["sha256"] != src_sha

    task = RenderTask(
        id="task-up-1",
        sku_id="sku-dir-1",
        node_id="render_1",
        task_type="main",
        slot_index=0,
        workflow_key="wf_relight_main",
        status="COMPLETED",
        retry_count=0,
        queue_generation=0,
        output_url="/media/orig.png",
        prompt_payload={"title": "主图"},
        updated_at=datetime.now(timezone.utc),
    )
    res_4k = asyncio.run(run_upscale(True, task))
    assert 3840 <= max(res_4k["width"], res_4k["height"]) <= 4096
    assert res_4k["sha256"] != src_sha
    assert res_4k["original_output_url"] == "/media/orig.png"


def test_media_grid_allows_5x5_and_rejects_mixed_5x3(monkeypatch, tmp_path: Path) -> None:
    _patch_local_media(monkeypatch, tmp_path)
    grid_bytes = _make_grid_png_bytes(5, 5, cell=32)
    grid_data_url = "data:image/png;base64," + base64.b64encode(grid_bytes).decode("ascii")

    async def slice_it(rows: int, cols: int) -> dict[str, Any]:
        tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await media_grid.slice_grid_image(
                _FakeAsyncSession(),
                {"image_url": grid_data_url, "rows": rows, "cols": cols},
            )
        finally:
            reset_workspace_context(tokens)

    res_5x5 = asyncio.run(slice_it(5, 5))
    assert res_5x5["rows"] == 5
    assert res_5x5["cols"] == 5
    assert res_5x5["total"] == 25
    assert len(res_5x5["cells"]) == 25
    assert len({c["sha256"] for c in res_5x5["cells"]}) == 25

    with pytest.raises(WorkbenchError) as exc_info:
        asyncio.run(slice_it(5, 3))
    assert exc_info.value.status == 400


def _build_director_client(
    session: _FakeAsyncSession,
) -> TestClient:
    app = FastAPI()

    @app.middleware("http")
    async def inject_ctx(request: Request, call_next):
        tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.include_router(video_director_extra.router)
    app.dependency_overrides[get_db_session] = lambda: session
    return TestClient(app)


def test_video_director_extra_fails_closed_503_when_ffmpeg_missing(
    monkeypatch, tmp_path: Path
) -> None:
    _patch_local_media(monkeypatch, tmp_path)
    sku = _make_sku()
    brand = _make_brand()
    doc_store = default_document()
    monkeypatch.setattr(video_director_extra, "load", lambda: doc_store)
    monkeypatch.setattr(video_director_extra, "save", lambda _d: None)
    monkeypatch.setattr(video_director_extra.shutil, "which", lambda _name: None)

    session = _FakeAsyncSession([[sku], [brand], [sku], [brand]])
    client = _build_director_client(session)

    r_extract = client.post(
        f"/api/skus/{sku.id}/video-storyboard/extract-frames",
        json={"source_ref": "data:video/mp4;base64,AAAA", "max_frames": 4},
    )
    assert r_extract.status_code == 503
    assert r_extract.json()["status"] == "HOLD"
    assert r_extract.json()["reason"] == "ffmpeg_unavailable"

    r_export = client.post(
        f"/api/skus/{sku.id}/video-storyboard/export-video",
        json={"aspect_ratio": "9:16", "duration_sec": 3.0},
    )
    assert r_export.status_code == 503
    assert r_export.json()["status"] == "HOLD"
    assert r_export.json()["reason"] == "ffmpeg_unavailable"


def test_video_director_extra_extract_fallback_export_scene_twin_and_character_check(
    monkeypatch, tmp_path: Path
) -> None:
    import shutil as std_shutil

    _patch_local_media(monkeypatch, tmp_path)
    ffmpeg_path = std_shutil.which("ffmpeg")
    ffprobe_path = std_shutil.which("ffprobe")
    if not ffmpeg_path or not ffprobe_path:
        pytest.skip("ffmpeg/ffprobe not installed on host")

    # Generate a tiny real 1.5s MP4 fixture in tmp_path
    sample_mp4 = tmp_path / "sample.mp4"
    subprocess.run(
        [
            ffmpeg_path,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=#2563EB:s=160x160:d=1.5",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(sample_mp4),
        ],
        check=True,
    )
    # Save product image in MEDIA_ROOT as /media/view1.png
    view1_bytes = _make_product_png_bytes(160, 160)
    (tmp_path / "view1.png").write_bytes(view1_bytes)
    grid_2x2_bytes = _make_grid_png_bytes(2, 2, cell=48)
    (tmp_path / "turnaround_2x2.png").write_bytes(grid_2x2_bytes)

    sku = _make_sku(source_images=["/media/view1.png"])
    brand = _make_brand()
    doc_store = default_document()
    monkeypatch.setattr(video_director_extra, "load", lambda: doc_store)
    monkeypatch.setattr(video_director_extra, "save", lambda _d: None)
    monkeypatch.setattr(continuity, "load", lambda: doc_store)
    monkeypatch.setattr(continuity, "save", lambda _d: None)

    # 1. extract-frames
    session_extract = _FakeAsyncSession([[sku], [brand]])
    res_extract = _build_director_client(session_extract).post(
        f"/api/skus/{sku.id}/video-storyboard/extract-frames",
        json={"source_ref": "/media/sample.mp4", "mode": "uniform", "max_frames": 3},
    )
    assert res_extract.status_code == 200
    ext_body = res_extract.json()
    assert 1 <= len(ext_body["frames"]) <= 3
    assert ext_body["breakdown"]["narrative_beats"]
    first_frame_url = ext_body["frames"][0]["url"]

    # 2. set-fallback-frame
    session_fb = _FakeAsyncSession([[sku], [brand]])
    res_fb = _build_director_client(session_fb).post(
        f"/api/skus/{sku.id}/video-storyboard/set-fallback-frame",
        json={"frame_url": first_frame_url, "label": "同源封面"},
    )
    assert res_fb.status_code == 200
    fb_body = res_fb.json()
    assert fb_body["ok"] is True
    assert fb_body["artifact"]["artifact_type"] == "external_image"

    # 3. export-video (-60dB mute enforced)
    session_exp = _FakeAsyncSession([[sku], [brand], []])
    res_exp = _build_director_client(session_exp).post(
        f"/api/skus/{sku.id}/video-storyboard/export-video",
        json={
            "video_refs": ["/media/sample.mp4"],
            "aspect_ratio": "9:16",
            "duration_sec": 3.0,
            "timeline": {
                "subtitle_track": [{"text": "36-Step CNC", "start_sec": 0.0, "duration_sec": 1.2}]
            },
        },
    )
    assert res_exp.status_code == 200
    exp_body = res_exp.json()
    assert exp_body["mute_enforced"] is True
    assert exp_body["original_audio_decibel"] == -60
    assert exp_body["url"]

    # 4. scene-twin-view2
    session_twin = _FakeAsyncSession([[sku], [brand]])
    res_twin = _build_director_client(session_twin).post(
        f"/api/skus/{sku.id}/continuity-ledger/scene-twin-view2",
        json={"view1_url": "/media/view1.png", "camera_angle": "reverse_45"},
    )
    assert res_twin.status_code == 200
    twin_body = res_twin.json()
    assert twin_body["view1_url"] == "/media/view1.png"
    assert twin_body["view2_url"] != "/media/view1.png"

    # 5. character-turnaround-check (blocked celebrity vs compliant 2x2 slice)
    session_char_bad = _FakeAsyncSession([[sku], [brand]])
    res_bad = _build_director_client(session_char_bad).post(
        f"/api/skus/{sku.id}/continuity-ledger/character-turnaround-check",
        json={"character_name": "Taylor Swift", "traits": "celebrity lookalike"},
    )
    assert res_bad.status_code == 200
    assert res_bad.json()["compliant"] is False
    assert res_bad.json()["verdict"] == "BLOCKED"

    session_char_ok = _FakeAsyncSession([[sku], [brand], [sku]])
    res_ok = _build_director_client(session_char_ok).post(
        f"/api/skus/{sku.id}/continuity-ledger/character-turnaround-check",
        json={
            "character_name": "Nora 原创咖啡师",
            "traits": "哑光围裙、自然工作室光",
            "turnaround_sheet_url": "/media/turnaround_2x2.png",
        },
    )
    assert res_ok.status_code == 200
    ok_body = res_ok.json()
    assert ok_body["compliant"] is True
    assert ok_body["verdict"] == "PASS"
    assert len(ok_body["three_view_urls"]) == 4


def test_compliance_audit_enforces_never_use_for_and_five_marketplaces(
    monkeypatch,
) -> None:
    doc_store = default_document()
    sku = _make_sku(
        selling_points=["36档精密微调", "医疗级无菌认证"],
        source_images=["/media/src.png"],
    )
    doc_store["sku_meta"][sku.id] = {
        "distilled_never_use_for": ["医疗级"],
        "target_lang": "en",
    }
    monkeypatch.setattr(continuity, "load", lambda: doc_store)
    monkeypatch.setattr(continuity, "save", lambda _d: None)

    ai_skill = AiSkill(
        id="skill-dist-1",
        workspace_id=DEFAULT_WORKSPACE_ID,
        name="Distilled Guard",
        when_to_use="never_use_for: 无菌认证",
        body="never_use_for: 医疗级, 无菌认证",
        enabled=True,
    )

    for mp in ("amazon", "tiktok", "ozon", "mercadolibre", "independent"):
        async def run_it(platform: str) -> dict[str, Any]:
            tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
            try:
                session = _FakeAsyncSession([[sku], [], [ai_skill]])
                return await continuity.run_compliance_audit(
                    session, sku.id, {"marketplace": platform, "target_lang": "en"}
                )
            finally:
                reset_workspace_context(tokens)

        result = asyncio.run(run_it(mp))
        assert result["marketplace"] == mp
        assert result["verdict"] == "BLOCKED"
        distiller_checks = [
            c for c in result["checks"] if c["id"] == "skill_distiller_never_use_for"
        ]
        assert distiller_checks and distiller_checks[0]["severity"] == "blocked"
        assert "医疗级" in distiller_checks[0]["matched_terms"]


def test_assets_upload_accepts_real_png_with_bin_or_png_filename_and_rejects_invalid(
    monkeypatch, tmp_path: Path
) -> None:
    from app.routes import router as core_router

    _patch_local_media(monkeypatch, tmp_path)
    png_bytes = _make_product_png_bytes(128, 128)

    app = FastAPI()

    @app.middleware("http")
    async def inject_ctx(request: Request, call_next):
        tokens = set_workspace_context("u-editor", DEFAULT_WORKSPACE_ID, "editor")
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.include_router(core_router)
    client = TestClient(app)

    r_bin = client.post(
        "/api/assets/upload",
        files={"file": ("upload.bin", png_bytes, "image/png")},
    )
    assert r_bin.status_code == 200
    assert r_bin.json()["url"]

    r_png = client.post(
        "/api/assets/upload",
        files={"file": ("test.png", png_bytes, "application/octet-stream")},
    )
    assert r_png.status_code == 200
    assert r_png.json()["url"]

    r_bad = client.post(
        "/api/assets/upload",
        files={"file": ("test.png", b"not-a-valid-png-payload", "image/png")},
    )
    assert r_bad.status_code == 400
