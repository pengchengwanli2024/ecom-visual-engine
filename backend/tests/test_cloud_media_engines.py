"""Unit tests for Local-First + Cloud-Additive media engines & hybrid compute routing."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from PIL import Image

from app.services.cloud_media_executor import (
    ALLOWED_NANO_BANANA_MODELS,
    CloudMediaError,
    CloudMediaUnavailable,
    CloudVideoExecutor,
    NanoBananaImageExecutor,
    compute_cost_transparency,
    normalize_image_mode,
    resolve_routed_mode,
    run_nano_banana_image_edit,
)
from app.services.comfy_client import (
    ComfyUIClient,
    ServerlessComfyAdapter,
    build_parameterized_workflow,
    get_render_executor,
)
from app.services.preview import LocalPreviewExecutor
from app.workbench.authz import required_write_role
from app.workbench.extras import _upgrade_builtin_workflow_metadata, default_document
from app.workbench.routes import (
    _build_engine_health,
    _build_engine_runtime_status,
    _update_engine_config,
    get_engine_config,
    get_engine_health,
    test_cloud_engine as probe_cloud_engine,
)


def _make_png(color: tuple[int, int, int], size: tuple[int, int] = (64, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


class _FakeGenAIInlinePart:
    def __init__(self, data: bytes, mime_type: str = "image/png") -> None:
        self.inline_data = SimpleNamespace(data=data, mime_type=mime_type)


class _FakeGenAIClient:
    def __init__(self, *, image_bytes: bytes | None = None, video_bytes: bytes | None = None, video_uri: str | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.poll_count = 0
        self._image_bytes = image_bytes
        self._video_bytes = video_bytes
        self._video_uri = video_uri

        async def generate_content(*, model: str, contents: Any, config: Any = None) -> Any:
            self.calls.append({"fn": "generate_content", "model": model, "contents": contents, "config": config})
            if self._image_bytes is None:
                return SimpleNamespace(candidates=[])
            return SimpleNamespace(
                candidates=[
                    SimpleNamespace(
                        content=SimpleNamespace(parts=[_FakeGenAIInlinePart(self._image_bytes)])
                    )
                ]
            )

        async def generate_videos(**kwargs: Any) -> Any:
            self.calls.append({"fn": "generate_videos", **kwargs})
            return SimpleNamespace(done=False, name="operations/vid-1")

        async def get_operation(op: Any) -> Any:
            self.poll_count += 1
            self.calls.append({"fn": "operations.get", "op": op.name})
            video_obj = SimpleNamespace(video_bytes=self._video_bytes, uri=self._video_uri)
            return SimpleNamespace(
                done=True,
                error=None,
                response=SimpleNamespace(generated_videos=[SimpleNamespace(video=video_obj)]),
            )

        self.aio = SimpleNamespace(
            models=SimpleNamespace(
                generate_content=generate_content,
                generate_videos=generate_videos,
            ),
            operations=SimpleNamespace(get=get_operation),
        )


def test_local_engines_preserved_and_simple_namespace_safe(monkeypatch) -> None:
    # Exact 7-field SimpleNamespace stub from test_engine.py:578
    stub = SimpleNamespace(
        comfyui_mode="local",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="offline",
        comfyui_video_serverless_url="",
        comfyui_video_api_key="",
        comfyui_serverless_url="",
        comfyui_api_key="",
    )
    monkeypatch.setattr("app.services.comfy_client.settings", stub)

    assert isinstance(get_render_executor("image"), ComfyUIClient)
    assert isinstance(get_render_executor("video"), LocalPreviewExecutor)

    # Even with minimal stub, nano_banana override fails cleanly with CloudMediaUnavailable
    with pytest.raises(CloudMediaUnavailable, match="GEMINI_API_KEY"):
        get_render_executor("image", override_mode="nano_banana")

    # Local offline & serverless preservation
    stub_serverless = SimpleNamespace(
        comfyui_mode="serverless",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="local",
        comfyui_video_serverless_url="",
        comfyui_video_api_key="",
        comfyui_serverless_url="https://serverless.local",
        comfyui_api_key="token-1",
    )
    monkeypatch.setattr("app.services.comfy_client.settings", stub_serverless)
    assert isinstance(get_render_executor("image"), ServerlessComfyAdapter)
    assert isinstance(get_render_executor("video"), ComfyUIClient)


def test_normalize_and_hybrid_compute_routing_policy() -> None:
    assert normalize_image_mode("gemini_image") == "nano_banana"
    assert normalize_image_mode("NANO_BANANA") == "nano_banana"
    assert normalize_image_mode("offline") == "offline"
    assert normalize_image_mode("") == "local"

    cfg_local_only = SimpleNamespace(
        comfyui_mode="local",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="offline",
        compute_routing_policy="local_batch",
        gemini_api_key="",
        kling_api_key="",
        kling_api_base_url="https://api.klingai.com",
        seedance_api_key="",
        seedance_api_base_url="",
        nano_banana_model="gemini-nano-banana-3",
    )
    assert resolve_routed_mode("image", stage="final", routing_policy="local_batch", cfg=cfg_local_only) == "local"
    assert resolve_routed_mode("image", stage="draft", routing_policy="hybrid_draft_local_final_cloud", cfg=cfg_local_only) == "local"
    assert resolve_routed_mode("image", stage="final", routing_policy="hybrid_draft_local_final_cloud", cfg=cfg_local_only) == "local"
    assert resolve_routed_mode("image", stage="final", routing_policy="cloud_flagship", cfg=cfg_local_only) == "local"

    cfg_with_cloud = SimpleNamespace(
        comfyui_mode="local",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="local",
        compute_routing_policy="hybrid_draft_local_final_cloud",
        gemini_api_key="AIza-live-test-key-0001",
        kling_api_key="kling-live-key-0001",
        kling_api_base_url="https://api.klingai.com",
        seedance_api_key="",
        seedance_api_base_url="",
        nano_banana_model="gemini-nano-banana-3",
    )
    # local_batch keeps zero cloud spend even when cloud keys exist
    assert resolve_routed_mode("image", stage="final", routing_policy="local_batch", cfg=cfg_with_cloud) == "local"
    assert resolve_routed_mode("video", stage="final", routing_policy="local_batch", cfg=cfg_with_cloud) == "local"
    # hybrid routes draft -> local and final -> cloud
    assert resolve_routed_mode("image", stage="draft", routing_policy="hybrid_draft_local_final_cloud", cfg=cfg_with_cloud) == "local"
    assert resolve_routed_mode("image", stage="final", routing_policy="hybrid_draft_local_final_cloud", cfg=cfg_with_cloud) == "nano_banana"
    assert resolve_routed_mode("video", stage="draft", routing_policy="hybrid_draft_local_final_cloud", cfg=cfg_with_cloud) == "local"
    assert resolve_routed_mode(
        "video",
        stage="final",
        routing_policy="hybrid_draft_local_final_cloud",
        cfg=cfg_with_cloud,
        engine_config={"cloud_video_provider": "kling_api"},
    ) == "kling_api"
    # cloud_flagship prefers cloud
    assert resolve_routed_mode("image", stage="draft", routing_policy="cloud_flagship", cfg=cfg_with_cloud) == "nano_banana"
    assert resolve_routed_mode("video", stage="final", routing_policy="cloud_flagship", cfg=cfg_with_cloud) == "gemini_video"

    cost_local = compute_cost_transparency(cfg_with_cloud, {"routing_policy": "local_batch"})
    assert cost_local["billing_mode"] == "local_free"
    cost_hybrid = compute_cost_transparency(cfg_with_cloud, {"routing_policy": "hybrid_draft_local_final_cloud"})
    assert cost_hybrid["billing_mode"] == "hybrid"
    cost_cloud = compute_cost_transparency(cfg_with_cloud, {"routing_policy": "cloud_flagship"})
    assert cost_cloud["billing_mode"] == "cloud_metered"


def test_nano_banana_executor_multi_ref_and_sha256_anti_noop(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr("app.services.storage.object_storage_reachable", lambda: False)
    monkeypatch.setattr("app.services.storage.MEDIA_ROOT", tmp_path)

    source_png = _make_png((220, 180, 120))
    ref_png = _make_png((40, 80, 140))
    output_png = _make_png((245, 240, 232))

    fake_client = _FakeGenAIClient(image_bytes=output_png)
    executor = NanoBananaImageExecutor(
        api_key="AIza-test-key",
        model="gemini-nano-banana-3",
        client=fake_client,
    )

    async def scenario() -> str:
        primary_ref = await executor.upload_image(source_png, "sku_source.png")
        mood_ref = await executor.upload_image(ref_png, "brand_mood.png")
        assert primary_ref.startswith("/media/")
        assert mood_ref.startswith("/media/")
        workflow = build_parameterized_workflow(
            "wf_relight_main",
            image_path=primary_ref,
            prompt="Minimalist studio hero shot of aluminum grinder",
            negative_prompt="watermark, text",
        )
        return await executor.submit_and_wait(workflow, timeout_seconds=30, persist=True)

    result_url = asyncio.run(scenario())
    assert result_url.startswith("/media/")
    saved_bytes = (tmp_path / result_url.rsplit("/", 1)[-1]).read_bytes()
    assert hashlib.sha256(saved_bytes).hexdigest() != hashlib.sha256(source_png).hexdigest()
    assert len(fake_client.calls) == 1
    assert fake_client.calls[0]["model"] == "gemini-nano-banana-3"
    # Prompt + primary source + additional reference image = 3 content parts (multi-ref product lock)
    assert len(fake_client.calls[0]["contents"]) == 3

    # Anti-noop check: identical bytes returned by upstream must raise CloudMediaError!
    noop_client = _FakeGenAIClient(image_bytes=source_png)
    with pytest.raises(CloudMediaError, match="SHA-256"):
        asyncio.run(
            run_nano_banana_image_edit(
                source_png,
                "clean studio light",
                model="gemini-nano-banana-2.1",
                client=noop_client,
            )
        )


def test_nano_banana_missing_key_fails_cleanly() -> None:
    with pytest.raises(CloudMediaUnavailable, match="GEMINI_API_KEY"):
        asyncio.run(
            run_nano_banana_image_edit(
                _make_png((100, 100, 100)),
                "clean light",
                api_key="your_gemini_key_here",
            )
        )


def test_cloud_video_executors_gemini_kling_seedance_and_missing_keys(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr("app.services.storage.object_storage_reachable", lambda: False)
    monkeypatch.setattr("app.services.storage.MEDIA_ROOT", tmp_path)

    # 1. Missing-key checks fail fast with CloudMediaUnavailable
    with pytest.raises(CloudMediaUnavailable, match="GEMINI_API_KEY"):
        CloudVideoExecutor("gemini_video", api_key="")
    with pytest.raises(CloudMediaUnavailable, match="KLING_API_KEY"):
        CloudVideoExecutor("kling_api", api_key="", base_url="https://api.klingai.com")
    with pytest.raises(CloudMediaUnavailable, match="SEEDANCE_API_KEY"):
        CloudVideoExecutor("seedance_api", api_key="", base_url="https://seedance.example.com")
    with pytest.raises(CloudMediaUnavailable, match="SEEDANCE_API_BASE_URL"):
        CloudVideoExecutor("seedance_api", api_key="seedance-valid-key", base_url="")

    # 2. Gemini Video mocked async polling
    fake_mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    fake_genai = _FakeGenAIClient(video_bytes=fake_mp4)
    gemini_exec = CloudVideoExecutor(
        "gemini_video",
        api_key="AIza-test",
        model="gemini-omni-1.2-flash",
        client=fake_genai,
    )
    frame_png = _make_png((20, 30, 40))

    async def run_gemini() -> str:
        ref = await gemini_exec.upload_image(frame_png, "first_frame.png")
        wf = build_parameterized_workflow(
            "wf_i2v_video",
            image_path=ref,
            prompt="Slow orbit around ceramic dripper",
            camera_movement="orbit right",
        )
        return await gemini_exec.submit_and_wait(wf, timeout_seconds=30, persist=True, poll_interval=0)

    gemini_out = asyncio.run(run_gemini())
    assert gemini_out.startswith("/media/")
    assert fake_genai.poll_count == 1

    # 3. Kling API mocked HTTP + X-Idempotency-Key verification
    kling_seen: dict[str, Any] = {}

    def kling_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/videos/image2video":
            kling_seen["auth"] = request.headers.get("authorization")
            kling_seen["idem"] = request.headers.get("x-idempotency-key")
            kling_seen["body"] = json.loads(request.content.decode())
            return httpx.Response(200, json={"code": 0, "data": {"task_id": "kling_job_88"}})
        if request.method == "GET" and request.url.path == "/v1/videos/image2video/kling_job_88":
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "data": {
                        "task_id": "kling_job_88",
                        "task_status": "succeed",
                        "task_result": {"videos": [{"url": "https://cdn.kling.test/out.mp4"}]},
                    },
                },
            )
        return httpx.Response(404)

    async def run_kling() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(kling_handler)) as http:
            exec_k = CloudVideoExecutor(
                "kling_api",
                api_key="kling-secret-1",
                base_url="https://api.klingai.com",
                model="kling-v2-master",
                http=http,
            )
            ref = await exec_k.upload_image(frame_png, "frame.png")
            return await exec_k.submit_and_wait(
                {"prompt": "Hero dolly in", "first_frame": ref, "aspect_ratio": "9:16", "duration_sec": 5},
                persist=False,
                idempotency_key="idem-kling-001",
                poll_interval=0,
            )

    assert asyncio.run(run_kling()) == "https://cdn.kling.test/out.mp4"
    assert kling_seen["auth"] == "Bearer kling-secret-1"
    assert kling_seen["idem"] == "idem-kling-001"
    assert kling_seen["body"]["model_name"] == "kling-v2-master"
    assert kling_seen["body"]["aspect_ratio"] == "9:16"

    # 4. Seedance API mocked HTTP + X-Idempotency-Key verification
    seedance_seen: dict[str, Any] = {}

    def seedance_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/videos/generations":
            seedance_seen["idem"] = request.headers.get("x-idempotency-key")
            seedance_seen["body"] = json.loads(request.content.decode())
            return httpx.Response(200, json={"id": "sd_job_99", "status": "queued"})
        if request.method == "GET" and request.url.path == "/v1/videos/generations/sd_job_99":
            return httpx.Response(
                200,
                json={"id": "sd_job_99", "status": "succeeded", "video_url": "https://cdn.seedance.test/v.mp4"},
            )
        return httpx.Response(404)

    async def run_seedance() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(seedance_handler)) as http:
            exec_s = CloudVideoExecutor(
                "seedance_api",
                api_key="seedance-secret-1",
                base_url="https://api.seedance.test",
                model="seedance-2.0",
                http=http,
            )
            return await exec_s.submit_and_wait(
                {"prompt": "Macro steam rising", "aspect_ratio": "16:9", "duration_sec": 5},
                persist=False,
                idempotency_key="idem-seedance-002",
                poll_interval=0,
            )

    assert asyncio.run(run_seedance()) == "https://cdn.seedance.test/v.mp4"
    assert seedance_seen["idem"] == "idem-seedance-002"
    assert seedance_seen["body"]["model"] == "seedance-2.0"

    # 5. Factory routing for cloud video modes
    cfg_cloud = SimpleNamespace(
        comfyui_mode="nano_banana",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="kling_api",
        comfyui_video_serverless_url="",
        comfyui_video_api_key="",
        comfyui_serverless_url="",
        comfyui_api_key="",
        gemini_api_key="AIza-factory-key",
        nano_banana_model="gemini-nano-banana-3",
        gemini_video_model="gemini-omni-1.2-flash",
        kling_api_key="kling-factory-key",
        kling_api_base_url="https://api.klingai.com",
        kling_video_model="kling-v2-master",
        seedance_api_key="seedance-factory-key",
        seedance_api_base_url="https://api.seedance.test",
        seedance_video_model="seedance-2.0",
    )
    monkeypatch.setattr("app.services.comfy_client.settings", cfg_cloud)
    assert isinstance(get_render_executor("image"), NanoBananaImageExecutor)
    assert isinstance(get_render_executor("video"), CloudVideoExecutor)
    assert get_render_executor("video").provider == "kling_api"
    assert get_render_executor("video", override_mode="gemini_video").provider == "gemini_video"
    assert get_render_executor("video", override_mode="seedance_api").provider == "seedance_api"


def test_engine_config_persistence_and_health_zero_secret_leak(monkeypatch) -> None:
    from app import config

    config.get_settings.cache_clear()
    monkeypatch.setenv("VLM_PROVIDER", "local")
    monkeypatch.setenv("LOCAL_VLM_BASE_URL", "http://127.0.0.1:11434/v1")
    monkeypatch.setenv("LOCAL_VLM_MODEL", "qwen3-1.7b")
    monkeypatch.setenv("COMFYUI_MODE", "local")
    monkeypatch.setenv("COMFYUI_BASE_URL", "http://127.0.0.1:8188")
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-super-secret-gemini-987654")
    monkeypatch.setenv("KLING_API_KEY", "kling-super-secret-987654")
    monkeypatch.setenv("SEEDANCE_API_KEY", "seedance-super-secret-987654")
    monkeypatch.setenv("SEEDANCE_API_BASE_URL", "https://seedance.example.com")
    config.get_settings.cache_clear()

    doc = default_document()
    assert doc["engineConfig"]["default_video_model"] == "minimax-h3-i2v"
    assert doc["engineConfig"]["routing_policy"] == "local_batch"
    assert doc["engineConfig"]["nano_banana_model"] in ALLOWED_NANO_BANANA_MODELS

    # Verify upgrade helper populates additive fields on legacy workspaces
    legacy_ws = {"engineConfig": {"default_video_model": "comfy-video", "workflows": []}}
    _upgrade_builtin_workflow_metadata(legacy_ws, doc)
    assert legacy_ws["engineConfig"]["default_video_model"] == "minimax-h3-i2v"
    assert legacy_ws["engineConfig"]["routing_policy"] == "local_batch"
    assert legacy_ws["engineConfig"]["nano_banana_model"] == "gemini-nano-banana-3"

    saved_docs: list[dict[str, Any]] = []

    def fake_load() -> dict[str, Any]:
        return doc

    def fake_save(updated: dict[str, Any]) -> None:
        saved_docs.append(updated)

    async def fake_publish(_session: Any, payload: Any, status: int = 200) -> Any:
        from fastapi.responses import JSONResponse

        return JSONResponse(payload, status_code=status)

    monkeypatch.setattr("app.workbench.routes.load", fake_load)
    monkeypatch.setattr("app.workbench.routes.save", fake_save)
    monkeypatch.setattr("app.workbench.routes._publish", fake_publish)

    try:
        # Invalid routing policy -> 400
        bad_resp = asyncio.run(_update_engine_config({"routing_policy": "invalid_policy"}, None))  # type: ignore[arg-type]
        assert bad_resp.status_code == 400

        # Invalid nano banana model -> 400
        bad_nb = asyncio.run(_update_engine_config({"nano_banana_model": "unknown-model"}, None))  # type: ignore[arg-type]
        assert bad_nb.status_code == 400

        # Valid update persists in camelCase document["engineConfig"]
        ok_resp = asyncio.run(
            _update_engine_config(
                {
                    "routing_policy": "hybrid_draft_local_final_cloud",
                    "nano_banana_model": "gemini-nano-banana-2.1",
                    "cloud_video_provider": "kling_api",
                    "image_mode_preference": "nano_banana",
                },
                None,  # type: ignore[arg-type]
            )
        )
        assert ok_resp.status_code == 200
        assert len(saved_docs) == 1
        assert doc["engineConfig"]["routing_policy"] == "hybrid_draft_local_final_cloud"
        assert doc["engineConfig"]["nano_banana_model"] == "gemini-nano-banana-2.1"
        assert doc["engineConfig"]["cloud_video_provider"] == "kling_api"
        assert doc["engineConfig"]["cloud_video_model"] == "kling-v2-master"

        # GET /api/engine/config returns augmented routing + cost transparency
        cfg_resp = asyncio.run(get_engine_config())
        assert cfg_resp.status_code == 200
        cfg_body = json.loads(cfg_resp.body.decode())
        assert cfg_body["routing_policy"] == "hybrid_draft_local_final_cloud"
        assert cfg_body["effective_image_mode"] == "nano_banana"
        assert cfg_body["effective_video_mode"] == "kling_api"
        assert cfg_body["cost_transparency"]["billing_mode"] == "hybrid"

        # GET /api/engine/health shows Local First-Class + Cloud Engines & leaks ZERO secrets
        health_resp = asyncio.run(get_engine_health())
        assert health_resp.status_code == 200
        health_text = health_resp.body.decode()
        health_body = json.loads(health_text)
        assert health_body["local_first_class"]["local_vlm"]["active"] is True
        assert health_body["local_first_class"]["local_vlm"]["cost_tier"] == "local_free"
        assert health_body["local_first_class"]["local_comfyui"]["configured"] is True
        assert health_body["local_first_class"]["offline_preview"]["available"] is True
        assert health_body["cloud_engines"]["nano_banana"]["configured"] is True
        assert health_body["cloud_engines"]["kling_api"]["configured"] is True
        assert health_body["cloud_engines"]["seedance_api"]["configured"] is True
        assert "AIza-super-secret" not in health_text
        assert "kling-super-secret" not in health_text
        assert "seedance-super-secret" not in health_text

        # Runtime status backward-compatible superset with zero secret leak
        runtime = _build_engine_runtime_status()
        assert runtime["vlm"]["provider"] == "local"
        assert runtime["vlm"]["configured"] is True
        assert "AIza-super-secret" not in str(runtime)
        assert "kling-super-secret" not in str(runtime)

        # POST /api/engine/cloud/test zero-cost config probe for kling & seedance
        kling_probe = asyncio.run(probe_cloud_engine({"provider": "kling_api"}))
        assert kling_probe.status_code == 200
        kling_data = json.loads(kling_probe.body.decode())
        assert kling_data["ok"] is True
        assert "kling-super-secret" not in kling_probe.body.decode()

        seedance_probe = asyncio.run(probe_cloud_engine({"provider": "seedance_api"}))
        assert seedance_probe.status_code == 200
        assert json.loads(seedance_probe.body.decode())["ok"] is True

        # Invalid provider -> 400
        bad_probe = asyncio.run(probe_cloud_engine({"provider": "unknown_cloud"}))
        assert bad_probe.status_code == 400

        # Authz policy checks
        assert required_write_role("GET", "/api/engine/health") is None
        assert required_write_role("GET", "/api/engine/config") is None
        assert required_write_role("POST", "/api/engine/config") == "admin"
        assert required_write_role("PATCH", "/api/engine/config") == "admin"
        assert required_write_role("POST", "/api/engine/cloud/test") == "admin"
    finally:
        config.get_settings.cache_clear()


def test_engine_routes_registered_in_openapi() -> None:
    from app.main import app

    paths = app.openapi()["paths"]
    assert "/api/engine/config" in paths
    assert "get" in paths["/api/engine/config"]
    assert "patch" in paths["/api/engine/config"]
    assert "post" in paths["/api/engine/config"]
    assert "/api/engine/health" in paths
    assert "get" in paths["/api/engine/health"]
    assert "/api/engine/cloud/test" in paths
    assert "post" in paths["/api/engine/cloud/test"]
