"""渲染工作流解析。没写自定义 JSON 时继续用仓库里的 Comfy 模板。"""

from __future__ import annotations

import copy
from typing import Any

from app.services.comfy_client import build_parameterized_workflow
from app.services.video_spec import H3OutputSpec, h3_output_spec
from app.workbench.extras import load


def _custom_template(engine: dict[str, Any], workflow_key: str) -> dict[str, Any] | None:
    for item in engine.get("workflows") or []:
        if item.get("workflow_key") == workflow_key:
            template = item.get("custom_json")
            return template if isinstance(template, dict) and template else None
    return None


def _apply_custom_bindings(custom: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    workflow = copy.deepcopy(custom)
    bindings = workflow.pop("_meta_bindings", None)
    if isinstance(bindings, dict):
        for param_name, value in params.items():
            if value is None or value == "":
                continue
            target = bindings.get(param_name)
            if isinstance(target, list) and len(target) == 2:
                node = workflow.get(target[0])
                if isinstance(node, dict) and isinstance(node.get("inputs"), dict):
                    node["inputs"][target[1]] = value
    return workflow


def resolve_workflow_json(workflow_key: str, **params: Any) -> dict[str, Any]:
    custom = _custom_template(load().get("engineConfig", {}), workflow_key)
    if custom:
        return _apply_custom_bindings(custom, params)
    return build_parameterized_workflow(workflow_key, **params)


def resolve_video_workflow(
    workflow_key: str, payload: dict[str, Any], **params: Any,
) -> tuple[dict[str, Any], H3OutputSpec | None]:
    engine = load().get("engineConfig", {})
    custom = _custom_template(engine, workflow_key)
    if custom:
        return _apply_custom_bindings(custom, params), None
    if workflow_key != "wf_i2v_video":
        return build_parameterized_workflow(workflow_key, **params), None
    output = h3_output_spec(payload, engine)
    workflow = build_parameterized_workflow(workflow_key, **{
        **params, "width": output.width, "height": output.height, "video_frames": output.frames,
    })
    return workflow, output
