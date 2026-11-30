import asyncio
from types import SimpleNamespace

from app import worker


def test_empty_qa_score_is_retried_once(monkeypatch):
    responses = iter(
        [
            SimpleNamespace(qa_score=None, qa_feedback=""),
            SimpleNamespace(qa_score=8.1, qa_feedback="second pass"),
        ]
    )
    calls = []

    async def evaluate(**kwargs):
        calls.append(kwargs)
        return next(responses)

    monkeypatch.setattr(worker, "evaluate_render_qa", evaluate)
    result = asyncio.run(
        worker._evaluate_render_qa_with_retry(
            source_image_url="/media/source.png",
            generated_image_url="/media/output.png",
            safe_area="left",
            marketplace_profile={},
            aspect_ratio="3:4",
        )
    )
    assert result.qa_score == 8.1
    assert len(calls) == 2


def test_scored_qa_is_not_retried(monkeypatch):
    calls = 0

    async def evaluate(**kwargs):
        nonlocal calls
        calls += 1
        return SimpleNamespace(qa_score=7.8, qa_feedback="ok")

    monkeypatch.setattr(worker, "evaluate_render_qa", evaluate)
    result = asyncio.run(
        worker._evaluate_render_qa_with_retry(
            source_image_url="/media/source.png",
            generated_image_url="/media/output.png",
            safe_area="left",
            marketplace_profile={},
            aspect_ratio="3:4",
        )
    )
    assert result.qa_score == 7.8
    assert calls == 1
