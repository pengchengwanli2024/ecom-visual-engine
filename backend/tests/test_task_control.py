import asyncio
from datetime import timedelta
from uuid import uuid4

import httpx
import pytest

from app.models import RenderTask, utc_now
from app.services.comfy_client import ComfyUIClient
from app.workbench.service import (
    WorkbenchError, prepare_approved_video, prepare_individual_enqueue, validate_video_plan, video_task_settings,
)


def test_approved_video_and_retry_keep_workflow_parameters_instead_of_live_draft() -> None:
    snapshot = {
        "run_id": "current-run", "product_source_sha256": "approved-photo",
        "prompt_payload": {"aspect_ratio": "9:16", "video_duration": "8s"},
    }
    draft = {"aspect_ratio": "16:9", "video_duration": "10s"}
    task = RenderTask(
        id="video", task_type="video", status="PAUSED_FOR_APPROVAL",
        queued_inputs_json=snapshot, prompt_payload=draft, queue_generation=0,
    )
    with pytest.raises(WorkbenchError, match="版本已更新"):
        validate_video_plan(task, {"video": "old-run"})
    validate_video_plan(task, {"video": "current-run"})
    with pytest.raises(WorkbenchError, match="未绑定"):
        prepare_approved_video(task, {"product_source_sha256": "other-photo"}, {})
    approval = {"product_source_sha256": "approved-photo", "source_sha256": "approved-frame"}
    prepare_approved_video(task, approval, {})
    assert task.status == "PENDING"
    assert task.queue_generation == 1
    assert video_task_settings(task, {}) == snapshot["prompt_payload"]
    assert task.prompt_payload == draft
    assert task.queued_inputs_json == snapshot
    task.status = "FAILED"
    prepare_individual_enqueue(task, reset=True)
    assert task.queue_generation == 2
    assert task.queued_inputs_json == snapshot
    assert task.video_approval == approval


def test_render_control_times_out_and_marks_task(monkeypatch) -> None:
    from app import worker

    task = RenderTask(
        id="task-timeout",
        sku_id="sku-timeout",
        node_id="render-timeout",
        task_type="scene",
        workflow_key="wf_scene_style",
        prompt_payload={},
        status="RENDERING",
        timeout_seconds=1,
        started_at=utc_now() - timedelta(seconds=2),
    )

    class FakeSession:
        async def get(self, model, key):
            return task if model is RenderTask and key == task.id else None

        async def commit(self):
            return None

    class FakeSessionContext:
        async def __aenter__(self):
            return FakeSession()

        async def __aexit__(self, exc_type, exc, traceback):
            return False

    class SlowExecutor:
        released = False

        async def submit_and_wait(self, workflow, timeout_seconds=180):
            try:
                await asyncio.sleep(10)
            finally:
                await asyncio.sleep(0)
                self.released = True

    monkeypatch.setattr(worker, "AsyncSessionLocal", FakeSessionContext)
    monkeypatch.setattr(worker, "RENDER_CONTROL_POLL_SECONDS", 0.01)
    async def scenario():
        executor = SlowExecutor()
        result = await worker._render_with_control(executor, {}, task.id)
        assert executor.released
        return result

    output_url, control_status = asyncio.run(scenario())

    assert output_url is None
    assert control_status == "TIMED_OUT"
    assert task.status == "TIMED_OUT"
    assert task.finished_at is not None
    assert "超过" in task.qa_feedback


@pytest.mark.parametrize("cancel_stage", ["submission", "polling", "deadline", "unsupported"])
def test_comfy_cancellation_addresses_only_the_accepted_job(cancel_stage) -> None:
    async def scenario():
        prompt_id = str(uuid4())
        accepting = asyncio.Event()
        release_receipt = asyncio.Event()
        polling = asyncio.Event()
        received = []

        async def handle(request):
            method, path = request.method, request.url.path
            received.append((method, path))
            if (method, path) == ("POST", "/prompt"):
                accepting.set()
                if cancel_stage == "submission":
                    await release_receipt.wait()
                return httpx.Response(200, json={"prompt_id": prompt_id})
            if (method, path) == ("GET", f"/history/{prompt_id}"):
                polling.set()
                if cancel_stage != "deadline":
                    await asyncio.Future()
                return httpx.Response(200, json={})
            assert (method, path) == ("POST", f"/api/jobs/{prompt_id}/cancel")
            if cancel_stage == "unsupported":
                return httpx.Response(404)
            return httpx.Response(200, json={"cancelled": True})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            comfy = ComfyUIClient("http://comfy.local", http=http)
            if cancel_stage == "deadline":
                with pytest.raises(TimeoutError, match="ComfyUI 任务超时"):
                    await comfy.submit_and_wait({}, timeout_seconds=0)
            else:
                render = asyncio.create_task(comfy.submit_and_wait({}))
                ready = accepting if cancel_stage == "submission" else polling
                await asyncio.wait_for(ready.wait(), timeout=2)
                render.cancel()
                await asyncio.sleep(0)
                release_receipt.set()
                with pytest.raises(asyncio.CancelledError):
                    await render

        assert [path for method, path in received if method == "POST"] == [
            "/prompt", f"/api/jobs/{prompt_id}/cancel",
        ]

    asyncio.run(scenario())


@pytest.mark.parametrize("receipt", ["known", "queue_match", "missing", "finished"])
def test_comfy_recovery_clears_only_a_verified_dispatch(receipt) -> None:
    class Dispatch:
        task_id = "render-task"
        client_id = str(uuid4())
        cleared = False
        observed = None

        async def accepted(self, prompt_id):
            self.observed = prompt_id

        async def clear(self):
            self.cleared = True

    async def scenario():
        dispatch = Dispatch()
        target_id, unrelated_id = str(uuid4()), str(uuid4())
        just_cancelled = False

        async def handle(request):
            nonlocal just_cancelled
            if request.url.path == "/queue":
                pending = [[0, unrelated_id, {}, {"client_id": str(uuid4())}]]
                if receipt == "queue_match" and not just_cancelled:
                    pending.append([1, target_id, {}, {"client_id": dispatch.client_id}])
                return httpx.Response(200, json={"queue_running": [], "queue_pending": pending})
            if request.method == "GET":
                assert request.url.path == f"/history/{dispatch.client_id}"
                history = {dispatch.client_id: {"status": {"completed": True}}} if receipt == "finished" else {}
                return httpx.Response(200, json=history)
            assert receipt == "queue_match" and dispatch.observed == target_id
            assert request.url.path == f"/api/jobs/{target_id}/cancel"
            just_cancelled = True
            return httpx.Response(200, json={"cancelled": True})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            client = ComfyUIClient("http://comfy.local", http=http)
            await client.reconcile_dispatch(dispatch, target_id if receipt == "known" else None)
        assert dispatch.cleared is (receipt != "missing")
        assert just_cancelled is (receipt == "queue_match")

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("status", "matching_request", "expected"),
    [
        ({"status_str": "success", "completed": True}, True, "success"),
        ({"status_str": "error", "completed": False}, True, "error"),
        ({"status_str": "success", "completed": True}, False, None),
        ({"status_str": "running", "completed": False}, True, None),
        (None, True, None),
    ],
)
def test_restored_comfy_receipt_reads_only_matching_terminal_history(status, matching_request, expected):
    from app.services.comfy_client import RenderReceiptError

    async def scenario():
        request_id, prompt_id = str(uuid4()), str(uuid4())

        def handle(request):
            assert request.method == "GET"
            assert request.url.path == f"/history/{prompt_id}"
            stored_request = request_id if matching_request else str(uuid4())
            return httpx.Response(200, json={
                prompt_id: {
                    "prompt": [1, prompt_id, {}, {"client_id": stored_request}],
                    "status": status,
                },
            } if status else {})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            client = ComfyUIClient("http://comfy.local", http=http)
            if expected is None:
                with pytest.raises(RenderReceiptError):
                    await client.verify_terminal_receipt(prompt_id, request_id)
            else:
                assert await client.verify_terminal_receipt(prompt_id, request_id) == expected

    asyncio.run(scenario())
