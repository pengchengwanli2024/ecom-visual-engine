"""Validation for publishable visual-production workflows."""

from __future__ import annotations

import re
from typing import Any

_VARIABLE_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _handle_kind(handle: Any) -> str:
    text = str(handle or "").strip()
    if not text:
        return ""
    if ":" in text:
        direction_or_kind, rest = text.split(":", 1)
        if direction_or_kind in {"in", "out"}:
            return rest.strip()
        return direction_or_kind.strip()
    return text.split("-", 1)[0]


def _cycle_nodes(node_ids: list[str], edges: list[dict]) -> list[str]:
    outgoing: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    ids = set(node_ids)
    for edge in edges:
        source = str(edge.get("source") or "")
        target = str(edge.get("target") or "")
        if source not in ids or target not in ids:
            continue
        outgoing[source].append(target)
    colors = {node_id: 0 for node_id in node_ids}
    stack: list[str] = []
    cycle_nodes: set[str] = set()

    def visit(node_id: str) -> None:
        colors[node_id] = 1
        stack.append(node_id)
        for target in outgoing[node_id]:
            if colors[target] == 0:
                visit(target)
            elif colors[target] == 1:
                try:
                    start = stack.index(target)
                    cycle_nodes.update(stack[start:])
                except ValueError:
                    cycle_nodes.update({node_id, target})
        stack.pop()
        colors[node_id] = 2

    for node_id in node_ids:
        if colors[node_id] == 0:
            visit(node_id)
    return [node_id for node_id in node_ids if node_id in cycle_nodes]


def validate_workflow(
    canvas: dict[str, Any] | None,
    *,
    task_ids: set[str],
    source_image_count: int,
    brand_bound: bool,
) -> list[dict[str, Any]]:
    canvas = canvas if isinstance(canvas, dict) else {}
    nodes = [
        node
        for node in canvas.get("nodes", [])
        if isinstance(node, dict) and node.get("id")
    ]
    edges = [edge for edge in canvas.get("edges", []) if isinstance(edge, dict)]
    issues: list[dict[str, Any]] = []

    def issue(
        severity: str,
        code: str,
        message: str,
        *,
        node_id: str | None = None,
        edge_id: str | None = None,
    ) -> None:
        issues.append(
            {
                "severity": severity,
                "code": code,
                "message": message,
                "node_id": node_id,
                "edge_id": edge_id,
            }
        )

    node_ids = [str(node["id"]) for node in nodes]
    unique_ids = set(node_ids)
    if len(unique_ids) != len(node_ids):
        issue("error", "duplicate_node_id", "画布中存在重复的节点 ID。")
    if not nodes:
        issue("error", "empty_canvas", "工作流为空，无法发布。")
        return issues

    nodes_by_id = {str(node["id"]): node for node in nodes}
    executable_nodes = [
        node for node in nodes if str(node.get("type") or "customNode") != "groupNode"
    ]
    executable_ids = {str(node["id"]) for node in executable_nodes}
    type_counts: dict[str, int] = {}
    for node in executable_nodes:
        node_type = str(node.get("type") or "customNode")
        type_counts[node_type] = type_counts.get(node_type, 0) + 1

    if not executable_nodes:
        issue("error", "empty_canvas", "工作流没有可执行节点，无法发布。")
        return issues

    if type_counts.get("sourceNode", 0) == 0:
        issue("error", "missing_source", "工作流缺少货源输入节点。")
    if type_counts.get("brandNode", 0) == 0:
        issue("error", "missing_brand", "工作流缺少品牌基因节点。")
    if type_counts.get("plannerNode", 0) == 0:
        issue("error", "missing_planner", "工作流缺少 VLM 策划节点。")
    if type_counts.get("renderNode", 0) == 0:
        issue("error", "missing_render", "工作流缺少至少一个生成节点。")
    if source_image_count == 0:
        issue("error", "missing_source_image", "当前 SKU 没有货源图。")
    if not brand_bound:
        issue("error", "missing_brand_binding", "当前 SKU 尚未绑定品牌基因。")

    incoming: dict[str, list[dict]] = {node_id: [] for node_id in unique_ids}
    outgoing: dict[str, list[dict]] = {node_id: [] for node_id in unique_ids}
    for edge in edges:
        source = str(edge.get("source") or "")
        target = str(edge.get("target") or "")
        edge_id = str(edge.get("id") or f"{source}->{target}")
        if source not in unique_ids or target not in unique_ids:
            issue(
                "error",
                "dangling_edge",
                "连线引用了不存在的节点。",
                edge_id=edge_id,
            )
            continue
        if source not in executable_ids or target not in executable_ids:
            # groupNode is a visual container and cannot participate in execution edges
            issue(
                "warning",
                "group_edge_ignored",
                "节点组容器不参与执行连线，运行时将自动跳过。",
                edge_id=edge_id,
            )
            continue
        if source == target:
            issue(
                "error",
                "self_edge",
                "节点不能连接到自身。",
                node_id=source,
                edge_id=edge_id,
            )
        source_kind = _handle_kind(edge.get("sourceHandle"))
        target_kind = _handle_kind(edge.get("targetHandle"))
        if source_kind and target_kind and source_kind != target_kind:
            issue(
                "error",
                "port_type_mismatch",
                f"端口类型不兼容：{source_kind} 不能连接到 {target_kind}。",
                edge_id=edge_id,
            )
        if not source_kind or not target_kind:
            issue(
                "warning",
                "missing_port",
                "连线缺少明确的输入或输出端口。",
                edge_id=edge_id,
            )
        incoming[target].append(edge)
        outgoing[source].append(edge)

    cycle_ids = _cycle_nodes(list(executable_ids), [
        edge for edge in edges
        if str(edge.get("source") or "") in executable_ids and str(edge.get("target") or "") in executable_ids
    ])
    for node_id in cycle_ids:
        issue(
            "error",
            "cycle",
            "工作流存在循环依赖。",
            node_id=node_id,
        )

    ancestors: dict[str, set[str]] = {node_id: set() for node_id in unique_ids}

    def collect_ancestors(node_id: str) -> set[str]:
        if ancestors[node_id]:
            return ancestors[node_id]
        found: set[str] = set()
        stack = [str(edge.get("source") or "") for edge in incoming[node_id]]
        while stack:
            source = stack.pop()
            if not source or source in found:
                continue
            found.add(source)
            stack.extend(
                str(edge.get("source") or "")
                for edge in incoming.get(source, [])
            )
        ancestors[node_id] = found
        return found

    for node in executable_nodes:
        node_id = str(node["id"])
        node_type = str(node.get("type") or "customNode")
        data = node.get("data") if isinstance(node.get("data"), dict) else {}
        if node_type == "selectionGateNode":
            raw_top_k = data.get("topK")
            if raw_top_k is not None:
                try:
                    top_k_val = int(raw_top_k)
                    if top_k_val < 1:
                        raise ValueError
                except (TypeError, ValueError):
                    issue(
                        "error",
                        "invalid_selection_gate_topk",
                        "Selection Gate 节点的 topK 必须为正整数。",
                        node_id=node_id,
                    )
            if not incoming.get(node_id):
                issue(
                    "warning",
                    "selection_gate_no_input",
                    "Selection Gate 选优节点尚未连接上游输出。",
                    node_id=node_id,
                )
            if not outgoing.get(node_id):
                issue(
                    "warning",
                    "selection_gate_no_output",
                    "Selection Gate 选优节点尚未连接下游节点。",
                    node_id=node_id,
                )
        if node_type == "sourceNode" and not outgoing.get(node_id):
            issue(
                "warning",
                "orphan_source",
                "货源节点没有连接下游。",
                node_id=node_id,
            )
        if node_type == "brandNode" and not outgoing.get(node_id):
            issue(
                "warning",
                "orphan_brand",
                "品牌节点没有连接下游。",
                node_id=node_id,
            )
        if node_type == "plannerNode":
            image_inputs = [
                edge
                for edge in incoming.get(node_id, [])
                if _handle_kind(edge.get("targetHandle")) == "image"
            ]
            brand_inputs = [
                edge
                for edge in incoming.get(node_id, [])
                if _handle_kind(edge.get("targetHandle")) == "brand"
            ]
            if not image_inputs:
                issue(
                    "error",
                    "planner_missing_image",
                    "VLM 策划节点缺少货源图输入。",
                    node_id=node_id,
                )
            if not brand_inputs:
                issue(
                    "error",
                    "planner_missing_brand",
                    "VLM 策划节点缺少品牌输入。",
                    node_id=node_id,
                )
            if not outgoing.get(node_id):
                issue(
                    "error",
                    "planner_no_output",
                    "VLM 策划节点没有连接生成节点。",
                    node_id=node_id,
                )
        if node_type == "renderNode":
            task_id = str(data.get("taskId") or "")
            if not task_id or task_id not in task_ids:
                issue(
                    "error",
                    "render_task_missing",
                    "生成节点没有关联有效的渲染任务。",
                    node_id=node_id,
                )
            if not incoming.get(node_id):
                issue(
                    "error",
                    "render_missing_input",
                    "生成节点缺少上游策划输入。",
                    node_id=node_id,
                )
        bindings = data.get("variableBindings")
        if isinstance(bindings, list):
            keys: set[str] = set()
            for binding in bindings:
                if not isinstance(binding, dict):
                    issue(
                        "error",
                        "invalid_variable_binding",
                        "变量引用必须是结构化对象。",
                        node_id=node_id,
                    )
                    continue
                key = str(binding.get("key") or "").strip()
                source_id = str(binding.get("sourceNodeId") or "").strip()
                path = str(binding.get("path") or "").strip()
                if not _VARIABLE_KEY.match(key):
                    issue(
                        "error",
                        "invalid_variable_key",
                        "变量名必须以字母或下划线开头，且只能包含字母、数字和下划线。",
                        node_id=node_id,
                    )
                elif key in keys:
                    issue(
                        "error",
                        "duplicate_variable_key",
                        f"变量名「{key}」重复。",
                        node_id=node_id,
                    )
                keys.add(key)
                if source_id not in unique_ids:
                    issue(
                        "error",
                        "variable_source_missing",
                        f"变量「{key or '未命名'}」引用了不存在的来源节点。",
                        node_id=node_id,
                    )
                elif source_id not in collect_ancestors(node_id):
                    issue(
                        "error",
                        "variable_source_not_upstream",
                        f"变量「{key or '未命名'}」的来源节点不在当前节点上游。",
                        node_id=node_id,
                    )
                if not path:
                    issue(
                        "warning",
                        "variable_whole_output",
                        f"变量「{key or '未命名'}」引用整个上游输出，建议指定具体字段路径。",
                        node_id=node_id,
                    )

    return issues
