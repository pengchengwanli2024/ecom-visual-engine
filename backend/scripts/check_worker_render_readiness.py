"""Inspect local render and visual QA dependencies from the Worker container."""

from __future__ import annotations

import json
import shutil

from app.config import get_settings, usable_secret
from app.services.comfy_client import build_parameterized_workflow
from app.services.video_spec import h3_output_spec
from app.workbench.shape import WORKFLOW_KEY
from scripts.check_video_workflow import check_scene_vision, inspect_comfy_nodes


def render_readiness(settings) -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    image_mode = settings.comfyui_mode.lower()
    video_mode = settings.comfyui_video_mode.lower()
    workflows: list[str] = []
    if image_mode == "local":
        override = settings.image_workflow_key.strip()
        workflows.extend([override] if override else [WORKFLOW_KEY[kind] for kind in ("main", "scene", "detail")])
    if video_mode == "local":
        workflows.append(WORKFLOW_KEY["video"])
    workflows = list(dict.fromkeys(workflows))

    nodes: list[dict] = []
    for key in workflows:
        parameters = {}
        if key == WORKFLOW_KEY["video"]:
            video = h3_output_spec({"aspect_ratio": "9:16", "video_duration": "5s"}, {})
            parameters = {"width": video.width, "height": video.height, "video_frames": video.frames}
        try:
            graph = build_parameterized_workflow(key, image_path="preflight.png", prompt="Preflight", **parameters)
            if not graph or not all("class_type" in node and "inputs" in node for node in graph.values()):
                raise ValueError("invalid workflow")
            nodes.extend(graph.values())
        except (OSError, KeyError, TypeError, ValueError) as exc:
            errors.append(f"无法读取 ComfyUI 工作流 {key}（{type(exc).__name__}）")

    comfyui = inspect_comfy_nodes(settings.comfyui_base_url, nodes, errors) if nodes else None
    scene_vision = None
    if settings.local_vlm_qa_enabled:
        qa_errors: list[str] = []
        scene_vision = check_scene_vision(settings, qa_errors)
        cloud_key = {"openai": settings.openai_api_key, "gemini": settings.gemini_api_key}.get(
            settings.vlm_provider.strip().lower(), "",
        )
        if qa_errors and usable_secret(cloud_key):
            warnings.extend(qa_errors)
            warnings.append("已配置云端视觉质检作为回退，发布验收仍需实测该模型。")
        else:
            errors.extend(qa_errors)
    ffprobe = shutil.which("ffprobe") is not None
    ready = ffprobe and not errors and not any(
        (comfyui or {}).get(key) for key in ("missing_nodes", "missing_inputs", "missing_weights")
    )
    return {
        "ready": ready, "ffprobe": ffprobe, "image_mode": image_mode, "video_mode": video_mode,
        "local_workflows": workflows, "comfyui": comfyui, "scene_vision": scene_vision,
        "errors": errors, "warnings": warnings,
    }


def main() -> int:
    report = render_readiness(get_settings())
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ready"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
