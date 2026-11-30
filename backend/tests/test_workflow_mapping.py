from pathlib import Path

from app.services.topology import WORKFLOW_MAP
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
