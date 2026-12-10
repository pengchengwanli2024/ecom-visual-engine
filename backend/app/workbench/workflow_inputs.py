"""The authored data captured for a publish or an individual workflow run."""

import copy
import hashlib
import json
from typing import Any

_TASK_FIELDS = ("id", "node_id", "slot_index", "title", "task_type", "workflow_key", "prompt_payload", "timeout_seconds")
_SKU_FIELDS = (
    "id", "sku_code", "product_name", "brand_id", "selling_points", "source_images", "cutout_image_url",
    "competitor_images", "target_lang", "copy_style", "marketplace_profile",
)
_BRAND_FIELDS = ("id", "name", "color_palette", "lighting_style", "camera_lens", "negative_prompts", "moodboard_urls")


def input_digest(value: dict[str, Any]) -> str:
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def sku_inputs(sku: dict[str, Any]) -> dict[str, Any]:
    return {key: sku.get(key) for key in _SKU_FIELDS}


def task_definition(task: dict[str, Any]) -> dict[str, Any]:
    return {key: task.get(key) for key in _TASK_FIELDS}


def capture_workflow(context: dict[str, Any]) -> dict[str, Any]:
    sku, brand = context["sku"], context.get("brand")
    canvas = sku["canvas_json"]
    refs = set()
    for node in canvas["nodes"]:
        if node.get("type") == "renderNode":
            refs.add((node.get("data") or {}).get("taskId") or node["id"])
    tasks = [
        task_definition(task) for task in context["tasks"]
        if task["id"] in refs or task["node_id"] in refs
    ]
    return copy.deepcopy({
        "canvas": canvas,
        "sku": sku_inputs(sku),
        "brand": {key: brand.get(key) for key in _BRAND_FIELDS} if brand else None,
        "tasks": sorted(tasks, key=lambda task: (task["slot_index"], task["id"])),
    })


def blocked_by_branch(canvas: dict, branches: dict[str, str]) -> set[str]:
    """Identify untaken paths, including paths through multiple downstream nodes."""
    incoming: dict[str, list[dict]] = {}
    for edge in canvas["edges"]:
        incoming.setdefault(edge["target"], []).append(edge)
    blocked: set[str] = set()
    while True:
        newly_blocked = {
            target for target, edges in incoming.items()
            if all(
                edge["source"] in blocked or (
                    edge["source"] in branches
                    and edge.get("sourceHandle") not in (None, "", branches[edge["source"]])
                )
                for edge in edges
            )
        } - blocked
        if not newly_blocked:
            return blocked
        blocked.update(newly_blocked)
