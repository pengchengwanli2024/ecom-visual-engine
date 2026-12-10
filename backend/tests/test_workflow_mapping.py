from pathlib import Path

import pytest

from app.services.topology import WORKFLOW_MAP
from app.workbench import engine
from app.workbench.shape import WORKFLOW_KEY

WF_DIR = Path(__file__).resolve().parents[1] / "app" / "comfy" / "workflows"


def test_every_mapping_points_to_existing_template():
    for mapping in (WORKFLOW_KEY, WORKFLOW_MAP):
        for task_type, key in mapping.items():
            path = WF_DIR / f"{key}.json"
            assert path.exists(), f"{task_type} -> {key} 缺少模板 {path}"


def test_image_tasks_keep_installed_img2img_templates():
    expected = {
        "main": "wf_relight_main",
        "scene": "wf_scene_style",
        "detail": "wf_macro_detail",
    }
    for task_type, workflow_key in expected.items():
        assert WORKFLOW_KEY[task_type] == workflow_key
        assert WORKFLOW_MAP[task_type] == workflow_key


def test_mappings_agree_on_video():
    assert WORKFLOW_KEY["video"] == WORKFLOW_MAP["video"] == "wf_i2v_video"


@pytest.mark.parametrize(("ratio", "duration", "dimensions", "frames"), [
    ("16:9", "5s", (1024, 576), 124),
    ("9:16", "8s", (576, 1024), 192),
    ("9:16", "10s", (576, 1024), 243),
])
def test_h3_graph_obeys_task_format_and_fits_first_frame(monkeypatch, ratio, duration, dimensions, frames):
    monkeypatch.setattr(engine, "load", lambda: {"engineConfig": {
        "default_video_aspect": "16:9", "default_video_duration": "5s",
    }})
    graph, expected = engine.resolve_video_workflow(
        WORKFLOW_KEY["video"], {"aspect_ratio": ratio, "video_duration": duration},
        image_path="approved.png", prompt="Product showcase", camera_movement="slow pan",
    )
    assert graph["5"]["inputs"]["image"] == "approved.png"
    prefit = graph["6"]["inputs"]
    conditioning = graph["11"]["inputs"]
    assert (prefit["target_width"], prefit["target_height"]) == dimensions
    assert (conditioning["width"], conditioning["height"]) == dimensions
    assert conditioning["first_frame"] == ["6", 0]
    assert conditioning["length"] == frames and graph["16"]["inputs"]["fps"] == 24
    assert "slow pan" in conditioning["prompt"]
    assert expected.format_errors({
        "width": dimensions[0], "height": dimensions[1], "frames": frames,
        "duration_seconds": frames / 24,
    }) == []
    assert expected.format_errors({
        "width": 768, "height": 768, "frames": 123, "duration_seconds": 3,
    }) == [
        f"尺寸应为 {dimensions[0]}×{dimensions[1]}，实际 768×768",
        f"应为 {frames} 帧，实际 123 帧",
        f"预计 {frames / 24:.2f} 秒，实际 3.00 秒",
    ]


def test_custom_video_graph_keeps_its_own_format_and_bindings(monkeypatch):
    custom = {"_meta_bindings": {"image_path": ["1", "image"]}, "1": {
        "class_type": "CustomVideo", "inputs": {"image": "default.png", "width": 900},
    }}
    monkeypatch.setattr(engine, "load", lambda: {"engineConfig": {"workflows": [{
        "workflow_key": "wf_i2v_video", "custom_json": custom,
    }]}})
    graph, expected = engine.resolve_video_workflow(
        "wf_i2v_video", {"aspect_ratio": "9:16", "video_duration": "8s"}, image_path="approved.png",
    )
    assert graph["1"]["inputs"] == {"image": "approved.png", "width": 900}
    assert custom["1"]["inputs"]["image"] == "default.png"
    assert expected is None
