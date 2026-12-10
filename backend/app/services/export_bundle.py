import hashlib
import io
import json
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.services import product_composite
from app.services.delivery_profiles import (
    DELIVERY_PROFILES,
    DeliveryMediaMismatch,
    DeliveryProfileId,
    verify_delivery_media,
)
from app.services.media_review import (
    REFINED_PNG_ARTIFACT,
    approved_media,
    artifact_media_submitter,
    managed_media_identity,
    reference_sha256,
    technical_output_sha256,
    video_media_submitter,
)
from app.services.render_history import RENDER_HISTORY_ARTIFACT
from app.services.storage import load_binary_ref, load_media_bytes, safe_filename
from app.services.video_evidence import (
    FRAME_REJECTED, VIDEO_FRAME_ARTIFACT_TYPES, VideoEvidenceError, read_artifact_frame, video_frame_rejected,
)


class NoApprovedMedia(ValueError):
    """No current reviewed media is available for delivery."""


@dataclass(frozen=True)
class DeliveryProject:
    sku_id: str
    created_at: datetime
    canvas_version: int


def build_sku_archive(sku_code: str, product_name: str, tasks: list[dict[str, Any]]) -> bytes:
    """打包卖点文案与结果清单。图片 URL 写入 manifest，避免把用户路径写进压缩包。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        manifest_tasks: list[dict[str, Any]] = []
        for task in tasks:
            payload = task.get("prompt_payload") or {}
            slot = int(task.get("slot_index") or 0)
            task_type = str(task.get("task_type") or "task")
            title = str(payload.get("overlay_copy_title") or "")
            sub = str(payload.get("overlay_copy_sub") or "")
            manifest_tasks.append(
                {
                    "slot_index": slot,
                    "task_type": task_type,
                    "status": task.get("status"),
                    "output_url": task.get("output_url"),
                    "qa_score": task.get("qa_score"),
                    "overlay_copy_title": title,
                    "overlay_copy_sub": sub,
                }
            )
            archive.writestr(f"copy/{task_type}_{slot:02d}.txt", f"{title}\n{sub}\n")
        manifest = {
            "sku_code": sku_code,
            "product_name": product_name,
            "tasks": manifest_tasks,
        }
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return buf.getvalue()


async def build_sku_archive_with_media(
    sku_code: str,
    product_name: str,
    tasks: list[dict[str, Any]],
    *,
    source_images: list[str] | None = None,
    competitor_images: list[str] | None = None,
    artifacts: list[dict[str, Any]] | None = None,
    delivery_workspace: str | None = None,
    delivery_profile_id: DeliveryProfileId | None = None,
    delivery_project: DeliveryProject | None = None,
) -> bytes:
    """Create an internal review archive or a formal delivery of reviewed bytes."""
    delivery = delivery_workspace is not None
    if delivery_profile_id and not delivery:
        raise ValueError("交付规格只能用于正式交付包")
    profile = DELIVERY_PROFILES[delivery_profile_id] if delivery_profile_id else None
    source_hash = None
    if delivery and source_images:
        source_hash = await reference_sha256(source_images[0], delivery_workspace, raise_on_unavailable=True)
    if delivery and not source_hash:
        raise NoApprovedMedia("当前货源原图不可核验，无法导出正式交付包")
    buf = io.BytesIO()
    included_media = 0
    scene_reviews = {task["task_id"]: task.get("media_review") for task in tasks
                     if task.get("task_type") == "scene" and task.get("task_id")}
    frame_artifacts = {row["id"]: row for row in artifacts or []
                       if row.get("artifact_type") in VIDEO_FRAME_ARTIFACT_TYPES and row.get("id")}
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        manifest_tasks: list[dict[str, Any]] = []
        for task in tasks:
            payload = task.get("prompt_payload") or {}
            slot = int(task.get("slot_index") or 0)
            task_type = str(task.get("task_type") or "task")
            if profile and (task_type == "video") != (profile["kind"] == "video"):
                continue
            title = str(payload.get("overlay_copy_title") or "")
            sub = str(payload.get("overlay_copy_sub") or "")
            media_path = ""
            media_error = None
            delivery_media = None
            video_check = task.get("video_check")
            video_approval = task.get("video_approval") or {}
            image_check = task.get("image_check")
            review = task.get("media_review")
            output_url = str(task.get("output_url") or "")
            technical_sha = technical_output_sha256(
                task_type, task.get("status"), image_check, video_check, source_hash,
            ) if delivery else None
            if delivery and video_approval.get("frame_invalidated_reason"):
                media_error = video_approval["frame_invalidated_reason"]
            elif delivery and video_frame_rejected(video_approval, scene_reviews.get(video_approval.get("scene_task_id"))):
                media_error = FRAME_REJECTED
            elif delivery and not (
                managed_media_identity(output_url, delivery_workspace)
                and approved_media(
                    review, source_sha256=source_hash, output_sha256=technical_sha,
                    submitted_by=video_media_submitter(video_check),
                )
            ):
                media_error = "当前成品尚未通过人工审校"
            elif image_check and image_check.get("status") not in {"PASSED", "PREVIEW"}:
                media_error = "图片质检未通过"
            elif output_url and task.get("status") not in {None, "COMPLETED"}:
                media_error = "当前渲染任务尚未完成"
            elif delivery and (artifact_id := video_approval.get("scene_artifact_id")):
                artifact = frame_artifacts.get(artifact_id, {})
                try:
                    await read_artifact_frame(
                        video_approval, workspace_id=delivery_workspace, product_source_sha256=source_hash,
                        artifact_type=artifact.get("artifact_type") or "", artifact_ref=artifact.get("url") or "",
                        metadata=artifact.get("metadata") or {}, review=artifact.get("media_review"),
                        raise_on_unavailable=True,
                    )
                except VideoEvidenceError as exc:
                    media_error = str(exc)
            if not media_error and output_url:
                loaded = None
                if output_url.startswith("/media/"):
                    content = await load_media_bytes(output_url, max_bytes=80_000_000)
                    if content:
                        loaded = (content, "application/octet-stream", Path(output_url).name)
                else:
                    loaded = await load_binary_ref(output_url, max_bytes=80_000_000, raise_on_unavailable=delivery)
                if loaded:
                    content, _mime, filename = loaded
                    verified_sha = technical_sha if delivery else (
                        video_check.get("content_sha256") if video_check
                        else (image_check or {}).get("output_sha256")
                    )
                    if verified_sha and hashlib.sha256(content).hexdigest() != verified_sha:
                        media_error = (
                            "媒体字节与已检查的成片不一致" if video_check
                            else "媒体字节与已质检图片不一致"
                        )
                    else:
                        if profile:
                            try:
                                delivery_media = await verify_delivery_media(profile, content, video_evidence=video_check)
                            except DeliveryMediaMismatch as exc:
                                media_error = str(exc)
                        if not media_error:
                            extension = delivery_media["extension"] if delivery_media else Path(filename).suffix or ".bin"
                            media_path = (
                                f"media/{task_type}_{slot:02d}_{safe_filename(Path(filename).stem)}"
                                f"{extension}"
                            )
                            archive.writestr(media_path, content)
                            included_media += 1
                else:
                    media_error = "媒体文件无法读取"
            if not delivery:
                archive.writestr(f"copy/{task_type}_{slot:02d}.txt", f"{title}\n{sub}\n")
            manifest_tasks.append(
                {
                    **({"task_id": task["task_id"]} if task.get("task_id") else {}),
                    "slot_index": slot,
                    "task_type": task_type,
                    "status": task.get("status"),
                    **({"output_url": output_url or None} if not delivery else {}),
                    "archive_path": media_path or None,
                    "media_error": media_error,
                    **({"workflow_run": task["workflow_run"]} if media_path and task.get("workflow_run") else {}),
                    **({"render_timing": {
                        "started_at": task["render_started_at"], "finished_at": task["render_finished_at"],
                    }} if media_path and task.get("render_started_at") and task.get("render_finished_at") else {}),
                    **({"delivery_media": delivery_media} if delivery_media else {}),
                    "qa_score": task.get("qa_score"),
                    "qa_feedback": task.get("qa_feedback"),
                    **({
                        "video_approval": task.get("video_approval"),
                        "video_check": video_check,
                    } if task_type == "video" else {}),
                    **({"image_check": image_check} if image_check else {}),
                    **({"media_review": review} if review and (not delivery or media_path) else {}),
                    **({"overlay_copy_title": title, "overlay_copy_sub": sub} if not delivery else {}),
                }
            )

        bundled_sources: list[dict[str, str]] = []
        source_groups = [] if delivery else [
            ("source", source_images or []), ("competitor", competitor_images or []),
        ]
        for folder, urls in source_groups:
            for index, url in enumerate(urls):
                loaded = await load_binary_ref(url, max_bytes=40_000_000)
                if loaded is None:
                    continue
                content, _mime, filename = loaded
                extension = Path(filename).suffix or ".bin"
                archive_path = (
                    f"{folder}/{index + 1:02d}_{safe_filename(Path(filename).stem)}"
                    f"{extension}"
                )
                archive.writestr(archive_path, content)
                bundled_sources.append(
                    {
                        "kind": folder,
                        "source_url": url,
                        "archive_path": archive_path,
                    }
                )

        bundled_artifacts: list[dict[str, Any]] = []
        for index, artifact in enumerate(artifacts or []):
            stored_type = artifact.get("artifact_type")
            historical = stored_type == RENDER_HISTORY_ARTIFACT
            if historical and delivery:
                continue
            if profile and (stored_type == "external_video") != (profile["kind"] == "video"):
                continue
            url = str(artifact.get("url") or "")
            if not url:
                continue
            review = artifact.get("media_review")
            metadata = artifact.get("metadata") or {}
            if delivery and (
                not managed_media_identity(url, delivery_workspace)
                or not approved_media(
                    review, source_sha256=source_hash, output_sha256=(review or {}).get("output_sha256"),
                    submitted_by=artifact_media_submitter(stored_type, metadata),
                )
            ):
                continue
            if url.startswith("/media/"):
                content = await load_media_bytes(url, max_bytes=80_000_000)
                loaded = (
                    (content, "image/png", Path(url).name)
                    if content
                    else None
                )
            else:
                loaded = await load_binary_ref(url, max_bytes=80_000_000, raise_on_unavailable=delivery)
            if loaded is None:
                if delivery:
                    continue
                bundled_artifacts.append(
                    {
                        **artifact,
                        "archive_path": None,
                        "media_error": "归档文件无法读取",
                    }
                )
                continue
            content, _mime, filename = loaded
            if historical:
                expected_sha = (artifact.get("metadata") or {}).get("media_sha256")
                if expected_sha and hashlib.sha256(content).hexdigest() != expected_sha:
                    bundled_artifacts.append({
                        **artifact, "archive_path": None, "media_error": "历史成品字节与留存摘要不一致",
                    })
                    continue
            if delivery and (review or {}).get("output_sha256") != hashlib.sha256(content).hexdigest():
                continue
            delivery_media = None
            if profile:
                try:
                    delivery_media = await verify_delivery_media(
                        profile, content, video_evidence=(artifact.get("metadata") or {}).get("video_check"),
                    )
                except DeliveryMediaMismatch as exc:
                    bundled_artifacts.append({
                        "id": artifact.get("id"), "artifact_type": stored_type,
                        "archive_path": None, "media_error": str(exc),
                    })
                    continue
            extension = delivery_media["extension"] if delivery_media else Path(filename).suffix or ".png"
            artifact_type = safe_filename(str(stored_type or "artifact"))
            folder = "history" if historical else "media" if artifact_type.startswith("external_") else "refined"
            archive_path = (
                f"{folder}/{index + 1:02d}_{artifact_type}_"
                f"{safe_filename(Path(filename).stem)}{extension}"
            )
            archive.writestr(archive_path, content)
            included_media += 1
            fields = {key: artifact.get(key) for key in ("id", "artifact_type", "label", "media_review")} if delivery else artifact
            if delivery and artifact_type.startswith("external_"):
                fields["origin"] = {
                    key: metadata.get(key)
                    for key in ("provider", "origin", "video_check", "submitted_by")
                }
            if delivery and stored_type == product_composite.ARTIFACT_TYPE:
                fields["origin"] = {
                    key: metadata.get(key) for key in (
                        "background_provider", "background_sha256", "mask_sha256", "source_sha256",
                        "content_sha256", "source_box", "output_box", "submitted_by",
                    )
                }
            if delivery and stored_type == REFINED_PNG_ARTIFACT and metadata.get("content_sha256"):
                fields["origin"] = {
                    "task_id": metadata.get("taskId"),
                    "content_sha256": metadata["content_sha256"],
                    "source_sha256": metadata.get("source_sha256"),
                    "submitted_by": metadata.get("submitted_by"),
                }
            if delivery_media:
                fields["delivery_media"] = delivery_media
            bundled_artifacts.append({**fields, "archive_path": archive_path, "media_error": None})

        if delivery and not included_media:
            if profile:
                raise NoApprovedMedia(f'没有符合「{profile["label"]}」规格的已审校素材。需要 {profile["description"]}。')
            raise NoApprovedMedia("没有可交付的已审校素材，请先核对商品成品")
        manifest = {
            "sku_code": sku_code,
            "product_name": product_name,
            "purpose": "delivery" if delivery else "review",
            **({"delivery_profile": profile} if profile else {}),
            **({"delivery_project": {
                "sku_id": delivery_project.sku_id,
                "created_at": delivery_project.created_at.isoformat(),
                "canvas_version": delivery_project.canvas_version,
                "source_sha256": source_hash,
                "archive_prepared_at": datetime.now(timezone.utc).isoformat(),
            }} if delivery and delivery_project else {}),
            "tasks": manifest_tasks,
            "sources": bundled_sources,
            "artifacts": bundled_artifacts,
        }
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return buf.getvalue()
