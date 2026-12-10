import asyncio
import base64
import json
import zipfile
from io import BytesIO

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError

from app.schemas import (
    CanvasEdgeTopology,
    CanvasNodeTopology,
    QACheckResult,
    TaskSpec,
)
from app.services.comfy_client import (
    ComfyUIClient,
    ServerlessComfyAdapter,
    build_parameterized_workflow,
    get_render_executor,
    parse_run_state,
    parse_submit_id,
)
from app.services.export_bundle import build_sku_archive, build_sku_archive_with_media
from app.services.preview import extract_cutout_png, render_preview_png, render_source_png
from app.services.qa_policy import (
    decide_after_qa,
    is_approved_video_source,
    project_status_after_render,
)
from app.services.storage import (
    join_public_url,
    load_binary_ref,
    persist_remote_asset,
    safe_filename,
)
from app.services.topology import build_default_canvas_topology
from app.services.translator import offline_translate
from app.services.vlm_planner import (
    _local_pixel_qa,
    _parse_local_qa_response,
    build_offline_visual_plan,
    build_openai_messages,
    _materialize_compatible_images,
)
from app.workbench.extras import (
    _upgrade_builtin_workflow_metadata,
    default_document,
)
from app.worker import WorkerSettings, _render_with_control, _stage_image
from scripts.seed_defaults import BRAND_SEEDS, LAYOUT_SEEDS


def test_seed_catalog_matches_playbook() -> None:
    assert [item["name"] for item in BRAND_SEEDS] == ["极简北欧家居风", "暗调金属科技风"]
    assert [item["name"] for item in LAYOUT_SEEDS] == [
        "左侧 40% 留白主图模板",
        "右侧 38% 留白场景图模板",
        "顶部 25% 留白微距细节图模板",
    ]
    ratios = [item["konva_schema"]["safe_area"]["ratio"] for item in LAYOUT_SEEDS]
    assert ratios == [0.40, 0.38, 0.25]
    for item in LAYOUT_SEEDS:
        title = item["konva_schema"]["title"]
        sub = item["konva_schema"]["subtitle"]
        assert title["fontSize"] >= 28
        assert title["fontWeight"] >= 600
        assert sub["align"] == "left"


def test_legacy_builtin_workflow_metadata_is_upgraded() -> None:
    base = default_document()
    workspace = {
        "engineConfig": {
            "default_vlm_model": "gemini-2.5-pro",
            "default_video_model": "comfy-video",
            "workflows": [
                {
                    "workflow_key": "wf_i2v_video",
                    "default_model": "wan2.1-i2v",
                    "steps": 30,
                    "cfg": 5,
                    "sampler_name": "uni_pc",
                    "width": 1280,
                    "height": 720,
                    "custom_json": None,
                }
            ],
        }
    }

    _upgrade_builtin_workflow_metadata(workspace, base)

    video = workspace["engineConfig"]["workflows"][0]
    assert video["default_model"] == "minimax_h3_fl2va_pruned_int8_convrot.safetensors"
    assert (video["width"], video["height"]) == (1024, 576)
    assert workspace["engineConfig"]["default_video_model"] == "minimax-h3-i2v"


def test_offline_plan_is_exact_matrix_and_text_free() -> None:
    plan = build_offline_visual_plan(
        "北欧陶瓷杯",
        ["精工品质 · 旗舰体验", "全场景长效耐用"],
        {"lighting_style": "soft daylight", "camera_lens": "50mm"},
    )
    counts = {"main": 0, "scene": 0, "detail": 0, "video": 0}
    for task in plan.tasks:
        counts[task.task_type] += 1
        assert '"' not in task.positive_prompt
        assert "'" not in task.positive_prompt
    assert counts == {"main": 1, "scene": 4, "detail": 3, "video": 2}
    assert sum(1 for task in plan.tasks if task.task_type != "video") == 8


def test_positive_prompt_rejects_copy_and_quotes() -> None:
    with pytest.raises(ValidationError):
        TaskSpec(
            task_type="main",
            title="主图",
            positive_prompt='poster with "SALE" text',
            safe_area="left",
            overlay_copy_title="标题",
            overlay_copy_sub="副标题",
        )
    with pytest.raises(ValidationError):
        TaskSpec(
            task_type="main",
            title="主图",
            positive_prompt="clean product logo on table",
            safe_area="left",
            overlay_copy_title="标题",
            overlay_copy_sub="副标题",
        )


def test_canvas_is_topology_only() -> None:
    render_ids = [f"render-{idx:02d}" for idx in range(10)]
    graph = build_default_canvas_topology("abcdefgh-1234", "brand-1", render_ids)
    assert len(graph["nodes"]) == 13
    assert len(graph["edges"]) == 22
    for node in graph["nodes"]:
        assert set(node) <= {"id", "type", "position", "ref_id"}
        assert "status" not in node
        assert "output_url" not in node
    with pytest.raises(ValidationError):
        CanvasNodeTopology.model_validate(
            {"id": "n", "type": "sourceNode", "position": {"x": 1, "y": 2}, "status": "COMPLETED"}
        )
    with pytest.raises(ValidationError):
        CanvasEdgeTopology(
            id="e",
            source="a",
            sourceHandle="image",
            target="b",
            targetHandle="brand",
        )


def test_workflow_bindings_are_injected_and_metadata_removed() -> None:
    main = build_parameterized_workflow(
        "wf_relight_main",
        image_path="hero.png",
        prompt="ceramic cup on the right",
        negative_prompt="blur",
        seed=7,
    )
    assert "_meta_bindings" not in main
    assert main["2"]["inputs"]["image"] == "hero.png"
    assert main["4"]["inputs"]["text"] == "ceramic cup on the right"
    assert main["5"]["inputs"]["text"] == "blur"
    assert main["7"]["inputs"]["seed"] == 7

    scene = build_parameterized_workflow(
        "wf_scene_style",
        image_path="cut.png",
        prompt="desk scene",
        seed=3,
        moodboard_path="mood.png",
    )
    assert scene["2"]["inputs"]["image"] == "mood.png"
    scene_without_moodboard = build_parameterized_workflow(
        "wf_scene_style",
        image_path="cut.png",
        prompt="desk scene",
        seed=3,
        moodboard_path="",
    )
    assert scene_without_moodboard["2"]["inputs"]["image"] == "cut.png"

    video = build_parameterized_workflow(
        "wf_i2v_video",
        image_path="frame.png",
        prompt="orbit",
        negative_prompt="flicker",
        seed=9,
        camera_movement="slow dolly-in",
    )
    assert video["5"]["inputs"]["image"] == "frame.png"
    assert video["11"]["inputs"]["prompt"] == "orbit\nCamera movement: slow dolly-in"
    assert video["6"]["class_type"] == "ResizeAndPadImage"
    assert video["10"]["inputs"]["noise_seed"] == 9
    assert video["11"]["class_type"] == "MiniMaxH3ImageToVideo"
    assert video["17"]["class_type"] == "SaveVideo"
    with pytest.raises(FileNotFoundError):
        build_parameterized_workflow("wf_missing", image_path="a.png", prompt="b")


def test_serverless_payload_parsers() -> None:
    assert parse_submit_id({"run_id": "cd_1"}) == "cd_1"
    assert parse_submit_id({"code": 0, "data": {"taskId": "rh_123"}}) == "rh_123"
    state = parse_run_state(
        {"code": 0, "data": {"taskStatus": "SUCCESS", "results": [{"url": "https://cdn.example/a.png"}]}}
    )
    assert state.phase == "done"
    assert state.output_url == "https://cdn.example/a.png"
    pending = parse_run_state({"status": "running"})
    assert pending.phase == "pending"
    failed = parse_run_state({"status": "failed", "error": "oom"})
    assert failed.phase == "failed"


def test_qa_score_is_sum_of_three_dimensions() -> None:
    qa = QACheckResult(
        geometry_fidelity=3.6,
        lighting_blend=2.7,
        safe_area_cleanliness=2.5,
        qa_feedback="ok",
        qa_score=1,
    )
    assert qa.qa_score == 8.8
    assert decide_after_qa(8.8, 0, pass_score=7.5, max_retries=2) == "completed"
    assert decide_after_qa(7.5, 0, pass_score=7.5, max_retries=2) == "completed"
    assert decide_after_qa(7.49, 0, pass_score=7.5, max_retries=2) == "retry"
    assert decide_after_qa(7.49, 1, pass_score=7.5, max_retries=2) == "retry"
    assert decide_after_qa(7.49, 2, pass_score=7.5, max_retries=2) == "failed"
    assert project_status_after_render(active=True, paused=True) is None
    assert project_status_after_render(active=False, paused=True) == "AWAITING_VIDEO"
    assert project_status_after_render(active=False, paused=False) == "COMPLETED"


def test_local_pixel_qa_uses_actual_images() -> None:
    png = render_source_png()
    encoded = "data:image/png;base64," + base64.b64encode(png).decode()
    blank = Image.new("RGB", (512, 512), "white")
    buffer = BytesIO()
    blank.save(buffer, format="PNG")
    blank_encoded = "data:image/png;base64," + base64.b64encode(
        buffer.getvalue()
    ).decode()

    matching = asyncio.run(_local_pixel_qa(encoded, encoded, "left"))
    empty = asyncio.run(_local_pixel_qa(encoded, blank_encoded, "left"))
    wrong_ratio = asyncio.run(_local_pixel_qa(encoded, encoded, "left", "3:4"))

    assert matching.geometry_fidelity > empty.geometry_fidelity
    assert wrong_ratio.geometry_fidelity <= 2.5
    assert "本地像素质检" in matching.qa_feedback


def test_local_visual_qa_parser_accepts_fenced_mixed_case_json() -> None:
    result = _parse_local_qa_response(
        '```json\n{"geometry_fidelity":4,"lighting_BLEND":2,'
        '"safe_area_cleanliness":3,"product_identity":"same","qa_feedback":"结构和留白良好"}\n```'
    )

    assert result.geometry_fidelity == 4
    assert result.lighting_blend == 2
    assert result.safe_area_cleanliness == 3
    assert result.qa_score == 9


def test_video_source_must_be_same_sku_completed_and_qualified() -> None:
    valid = {
        "task_sku_id": "sku-1",
        "request_sku_id": "sku-1",
        "task_type": "scene",
        "status": "COMPLETED",
        "qa_score": 7.5,
        "output_url": "https://cdn.example/frame.png",
        "pass_score": 7.5,
    }
    assert is_approved_video_source(**valid)
    assert not is_approved_video_source(**{**valid, "qa_score": None})
    assert is_approved_video_source(**{**valid, "qa_score": None}, allow_unscored_preview=True)
    assert not is_approved_video_source(**{**valid, "task_sku_id": "sku-2"})
    assert not is_approved_video_source(**{**valid, "task_type": "detail"})
    assert not is_approved_video_source(**{**valid, "status": "FAILED"})
    assert not is_approved_video_source(**{**valid, "qa_score": 7.49})
    assert not is_approved_video_source(**{**valid, "output_url": None})


def test_translate_export_and_filenames() -> None:
    assert offline_translate("高点击首屏主图", "en") == "High-CTR hero image"
    assert offline_translate("高点击首屏主图", "ja") == "高クリック率のメインビジュアル"
    assert offline_translate("高点击首屏主图", "ja") != offline_translate("高点击首屏主图", "de")
    assert offline_translate("未知文案", "en") == "未知文案"
    assert safe_filename(r"..\..\secret.png") == "secret.png"
    assert safe_filename("a b.png") == "a_b.png"
    assert join_public_url("http://localhost:9000/ecom-assets/", "/renders/a.png") == (
        "http://localhost:9000/ecom-assets/renders/a.png"
    )
    blob = build_sku_archive(
        "CUP-1",
        "陶瓷杯",
        [
            {
                "slot_index": 0,
                "task_type": "main",
                "status": "COMPLETED",
                "output_url": "http://example/a.png",
                "qa_score": 8.8,
                "prompt_payload": {"overlay_copy_title": "主标题", "overlay_copy_sub": "副标题"},
            }
        ],
    )
    with zipfile.ZipFile(BytesIO(blob)) as archive:
        names = set(archive.namelist())
        assert "manifest.json" in names
        assert "copy/main_00.txt" in names
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["sku_code"] == "CUP-1"
        assert manifest["tasks"][0]["overlay_copy_title"] == "主标题"


def test_media_export_bundle_contains_actual_assets() -> None:
    png = (
        "data:image/png;base64,"
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8"
        "/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=="
    )
    blob = asyncio.run(
        build_sku_archive_with_media(
            "CUP-1",
            "陶瓷杯",
            [
                {
                    "slot_index": 0,
                    "task_type": "main",
                    "status": "COMPLETED",
                    "output_url": png,
                    "qa_score": 8.8,
                    "prompt_payload": {
                        "overlay_copy_title": "主标题",
                        "overlay_copy_sub": "副标题",
                    },
                }
            ],
            source_images=[png],
        )
    )
    with zipfile.ZipFile(BytesIO(blob)) as archive:
        media = [name for name in archive.namelist() if name.startswith("media/")]
        sources = [name for name in archive.namelist() if name.startswith("source/")]
        assert len(media) == 1
        assert len(sources) == 1
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["tasks"][0]["archive_path"] == media[0]
        assert manifest["sources"][0]["archive_path"] == sources[0]


def test_layout_preview_is_a_png_without_relying_on_comfy() -> None:
    png = render_preview_png("ceramic cup on the right third")
    assert png.startswith(b"\x89PNG")
    assert len(png) > 1000
    source = render_source_png()
    assert source.startswith(b"\x89PNG")
    cutout = Image.open(BytesIO(extract_cutout_png(source)))
    assert cutout.mode == "RGBA"
    assert cutout.getpixel((0, 0))[3] == 0
    assert cutout.getpixel((cutout.width // 2, cutout.height // 2))[3] == 255


def test_openai_message_includes_http_images() -> None:
    messages = build_openai_messages(
        "sys",
        "look",
        ["https://cdn.example/a.png", "data:image/png;base64,abc", "note.txt"],
    )
    content = messages[1]["content"]
    assert content[0]["type"] == "text"
    assert content[1]["image_url"]["url"] == "https://cdn.example/a.png"
    assert content[2]["image_url"]["url"] == "data:image/png;base64,abc"
    assert len(content) == 3


def test_local_media_binary_ref_is_readable(monkeypatch, tmp_path) -> None:
    (tmp_path / "source.png").write_bytes(b"\x89PNG-local")
    monkeypatch.setattr("app.services.storage.MEDIA_ROOT", tmp_path)

    loaded = asyncio.run(load_binary_ref("/media/source.png"))

    assert loaded == (b"\x89PNG-local", "image/png", "source.png")


def test_local_media_is_inlined_for_openai_compatible_vision(
    monkeypatch, tmp_path
) -> None:
    (tmp_path / "source.png").write_bytes(b"\x89PNG\r\n\x1a\npayload")
    monkeypatch.setattr("app.services.storage.MEDIA_ROOT", tmp_path)

    urls = asyncio.run(_materialize_compatible_images(["/media/source.png"]))

    assert len(urls) == 1
    assert urls[0].startswith("data:image/png;base64,")


def test_persisted_comfy_view_gets_image_extension(monkeypatch, tmp_path) -> None:
    async def fake_loaded(_url: str, *, max_bytes: int):
        assert max_bytes == 80_000_000
        return b"\x89PNG\r\n\x1a\npayload", "image/png", "view"

    monkeypatch.setattr("app.services.storage.load_binary_ref", fake_loaded)
    monkeypatch.setattr("app.services.storage.object_storage_reachable", lambda: False)
    monkeypatch.setattr("app.services.storage.MEDIA_ROOT", tmp_path)

    url = asyncio.run(persist_remote_asset("http://comfy/view?filename=a.png"))

    assert url.startswith("/media/")
    assert url.endswith(".png")
    assert (tmp_path / url.rsplit("/", 1)[-1]).is_file()


def test_local_media_is_staged_to_comfy_input(monkeypatch) -> None:
    class UploadRecorder:
        def __init__(self) -> None:
            self.uploaded: tuple[bytes, str] | None = None

        async def upload_image(self, content: bytes, filename: str) -> str:
            self.uploaded = (content, filename)
            return filename

    async def local_bytes(_url: str) -> bytes:
        return b"\x89PNG-local"

    monkeypatch.setattr("app.worker.load_media_bytes", local_bytes)
    comfy = UploadRecorder()

    staged = asyncio.run(_stage_image(comfy, "/media/source-123.png"))

    assert staged == "source-123.png"
    assert comfy.uploaded == (b"\x89PNG-local", "source-123.png")


def test_worker_propagates_task_timeout_to_comfy() -> None:
    class TimeoutRecorder:
        timeout_seconds = 0

        async def submit_and_wait(
            self,
            _workflow: dict,
            timeout_seconds: int = 180,
        ) -> str:
            self.timeout_seconds = timeout_seconds
            return "https://example.test/video.mp4"

    comfy = TimeoutRecorder()
    output, status = asyncio.run(
        _render_with_control(comfy, {"1": {}}, "task-1", timeout_seconds=1800)
    )

    assert output == "https://example.test/video.mp4"
    assert status is None
    assert comfy.timeout_seconds == 1800
    assert WorkerSettings.job_timeout > 1800


def test_local_upload_and_serverless_run() -> None:
    def upload_handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/upload/image"
        return httpx.Response(200, json={"name": "cutout.png", "subfolder": "input"})

    def run_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/api/run":
            body = json.loads(request.content.decode())
            assert "workflow" in body
            assert body["apiKey"] == "secret"
            return httpx.Response(200, json={"run_id": "cd_1"})
        if request.url.path == "/api/run/cd_1":
            return httpx.Response(
                200,
                json={"status": "success", "outputs": [{"url": "https://cdn.example/b.png"}]},
            )
        return httpx.Response(404)

    async def scenario() -> tuple[str, str]:
        upload_client = httpx.AsyncClient(transport=httpx.MockTransport(upload_handler))
        run_client = httpx.AsyncClient(transport=httpx.MockTransport(run_handler))
        try:
            local = ComfyUIClient("http://comfy.local", http=upload_client)
            remote = ServerlessComfyAdapter("http://serverless.local", "secret", http=run_client)
            uploaded = await local.upload_image(b"\x89PNG", "a.png")
            output = await remote.submit_and_wait({"10": {}}, persist=False, poll_interval=0)
            return uploaded, output
        finally:
            await upload_client.aclose()
            await run_client.aclose()

    uploaded, output = asyncio.run(scenario())
    assert uploaded == "input/cutout.png"
    assert output == "https://cdn.example/b.png"


def test_worker_records_serverless_submission_before_send(monkeypatch) -> None:
    steps = []

    class Dispatch:
        client_id = "sample-request-id"

        def __init__(self, task_id, generation):
            assert (task_id, generation) == ("serverless-task", 3)

        async def begin(self, origin):
            assert "serverless.local" in origin and "secret" not in origin
            steps.append("intent")
            return True

        async def accepted(self, run_id):
            steps.append(("receipt", run_id))

        async def clear(self):
            steps.append("terminal")

    def respond(request):
        if request.method == "POST":
            steps.append("send")
            return httpx.Response(200, json={"run_id": "serverless_run_1"})
        steps.append("poll")
        return httpx.Response(200, json={"status": "completed", "output_url": "https://cdn.example/result.png"})

    async def persist(url, _persist):
        return url

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
            remote = ServerlessComfyAdapter("https://serverless.local", "secret", http=http)
            return await _render_with_control(remote, {"10": {}}, "serverless-task", expected_generation=3)

    monkeypatch.setattr("app.worker.ComfyDispatch", Dispatch)
    monkeypatch.setattr("app.services.comfy_client._maybe_persist", persist)
    assert asyncio.run(run()) == ("https://cdn.example/result.png", None)
    assert steps == ["intent", "send", ("receipt", "serverless_run_1"), "poll", "terminal"]


@pytest.mark.parametrize(("payload", "error"), [
    ({"run_id": "run-1", "request_id": "sent-request", "status": "cancelled"}, None),
    ({"run_id": "run-1", "request_id": "sent-request", "status": "completed"}, None),
    ({"run_id": "run-1", "status": "cancelled"}, "原请求编号"),
    ({"run_id": "run-1", "request_id": "another-request", "status": "cancelled"}, "原请求编号"),
    ({"request_id": "sent-request", "status": "cancelled"}, "远端任务号"),
    ({"run_id": "run-2", "request_id": "sent-request", "status": "cancelled"}, "远端任务号"),
    ({"run_id": "run-1", "request_id": "sent-request", "status": "running"}, "结束"),
    ({"run_id": "run-1", "request_id": "sent-request", "status": "error"}, "结束"),
    ({"run_id": "run-1", "request_id": "sent-request", "outputs": [{"url": "https://fixture.local/a"}]}, "结束"),
])
def test_serverless_manual_receipt_requires_original_request_and_terminal_run(payload, error) -> None:
    calls = []

    def gateway(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path))
        return httpx.Response(200, json=payload)

    async def verify() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(gateway)) as http:
            await ServerlessComfyAdapter("https://serverless.local", http=http).verify_terminal_receipt(
                "run-1", "sent-request",
            )

    if error:
        with pytest.raises(ValueError, match=error):
            asyncio.run(verify())
    else:
        asyncio.run(verify())
    assert calls == [("GET", "/api/run/run-1")]


def test_video_executor_requires_serverless_configuration(monkeypatch) -> None:
    settings = __import__("types").SimpleNamespace(
        comfyui_mode="local",
        comfyui_base_url="http://127.0.0.1:8188",
        comfyui_video_mode="serverless",
        comfyui_video_serverless_url="",
        comfyui_video_api_key="",
        comfyui_serverless_url="",
        comfyui_api_key="",
    )
    monkeypatch.setattr("app.services.comfy_client.settings", settings)

    assert isinstance(get_render_executor("image"), ComfyUIClient)
    with pytest.raises(RuntimeError, match="视频渲染服务器尚未配置"):
        get_render_executor("video")


def test_local_comfy_execution_error_fails_immediately() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/prompt":
            return httpx.Response(200, json={"prompt_id": "failed-1"})
        if request.url.path == "/history/failed-1":
            return httpx.Response(
                200,
                json={
                    "failed-1": {
                        "outputs": {},
                        "status": {
                            "status_str": "error",
                            "completed": False,
                            "messages": [
                                [
                                    "execution_error",
                                    {
                                        "exception_message": "Unsupported image",
                                    },
                                ]
                            ],
                        },
                    }
                },
            )
        return httpx.Response(404)

    async def scenario() -> None:
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        try:
            comfy = ComfyUIClient("http://comfy.local", http=client)
            with pytest.raises(RuntimeError, match="Unsupported image"):
                await comfy.submit_and_wait({"1": {}}, persist=False)
        finally:
            await client.aclose()

    asyncio.run(scenario())


def test_create_skus_route_accepts_json_body() -> None:
    from app.main import app

    operation = app.openapi()["paths"]["/api/skus/batch"]["post"]
    assert "requestBody" in operation
    assert "application/json" in operation["requestBody"]["content"]
