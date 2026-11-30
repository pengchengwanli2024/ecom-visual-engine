import asyncio
from datetime import timedelta

from app.models import RenderTask, utc_now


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
        async def submit_and_wait(self, workflow, timeout_seconds=180):
            await asyncio.sleep(10)
            return "https://cdn.example/should-not-win.png"

    monkeypatch.setattr(worker, "AsyncSessionLocal", FakeSessionContext)
    monkeypatch.setattr(worker, "RENDER_CONTROL_POLL_SECONDS", 0.01)
    output_url, control_status = asyncio.run(
        worker._render_with_control(SlowExecutor(), {}, task.id)
    )

    assert output_url is None
    assert control_status == "TIMED_OUT"
    assert task.status == "TIMED_OUT"
    assert task.finished_at is not None
    assert "超过" in task.qa_feedback
