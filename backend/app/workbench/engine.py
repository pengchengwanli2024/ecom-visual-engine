"""渲染工作流解析。没写自定义 JSON 时继续用仓库里的 Comfy 模板。"""

from __future__ import annotations

import copy
from typing import Any

from app.services.comfy_client import build_parameterized_workflow
from app.workbench.extras import load


def resolve_workflow_json(workflow_key: str, **params: Any) -> dict[str, Any]:
    document = load()
    workflows = document.get("engineConfig", {}).get("workflows") or []
    custom = next((item.get("custom_json") for item in workflows if item.get("workflow_key") == workflow_key), None)
    if isinstance(custom, dict) and custom:
        workflow = copy.deepcopy(custom)
        bindings = workflow.pop("_meta_bindings", None)
        if isinstance(bindings, dict):
            for param_name, value in params.items():
                if value in {None, ""}:
                    continue
                target = bindings.get(param_name)
                if isinstance(target, list) and len(target) == 2:
                    node = workflow.get(target[0])
                    if isinstance(node, dict) and isinstance(node.get("inputs"), dict):
                        node["inputs"][target[1]] = value
        return workflow
    return build_parameterized_workflow(workflow_key, **params)
