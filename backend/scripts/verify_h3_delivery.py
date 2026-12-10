"""Verify the media bytes and saved approvals in a Windows H3 delivery ZIP."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import re
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from app.services.media_review import approved_media
from app.services.video_evidence import (
    VIDEO_FRAME_ARTIFACT_TYPES, VideoEvidenceError, approved_frame_artifact_type, inspect_video_bytes,
)
from app.services.video_spec import VIDEO_RATIOS, VIDEO_SECONDS, h3_output_spec

MANIFEST_LIMIT = 5_000_000
VIDEO_LIMIT = 80_000_000
FRAME_LIMIT = 20_000_000


def read_member(archive: ZipFile, name: str, limit: int) -> bytes:
    entries = [entry for entry in archive.infolist() if entry.filename == name]
    if len(entries) != 1 or entries[0].is_dir() or not 0 < entries[0].file_size <= limit:
        raise VideoEvidenceError("交付包内的指定文件缺失、重复或超出检查大小")
    with archive.open(entries[0]) as stream:
        content = stream.read(limit + 1)
    if not 0 < len(content) <= limit:
        raise VideoEvidenceError("交付包内的指定文件为空或超出检查大小")
    return content


def _valid_sha(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def _require(value: object, message: str) -> None:
    if not value:
        raise VideoEvidenceError(message)


def read_workflow_provenance(row: dict) -> dict:
    if "workflow_run" not in row:
        return {}
    run = row["workflow_run"]
    _require(
        isinstance(run, dict) and isinstance(run.get("run_id"), str) and run["run_id"]
        and _valid_sha(run.get("input_sha256")),
        "交付文件的工作流运行编号或输入摘要无效",
    )
    result = {key: run[key] for key in ("run_id", "input_sha256")}
    if "root_run_id" in run:
        _require(isinstance(run["root_run_id"], str) and run["root_run_id"], "交付文件的工作流根运行编号无效")
        result["root_run_id"] = run["root_run_id"]
    if "execution_source" in run or "workflow_version" in run:
        source, version = run.get("execution_source"), run.get("workflow_version")
        _require(
            (source == "published" and type(version) is int and version > 0)
            or (source == "draft" and type(version) is int and version == 0),
            "交付文件的工作流版本记录无效",
        )
        result.update(execution_source=source, workflow_version=version)
    return {"workflow_run": result}


async def verify_delivery(zip_path: Path, *, task_id: str | None = None, first_frame: Path | None = None) -> dict:
    with ZipFile(zip_path) as bundle:
        manifest = json.loads(read_member(bundle, "manifest.json", MANIFEST_LIMIT))
        _require(isinstance(manifest, dict) and manifest.get("purpose") == "delivery", "请使用正式交付 ZIP")
        tasks = manifest.get("tasks")
        _require(isinstance(tasks, list) and all(isinstance(task, dict) for task in tasks), "交付任务清单无效")
        videos = [
            task for task in tasks if task.get("task_type") == "video" and task.get("archive_path")
            and (task_id is None or task.get("task_id") == task_id)
            and isinstance(task.get("video_check"), dict)
            and task["video_check"].get("expected_output")
            and task["video_check"].get("origin") != "external_upload"
        ]
        if not videos:
            raise VideoEvidenceError("交付包中没有符合选择条件的内置 H3 成片记录")
        if len(videos) > 1:
            choices = ", ".join(str(row.get("task_id") or "?") for row in videos)
            raise VideoEvidenceError(f"交付包有多条 H3 成片，请使用 --task-id 选择：{choices}")
        task = videos[0]
        proof = task["video_check"]
        approval = task.get("video_approval")
        review = task.get("media_review")
        _require(
            task.get("status") == "COMPLETED" and proof.get("status") == "DECODED"
            and isinstance(approval, dict) and approval.get("preview_only") is False
            and approval.get("semantic_frame") is True and approval.get("approved_at")
            and approval.get("approved_by")
            and bool(approval.get("scene_task_id")) != bool(approval.get("scene_artifact_id"))
            and not approval.get("frame_rejected_review_id") and not approval.get("frame_invalidated_reason")
            and _valid_sha(approval.get("source_sha256")),
            "缺少已完成的 H3 解码检查或有效的人工首帧审批",
        )
        _require(
            isinstance(review, dict) and review.get("status") == "APPROVED" and review.get("id")
            and review.get("reviewed_by") and review.get("reviewed_at") and _valid_sha(review.get("source_sha256")),
            "成片缺少有效的人工审校记录",
        )
        artifact_id = approval.get("scene_artifact_id")
        artifact_type = approved_frame_artifact_type(approval) if artifact_id else None
        if artifact_id:
            _require(
                isinstance(artifact_id, str) and artifact_type in VIDEO_FRAME_ARTIFACT_TYPES
                and approval.get("scene_review_id")
                and approval.get("product_source_sha256") == review["source_sha256"],
                "首帧素材缺少与成片货源原图一致的审校记录",
            )
        supported = [
            h3_output_spec({"aspect_ratio": ratio, "video_duration": duration}, {})
            for ratio in VIDEO_RATIOS for duration in VIDEO_SECONDS
        ]
        expected = next((spec for spec in supported if spec.as_evidence() == proof["expected_output"]), None)
        if expected is None:
            raise VideoEvidenceError("成片记录未采用本项目支持的 H3 规格")
        content = read_member(bundle, task["archive_path"], VIDEO_LIMIT)
        output_sha = hashlib.sha256(content).hexdigest()
        _require(output_sha == proof.get("content_sha256") == review.get("output_sha256"), "成片字节与解码或审校摘要不一致")
        decoded = await inspect_video_bytes(content)
        errors = expected.format_errors(decoded)
        _require(not errors, "；".join(errors))
        _require(
            all(proof.get(field) == decoded[field] for field in ("width", "height", "frames", "mime", "video_codec")),
            "复核的媒体规格与交付包中的解码记录不一致",
        )

        if first_frame is None:
            if artifact_id:
                artifacts = manifest.get("artifacts")
                _require(isinstance(artifacts, list), "交付素材清单无效")
                scenes = [row for row in artifacts if isinstance(row, dict)
                          and row.get("id") == artifact_id and row.get("archive_path")
                          and row.get("artifact_type") == artifact_type]
            else:
                scenes = [row for row in tasks if row.get("task_type") == "scene"
                          and row.get("task_id") == approval["scene_task_id"] and row.get("archive_path")]
            _require(len(scenes) == 1, "交付包未包含已批准的场景原文件，请通过 --first-frame 指定")
            if artifact_id:
                frame_review = scenes[0].get("media_review")
                origin = scenes[0].get("origin") or {}
                _require(
                    isinstance(origin, dict) and isinstance(frame_review, dict)
                    and frame_review.get("id") == approval["scene_review_id"]
                    and approved_media(
                        frame_review, source_sha256=approval["product_source_sha256"],
                        output_sha256=approval["source_sha256"], submitted_by=origin.get("submitted_by"),
                    ),
                    "包内首帧素材审校与审批记录不一致",
                )
            frame_bytes = read_member(bundle, scenes[0]["archive_path"], FRAME_LIMIT)
        else:
            with first_frame.open("rb") as stream:
                frame_bytes = stream.read(FRAME_LIMIT + 1)
            _require(0 < len(frame_bytes) <= FRAME_LIMIT, "首帧文件为空或超过 20 MB")
        frame_sha = hashlib.sha256(frame_bytes).hexdigest()
        _require(frame_sha == approval["source_sha256"], "首帧文件与批准时的摘要不一致")
        return {
            "verified": True,
            "sku_code": manifest.get("sku_code"),
            "task_id": task.get("task_id"),
            **read_workflow_provenance(task),
            **({"scene_artifact_id": artifact_id, "scene_artifact_type": artifact_type,
                "scene_review_id": approval["scene_review_id"]}
               if artifact_id else {"scene_task_id": approval["scene_task_id"]}),
            "first_frame_sha256": frame_sha,
            "first_frame_location": "delivery_zip" if first_frame is None else "provided_file",
            "approved_by": approval["approved_by"],
            "approved_at": approval["approved_at"],
            "review_id": review["id"],
            "reviewed_by": review["reviewed_by"],
            "reviewed_at": review["reviewed_at"],
            "expected": expected.as_evidence(),
            "decoded": decoded,
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("delivery_zip", type=Path)
    parser.add_argument("--task-id")
    parser.add_argument("--first-frame", type=Path)
    args = parser.parse_args()
    try:
        report = asyncio.run(verify_delivery(args.delivery_zip, task_id=args.task_id, first_frame=args.first_frame))
    except (BadZipFile, OSError, ValueError, RuntimeError) as exc:
        print(json.dumps({"verified": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 1
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
