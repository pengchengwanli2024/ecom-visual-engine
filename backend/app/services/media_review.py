"""Byte-bound human review for render results and archived derivatives."""

from __future__ import annotations

import hashlib
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator

from app.config import get_settings
from app.services.storage import load_binary_ref, managed_object_key, workspace_object_prefix
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID

Sha256 = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]
REFINED_PNG_ARTIFACT = "refined_png"


class MediaReviewDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["APPROVED", "REJECTED"]
    source_sha256: Sha256
    output_sha256: Sha256
    previous_review_id: str | None = None
    note: Note = ""

    @model_validator(mode="after")
    def require_rejection_reason(self):
        if self.decision == "REJECTED" and not self.note:
            raise ValueError("请填写退回原因")
        return self


def digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def managed_media_identity(url: str, workspace_id: str) -> str | None:
    if url.startswith("/media/"):
        return url if "?" not in url and "#" not in url else None
    key = managed_object_key(url)
    if key and key.startswith(workspace_object_prefix(workspace_id)):
        return key
    # Existing local Compose installs use flat S3 keys for the default workspace.
    if (
        key and workspace_id == DEFAULT_WORKSPACE_ID and key.startswith(("uploads/", "renders/"))
        and get_settings().app_env.strip().lower() != "production"
    ):
        return key
    return None


async def reference_sha256(source_ref: str, workspace_id: str, *, raise_on_unavailable: bool = False) -> str | None:
    if not managed_media_identity(source_ref, workspace_id):
        return None
    media = await load_binary_ref(source_ref, max_bytes=20_000_000, raise_on_unavailable=raise_on_unavailable)
    if not media or not media[0] or not media[1].startswith("image/"):
        return None
    return digest(media[0])


def technical_output_sha256(
    task_type: str, status: str, image_check: dict | None, video_check: dict | None,
    source_sha256: str | None,
) -> str | None:
    if status != "COMPLETED" or not source_sha256:
        return None
    if task_type == "video":
        return video_check.get("content_sha256") if video_check and video_check.get("status") == "DECODED" else None
    if (
        image_check and image_check.get("status") == "PASSED"
        and image_check.get("method") == "vision"
        and image_check.get("identity") == "same" and image_check.get("ratio_matches") is True
        and image_check.get("source_sha256") == source_sha256
    ):
        return image_check.get("output_sha256")
    return None


def video_media_submitter(video_check: dict | None) -> str | None:
    if video_check and video_check.get("origin") == "external_upload":
        return video_check.get("uploaded_by")
    return None


def artifact_media_submitter(artifact_type: str | None, metadata: dict | None) -> str | None:
    if metadata and artifact_type in {"external_image", "external_video", "product_composite", REFINED_PNG_ARTIFACT}:
        return metadata.get("submitted_by")
    return None


def effective_media_review(review: dict | None, submitted_by: str | None) -> dict | None:
    if (
        submitted_by and review and review.get("status") == "APPROVED"
        and review.get("reviewed_by") == submitted_by
    ):
        return None
    return review


def approved_media(
    review: dict[str, Any] | None, *, source_sha256: str | None, output_sha256: str | None,
    submitted_by: str | None = None,
) -> bool:
    review = effective_media_review(review, submitted_by)
    return bool(
        review and review.get("status") == "APPROVED" and review.get("id")
        and review.get("reviewed_by") and review.get("reviewed_at")
        and source_sha256 and review.get("source_sha256") == source_sha256
        and output_sha256 and review.get("output_sha256") == output_sha256
    )
