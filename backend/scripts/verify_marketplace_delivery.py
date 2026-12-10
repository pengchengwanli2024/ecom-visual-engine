"""Verify three delivery ZIPs and measure elapsed time from SKU creation to packaging."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import re
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from app.services.delivery_profiles import DELIVERY_PROFILES, DeliveryProfileId, verify_delivery_media
from app.services.media_review import technical_output_sha256
from app.services.video_evidence import VideoEvidenceError
from scripts.verify_h3_delivery import MANIFEST_LIMIT, VIDEO_LIMIT, read_member, read_workflow_provenance, verify_delivery

TIME_BUDGET_SECONDS = 900
RENDER_ORIGINS = {"vision_checked_render", "decoded_render", "h3_format_render"}
EXPECTED_RENDER_ORIGIN = {"amazon_images": "vision_checked_render", "ozon_images": "vision_checked_render",
                          "tiktok_video": "h3_format_render"}


def _timestamp(value: object) -> datetime:
    try:
        stamp = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        stamp = None
    if stamp is None or stamp.utcoffset() is None:
        raise VideoEvidenceError("建档、素材审校与打包时间必须带时区")
    return stamp


def _media_origin(row: dict, group: str, profile_id: DeliveryProfileId, source_sha: str, media_sha: str) -> dict:
    if group == "artifacts":
        origin = row.get("origin")
        if row.get("artifact_type") in {"external_image", "external_video"}:
            return {"origin": "external_upload", "declared_provider": origin.get("provider") if isinstance(origin, dict) else None}
        return {"origin": "archived_artifact"}
    image = row.get("image_check")
    video = row.get("video_check")
    video = video if isinstance(video, dict) else {}
    if video.get("origin") == "external_upload":
        return {"origin": "external_upload", "declared_provider": video.get("provider")}
    technical_sha = technical_output_sha256(
        row.get("task_type"), row.get("status"), image if isinstance(image, dict) else None, video, source_sha,
    )
    if technical_sha == media_sha and DELIVERY_PROFILES[profile_id]["kind"] == "image" and isinstance(image, dict):
        if row.get("task_type") in {"main", "scene", "detail"}:
            qa = {key: image[key] for key in ("provider", "model") if isinstance(image.get(key), str)}
            return {"origin": "vision_checked_render", "image_qa": qa}
    if technical_sha == media_sha and profile_id == "tiktok_video" and row.get("task_type") == "video":
        if video.get("expected_output"):
            return {"origin": "h3_format_render"}
        return {"origin": "decoded_render"}
    return {"origin": "unverified"}


def verify_browser_timing(receipt: dict, reports: dict) -> dict:
    first = reports["amazon_images"]
    if (
        not isinstance(receipt, dict) or receipt.get("schema") != "ecomflow-browser-delivery-v1"
        or receipt.get("run_mode") not in ("field", "rehearsal")
    ):
        raise VideoEvidenceError("浏览器计时记录缺少支持的版本或运行类型")
    if any(receipt.get(key) != first[key] for key in ("sku_id", "sku_code")):
        raise VideoEvidenceError("浏览器计时记录与交付包的商品不一致")
    started_at = _timestamp(receipt.get("started_at"))
    downloads = receipt.get("downloads")
    if not isinstance(downloads, dict) or downloads.keys() != reports.keys():
        raise VideoEvidenceError("浏览器计时记录需包含三份交付包的下载证据")
    observed = {}
    for profile, report in reports.items():
        download = downloads[profile]
        if not isinstance(download, dict) or download.get("zip_sha256") != report["zip_sha256"]:
            raise VideoEvidenceError("浏览器计时记录与实收 ZIP 的摘要不一致")
        seconds = download.get("completed_after_seconds")
        server_seconds = (report["archive_prepared_at"] - report["created_at"]).total_seconds()
        if type(seconds) not in (float, int) or not (0 < seconds < math.inf) or seconds + 1 < server_seconds:
            raise VideoEvidenceError("下载完成时间早于该交付包可生成的时间")
        observed[profile] = {"completed_after_seconds": seconds, "zip_sha256": report["zip_sha256"]}
    elapsed = max(download["completed_after_seconds"] for download in observed.values())
    if type(receipt.get("elapsed_seconds")) not in (float, int) or receipt["elapsed_seconds"] != elapsed:
        raise VideoEvidenceError("浏览器总耗时与最后一份下载完成的时间不一致")
    return {
        "run_mode": receipt["run_mode"], "started_at": started_at.isoformat(),
        "elapsed_seconds": elapsed, "within_15_minutes": elapsed <= TIME_BUDGET_SECONDS,
        "measurement": "sku_request_to_browser_download_complete", "downloads": observed,
    }


def _eligible_render_timing(row: dict, created: datetime, reviewed: datetime) -> dict:
    if "render_timing" not in row:
        return {}
    timing = row["render_timing"]
    if not isinstance(timing, dict):
        raise VideoEvidenceError("交付文件渲染时间格式无效")
    started = _timestamp(timing.get("started_at"))
    finished = _timestamp(timing.get("finished_at"))
    return {
        "render_timing": {"started_at": started.isoformat(), "finished_at": finished.isoformat()},
        "rendered_during_project": created <= started <= finished <= reviewed,
    }


def evaluate_production_evidence(summary: dict) -> dict:
    timing = summary.get("browser_timing")
    problems = []
    if not timing:
        problems.append("browser_timing_missing")
    elif timing["run_mode"] != "field":
        problems.append("browser_run_is_rehearsal")
    if timing and not timing["within_15_minutes"]:
        problems.append("browser_elapsed_exceeds_15_minutes")

    packages = summary["packages"]
    origins = {profile: {item["origin"] for item in package["media"]} for profile, package in packages.items()}
    missing_profiles = [key for key, origin in EXPECTED_RENDER_ORIGIN.items() if origin not in origins[key]]
    if missing_profiles:
        problems.append("rendered_profile_media_missing")

    renders = [item for package in packages.values() for item in package["media"] if item["origin"] in RENDER_ORIGINS]
    roots = set()
    workflow_status = "unavailable"
    if renders:
        for item in renders:
            run = item.get("workflow_run") or {}
            if run.get("execution_source") != "published":
                problems.append("published_render_provenance_missing")
                break
            roots.add((run.get("root_run_id") or run["run_id"], run["workflow_version"], run["input_sha256"]))
        else:
            if len(roots) != 1:
                problems.append("mixed_workflow_runs")
                workflow_status = "mixed_runs"
            elif next(iter(roots))[1] != summary["canvas_version"]:
                problems.append("rendered_version_differs_from_export")
                workflow_status = "other_release"
            else:
                workflow_status = "same_published_run"
        if not all(item.get("rendered_during_project") for item in renders):
            problems.append("render_timing_missing_or_outside_project")

    h3 = summary.get("h3_delivery")
    if not h3:
        problems.append("h3_frame_verification_missing")
    else:
        video = next((
            item for item in packages["tiktok_video"]["media"] if item.get("task_id") == h3["task_id"]
            and item["origin"] == "h3_format_render" and item["content_sha256"] == h3["decoded"]["content_sha256"]
        ), None)
        if not video:
            problems.append("h3_video_not_bound_to_package")
        elif video.get("render_timing") and _timestamp(h3["approved_at"]) > _timestamp(video["render_timing"]["started_at"]):
            problems.append("h3_approval_after_render_started")

    result = {
        "status": "incomplete" if problems else "ready_for_operator_review",
        "workflow_status": workflow_status,
        "missing_rendered_profiles": missing_profiles,
        "findings": problems,
    }
    if len(roots) == 1 and workflow_status in ("same_published_run", "other_release"):
        root, version, digest = next(iter(roots))
        result["workflow_run"] = {"root_run_id": root, "workflow_version": version, "input_sha256": digest}
    return result


async def _verify_package(path: Path, profile_id: DeliveryProfileId) -> dict:
    profile = DELIVERY_PROFILES[profile_id]
    with path.open("rb") as bundle, ZipFile(bundle) as archive:
        manifest = json.loads(read_member(archive, "manifest.json", MANIFEST_LIMIT))
        if not isinstance(manifest, dict) or manifest.get("purpose") != "delivery" or manifest.get("delivery_profile") != profile:
            raise VideoEvidenceError(f"请选择当前规格的 {profile['label']} 正式交付 ZIP")
        project = manifest.get("delivery_project")
        sku_code = manifest.get("sku_code")
        if not isinstance(project, dict) or not isinstance(sku_code, str) or not sku_code:
            raise VideoEvidenceError("交付包缺少商品和建档证据，请在当前工作台重新导出")
        sku_id = project.get("sku_id")
        source_sha = project.get("source_sha256")
        canvas_version = project.get("canvas_version")
        if (
            not isinstance(sku_id, str) or not sku_id
            or not isinstance(source_sha, str) or not re.fullmatch(r"[a-f0-9]{64}", source_sha)
            or type(canvas_version) is not int or canvas_version < 0
        ):
            raise VideoEvidenceError("交付包的商品、货源摘要或画布版本无效")
        created = _timestamp(project.get("created_at"))
        prepared = _timestamp(project.get("archive_prepared_at"))
        media = []
        members = {"manifest.json"}
        for group in ("tasks", "artifacts"):
            rows = manifest.get(group)
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                raise VideoEvidenceError("交付包的任务或素材清单无效")
            for row in rows:
                name = row.get("archive_path")
                if name is None:
                    continue
                if not isinstance(name, str) or name in members:
                    raise VideoEvidenceError("交付清单存在无效或重复的文件路径")
                members.add(name)
                review = row.get("media_review")
                if (
                    not isinstance(review, dict) or review.get("status") != "APPROVED"
                    or not review.get("id") or not review.get("reviewed_by") or review.get("source_sha256") != source_sha
                    or not created <= _timestamp(review.get("reviewed_at")) <= prepared
                ):
                    raise VideoEvidenceError("交付文件缺少与本次货源和打包时间匹配的审校记录")
                content = read_member(archive, name, VIDEO_LIMIT)
                measured = await verify_delivery_media(profile, content)
                if measured != row.get("delivery_media") or measured["content_sha256"] != review.get("output_sha256"):
                    raise VideoEvidenceError("实收文件与已归档规格或审校摘要不一致")
                media.append({
                    "path": name, "content_sha256": measured["content_sha256"],
                    **({"task_id": row["task_id"]} if group == "tasks" and row.get("task_id") else {}),
                    "review_id": review["id"], "reviewed_at": review["reviewed_at"],
                    **_media_origin(row, group, profile_id, source_sha, measured["content_sha256"]),
                    **read_workflow_provenance(row),
                    **_eligible_render_timing(row, created, _timestamp(review["reviewed_at"])),
                })
        if not media or set(archive.namelist()) != members:
            raise VideoEvidenceError("交付包为空或包含没有审校记录的文件")
        bundle.seek(0)
        bundle_sha = hashlib.file_digest(bundle, "sha256").hexdigest()
    return {
        "sku_id": sku_id, "sku_code": sku_code, "source_sha256": source_sha, "canvas_version": canvas_version,
        "created_at": created, "archive_prepared_at": prepared, "zip_sha256": bundle_sha, "media": media,
    }


async def verify_packages(
    paths: dict[DeliveryProfileId, Path], *, h3_first_frame: Path | None = None, h3_task_id: str | None = None,
    browser_timing: Path | None = None,
) -> dict:
    if paths.keys() != DELIVERY_PROFILES.keys():
        raise VideoEvidenceError("请提供 Amazon、Ozon 和 TikTok 三份交付 ZIP")
    if h3_task_id and not h3_first_frame:
        raise VideoEvidenceError("核对 H3 成片时必须提供获批的首帧原文件")
    reports = {profile: await _verify_package(paths[profile], profile) for profile in DELIVERY_PROFILES}
    first = reports["amazon_images"]
    identity = {key: first[key] for key in ("sku_id", "sku_code", "source_sha256", "canvas_version")}
    if any(
        any(report[key] != value for key, value in identity.items()) or report["created_at"] != first["created_at"]
        for report in reports.values()
    ):
        raise VideoEvidenceError("三份交付包必须来自同一商品项目、货源原图和打包版本")
    last_prepared = max(report["archive_prepared_at"] for report in reports.values())
    elapsed = (last_prepared - first["created_at"]).total_seconds()
    summary = {
        "verified": True, **identity, "sku_created_at": first["created_at"].isoformat(),
        "last_archive_prepared_at": last_prepared.isoformat(), "elapsed_seconds": elapsed,
        "within_15_minutes": elapsed <= TIME_BUDGET_SECONDS,
        "measurement": "server_sku_created_to_last_archive_prepared",
        "packages": {key: {
            "archive_prepared_at": report["archive_prepared_at"].isoformat(),
            "zip_sha256": report["zip_sha256"], "media": report["media"],
        } for key, report in reports.items()},
    }
    if browser_timing is not None:
        with browser_timing.open("r", encoding="utf-8") as timing:
            content = timing.read(MANIFEST_LIMIT + 1)
        if len(content) > MANIFEST_LIMIT:
            raise VideoEvidenceError("浏览器计时记录超出读取上限")
        summary["browser_timing"] = verify_browser_timing(json.loads(content), reports)
    if h3_first_frame is not None:
        summary["h3_delivery"] = await verify_delivery(paths["tiktok_video"], task_id=h3_task_id, first_frame=h3_first_frame)
    summary["production_evidence"] = evaluate_production_evidence(summary)
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--amazon", required=True, type=Path)
    parser.add_argument("--ozon", required=True, type=Path)
    parser.add_argument("--tiktok", required=True, type=Path)
    parser.add_argument("--h3-first-frame", type=Path)
    parser.add_argument("--h3-task-id")
    parser.add_argument("--browser-timing", type=Path)
    parser.add_argument("--require-production-evidence", action="store_true")
    args = parser.parse_args()
    try:
        report = asyncio.run(verify_packages(
            {"amazon_images": args.amazon, "ozon_images": args.ozon, "tiktok_video": args.tiktok},
            h3_first_frame=args.h3_first_frame, h3_task_id=args.h3_task_id, browser_timing=args.browser_timing,
        ))
    except (BadZipFile, OSError, ValueError, RuntimeError) as exc:
        print(json.dumps({"verified": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 1
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.require_production_evidence and report["production_evidence"]["status"] != "ready_for_operator_review":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
