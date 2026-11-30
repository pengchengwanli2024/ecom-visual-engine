from app.workbench.workflow import validate_workflow


def base_canvas() -> dict:
    return {
        "nodes": [
            {"id": "source", "type": "sourceNode", "data": {}},
            {"id": "brand", "type": "brandNode", "data": {}},
            {"id": "planner", "type": "plannerNode", "data": {}},
            {
                "id": "render",
                "type": "renderNode",
                "data": {"taskId": "task-1"},
            },
        ],
        "edges": [
            {
                "id": "e-source",
                "source": "source",
                "target": "planner",
                "sourceHandle": "image-out",
                "targetHandle": "image-in",
            },
            {
                "id": "e-brand",
                "source": "brand",
                "target": "planner",
                "sourceHandle": "brand-out",
                "targetHandle": "brand-in",
            },
            {
                "id": "e-render",
                "source": "planner",
                "target": "render",
                "sourceHandle": "plan-out",
                "targetHandle": "plan-in",
            },
        ],
    }


def test_complete_visual_workflow_passes_validation() -> None:
    issues = validate_workflow(
        base_canvas(),
        task_ids={"task-1"},
        source_image_count=1,
        brand_bound=True,
    )
    assert not [item for item in issues if item["severity"] == "error"]


def test_workflow_validation_detects_cycle_and_invalid_task() -> None:
    canvas = base_canvas()
    canvas["edges"].append(
        {
            "id": "e-cycle",
            "source": "render",
            "target": "planner",
            "sourceHandle": "video-out",
            "targetHandle": "plan-in",
        }
    )
    canvas["nodes"][-1]["data"]["taskId"] = "missing-task"
    issues = validate_workflow(
        canvas,
        task_ids={"task-1"},
        source_image_count=1,
        brand_bound=True,
    )
    codes = {item["code"] for item in issues if item["severity"] == "error"}
    assert "cycle" in codes
    assert "port_type_mismatch" in codes
    assert "render_task_missing" in codes


def test_workflow_validation_requires_planner_inputs() -> None:
    canvas = base_canvas()
    canvas["edges"] = canvas["edges"][2:]
    issues = validate_workflow(
        canvas,
        task_ids={"task-1"},
        source_image_count=1,
        brand_bound=True,
    )
    codes = {item["code"] for item in issues if item["severity"] == "error"}
    assert "planner_missing_image" in codes
    assert "planner_missing_brand" in codes
