from app.schemas import (
    CanvasEdgeTopology,
    CanvasGraphTopology,
    CanvasNodePosition,
    CanvasNodeTopology,
    PortKind,
)

WORKFLOW_MAP: dict[str, str] = {
    "main": "wf_relight_main",
    "scene": "wf_scene_style",
    "detail": "wf_macro_detail",
    "video": "wf_i2v_video",
}


def is_valid_port_connection(source_port: PortKind, target_port: PortKind) -> bool:
    """后端强校验连线端口类型：图片口只能连图片口，品牌口连品牌口，策划口连策划口"""
    return source_port == target_port


def build_default_canvas_topology(
    sku_id: str,
    brand_id: str | None,
    render_node_ids: list[str],
) -> dict:
    """生成初始 React Flow 纯拓扑 JSON（仅存 id/type/position/edges，零业务状态冗余）"""
    source_node_id = f"src-{sku_id[:8]}"
    brand_node_id = f"brand-{sku_id[:8]}"
    planner_node_id = f"plan-{sku_id[:8]}"

    nodes: list[CanvasNodeTopology] = [
        CanvasNodeTopology(
            id=source_node_id,
            type="sourceNode",
            position=CanvasNodePosition(x=60, y=180),
            ref_id=sku_id,
        ),
        CanvasNodeTopology(
            id=brand_node_id,
            type="brandNode",
            position=CanvasNodePosition(x=60, y=430),
            ref_id=brand_id,
        ),
        CanvasNodeTopology(
            id=planner_node_id,
            type="plannerNode",
            position=CanvasNodePosition(x=400, y=300),
            ref_id=sku_id,
        ),
    ]

    edges: list[CanvasEdgeTopology] = [
        CanvasEdgeTopology(
            id=f"e-{source_node_id}-{planner_node_id}",
            source=source_node_id,
            sourceHandle="image",
            target=planner_node_id,
            targetHandle="image",
        ),
        CanvasEdgeTopology(
            id=f"e-{brand_node_id}-{planner_node_id}",
            source=brand_node_id,
            sourceHandle="brand",
            target=planner_node_id,
            targetHandle="brand",
        ),
    ]

    for idx, r_node_id in enumerate(render_node_ids):
        col = idx // 5
        row = idx % 5
        nodes.append(
            CanvasNodeTopology(
                id=r_node_id,
                type="renderNode",
                position=CanvasNodePosition(x=780 + col * 340, y=60 + row * 175),
                ref_id=r_node_id,
            )
        )
        edges.append(
            CanvasEdgeTopology(
                id=f"e-{planner_node_id}-{r_node_id}",
                source=planner_node_id,
                sourceHandle="plan",
                target=r_node_id,
                targetHandle="plan",
            )
        )
        edges.append(
            CanvasEdgeTopology(
                id=f"e-{source_node_id}-{r_node_id}",
                source=source_node_id,
                sourceHandle="image",
                target=r_node_id,
                targetHandle="image",
            )
        )

    graph = CanvasGraphTopology(nodes=nodes, edges=edges)
    return graph.model_dump()
