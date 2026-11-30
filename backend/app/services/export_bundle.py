import io
import json
import zipfile
from pathlib import Path
from typing import Any

from app.services.storage import load_binary_ref, load_media_bytes, safe_filename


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
) -> bytes:
    """Create a deliverable archive containing actual media when readable."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        manifest_tasks: list[dict[str, Any]] = []
        for task in tasks:
            payload = task.get("prompt_payload") or {}
            slot = int(task.get("slot_index") or 0)
            task_type = str(task.get("task_type") or "task")
            title = str(payload.get("overlay_copy_title") or "")
            sub = str(payload.get("overlay_copy_sub") or "")
            media_path = ""
            media_error = None
            output_url = str(task.get("output_url") or "")
            if output_url:
                loaded = None
                if output_url.startswith("/media/"):
                    content = await load_media_bytes(output_url, max_bytes=80_000_000)
                    if content:
                        loaded = (content, "application/octet-stream", Path(output_url).name)
                else:
                    loaded = await load_binary_ref(output_url, max_bytes=80_000_000)
                if loaded:
                    content, _mime, filename = loaded
                    extension = Path(filename).suffix or ".bin"
                    media_path = (
                        f"media/{task_type}_{slot:02d}_{safe_filename(Path(filename).stem)}"
                        f"{extension}"
                    )
                    archive.writestr(media_path, content)
                else:
                    media_error = "媒体文件无法读取"
            archive.writestr(f"copy/{task_type}_{slot:02d}.txt", f"{title}\n{sub}\n")
            manifest_tasks.append(
                {
                    "slot_index": slot,
                    "task_type": task_type,
                    "status": task.get("status"),
                    "output_url": output_url or None,
                    "archive_path": media_path or None,
                    "media_error": media_error,
                    "qa_score": task.get("qa_score"),
                    "overlay_copy_title": title,
                    "overlay_copy_sub": sub,
                }
            )

        bundled_sources: list[dict[str, str]] = []
        for folder, urls in (
            ("source", source_images or []),
            ("competitor", competitor_images or []),
        ):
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
            url = str(artifact.get("url") or "")
            if not url:
                continue
            if url.startswith("/media/"):
                content = await load_media_bytes(url, max_bytes=80_000_000)
                loaded = (
                    (content, "image/png", Path(url).name)
                    if content
                    else None
                )
            else:
                loaded = await load_binary_ref(url, max_bytes=80_000_000)
            if loaded is None:
                bundled_artifacts.append(
                    {
                        **artifact,
                        "archive_path": None,
                        "media_error": "精修文件无法读取",
                    }
                )
                continue
            content, _mime, filename = loaded
            extension = Path(filename).suffix or ".png"
            artifact_type = safe_filename(
                str(artifact.get("artifact_type") or "artifact")
            )
            archive_path = (
                f"refined/{index + 1:02d}_{artifact_type}_"
                f"{safe_filename(Path(filename).stem)}{extension}"
            )
            archive.writestr(archive_path, content)
            bundled_artifacts.append(
                {**artifact, "archive_path": archive_path, "media_error": None}
            )

        manifest = {
            "sku_code": sku_code,
            "product_name": product_name,
            "tasks": manifest_tasks,
            "sources": bundled_sources,
            "artifacts": bundled_artifacts,
        }
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return buf.getvalue()
