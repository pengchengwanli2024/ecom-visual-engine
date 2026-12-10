"""Check the bundled H3 graph against a running ComfyUI instance without enqueuing a job."""

from __future__ import annotations

import argparse
import json
import shutil
from urllib.parse import quote

import httpx

from app.config import get_settings
from app.services.comfy_client import build_parameterized_workflow
from app.services.video_spec import VIDEO_RATIOS, VIDEO_SECONDS, h3_output_spec

MODEL_FIELDS = {"unet_name", "clip_name", "vae_name", "lora_name", "ckpt_name"}


def check_scene_vision(settings, errors: list[str]) -> dict:
    model = settings.local_vlm_qa_model.strip()
    listed = False
    if not (settings.local_vlm_qa_enabled and settings.local_vlm_base_url.strip() and model):
        errors.append("场景图验收需要启用本地视觉质检并配置模型")
    else:
        try:
            response = httpx.get(
                f"{settings.local_vlm_base_url.rstrip('/')}/models",
                headers={"Authorization": f"Bearer {settings.local_vlm_api_key or 'local'}"},
                timeout=5,
            )
            response.raise_for_status()
            models = response.json().get("data")
            if not isinstance(models, list):
                raise ValueError("invalid model list")
            listed = any(isinstance(item, dict) and item.get("id") == model for item in models)
            if not listed:
                errors.append(f"视觉服务未列出配置的场景质检模型：{model}")
        except httpx.HTTPStatusError as exc:
            errors.append(f"本地视觉服务 /models 返回 HTTP {exc.response.status_code}")
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, AttributeError) as exc:
            errors.append(f"无法读取容器所配置的本地视觉服务 /models（{type(exc).__name__}）")
    return {"model": model, "listed": listed}


def inspect_comfy_nodes(base_url: str, nodes: list[dict], errors: list[str]) -> dict:
    schemas: dict[str, dict | None] = {}
    missing_nodes: set[str] = set()
    missing_inputs: set[str] = set()
    missing_weights: set[str] = set()
    try:
        with httpx.Client(timeout=5) as client:
            for node in nodes:
                name = node["class_type"]
                if name not in schemas:
                    url = f"{base_url.rstrip('/')}/object_info/{quote(name, safe='')}"
                    response = client.get(url)
                    if response.status_code == 404:
                        schemas[name] = None
                    else:
                        response.raise_for_status()
                        schemas[name] = response.json().get(name)
                schema = schemas[name]
                if not schema:
                    missing_nodes.add(name)
                    continue
                inputs = schema.get("input", {})
                required = inputs.get("required", {})
                available = {**required, **inputs.get("optional", {})}
                for field in required.keys() - node["inputs"].keys():
                    missing_inputs.add(f"{name}.{field}")
                for field, value in node["inputs"].items():
                    if field not in MODEL_FIELDS:
                        continue
                    options = available.get(field, [])
                    choices = options[0] if options and isinstance(options[0], list) else []
                    if value not in choices:
                        missing_weights.add(str(value))
    except httpx.HTTPStatusError as exc:
        errors.append(f"ComfyUI 节点定义返回 HTTP {exc.response.status_code}（{name}）")
    except (httpx.HTTPError, httpx.InvalidURL, TypeError, ValueError, AttributeError) as exc:
        errors.append(f"无法读取 ComfyUI 节点定义（{type(exc).__name__}）")
    return {
        "checked_node_types": sorted(schemas), "missing_nodes": sorted(missing_nodes),
        "missing_inputs": sorted(missing_inputs), "missing_weights": sorted(missing_weights),
    }


def main() -> int:
    settings = get_settings()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=settings.comfyui_base_url)
    parser.add_argument("--aspect-ratio", choices=VIDEO_RATIOS, default="9:16")
    parser.add_argument("--duration", choices=VIDEO_SECONDS, default="5s")
    parser.add_argument("--check-scene-qa", action="store_true")
    args = parser.parse_args()
    output = h3_output_spec({"aspect_ratio": args.aspect_ratio, "video_duration": args.duration}, {})
    graph = build_parameterized_workflow(
        "wf_i2v_video", image_path="approved_scene.png", prompt="Product showcase",
        width=output.width, height=output.height, video_frames=output.frames,
    )
    errors = []
    nodes = list(graph.values())
    scene_vision = None
    if args.check_scene_qa:
        if settings.comfyui_mode != "local" or settings.comfyui_video_mode != "local":
            errors.append("台式机验收需要将图片和视频渲染都指向本机 ComfyUI")
        scene = build_parameterized_workflow("wf_scene_style", image_path="source.png", prompt="Product scene")
        nodes.extend(scene.values())
        scene_vision = check_scene_vision(settings, errors)
    result = inspect_comfy_nodes(args.base_url, nodes, errors)

    ffprobe = shutil.which("ffprobe") is not None
    ready = ffprobe and not errors and not any(result[key] for key in ("missing_nodes", "missing_inputs", "missing_weights"))
    print(json.dumps({
        "ready": ready, "output": output.as_evidence(), "ffprobe": ffprobe, "scene_vision": scene_vision,
        **result, "errors": errors,
    }, ensure_ascii=False, indent=2))
    return 0 if ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
