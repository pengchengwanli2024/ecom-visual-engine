"""Preserve retired task outputs and their evidence in the SKU archive."""

from app.models import RenderTask, SkuArtifact, SkuProject
from app.services.video_evidence import public_video_approval

RENDER_HISTORY_ARTIFACT = "render_history"


def retired_render_artifact(task: RenderTask, sku: SkuProject, reason: str) -> SkuArtifact | None:
    if not task.output_url:
        return None
    payload = task.prompt_payload or {}
    image_check, video_check = task.image_check or {}, task.video_check or {}
    review = task.media_review or {}
    technical_sha = video_check.get("content_sha256") or image_check.get("output_sha256")
    review_sha = review.get("output_sha256")
    return SkuArtifact(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type=RENDER_HISTORY_ARTIFACT,
        url=task.output_url,
        label=str(payload.get("title") or task.task_type)[:200],
        media_review=task.media_review if not technical_sha or technical_sha == review_sha else None,
        meta_json={
            "reason": reason,
            "task_id": task.id,
            "node_id": task.node_id,
            "task_type": task.task_type,
            "slot_index": task.slot_index,
            "status": task.status,
            "workflow_key": task.workflow_key,
            "workflow_run_id": (task.queued_inputs_json or {}).get("run_id"),
            "input_sha256": (task.queued_inputs_json or {}).get("input_sha256"),
            "media_sha256": technical_sha or review_sha,
            "video_check": task.video_check,
            "image_check": task.image_check,
            "video_approval": public_video_approval(task.video_approval),
            "qa_score": task.qa_score,
            "qa_feedback": task.qa_feedback,
            "task_finished_at": task.finished_at.isoformat() if task.finished_at else None,
        },
    )
