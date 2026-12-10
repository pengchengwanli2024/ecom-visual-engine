import asyncio
from types import SimpleNamespace

from app.services import translator, vlm_planner
from app.workbench import dialog


def deepseek_settings() -> SimpleNamespace:
    return SimpleNamespace(
        vlm_provider="deepseek",
        deepseek_api_key="sk-local-test",
        openai_api_key="",
        gemini_api_key="",
        deepseek_base_url="https://api.deepseek.com/v1",
        openai_base_url="https://api.openai.com/v1",
        deepseek_planner_model="deepseek-chat",
        deepseek_qa_model="deepseek-chat",
        openai_planner_model="gpt-4o",
        openai_qa_model="gpt-4o-mini",
        comfyui_mode="local",
    )


def test_deepseek_is_a_supported_text_provider(monkeypatch) -> None:
    settings = deepseek_settings()
    monkeypatch.setattr(vlm_planner, "settings", settings)
    monkeypatch.setattr(translator, "settings", settings)
    monkeypatch.setattr(dialog, "get_settings", lambda: settings)

    assert vlm_planner._use_deepseek()
    assert not vlm_planner._use_openai()
    assert translator._provider_ready()
    assert dialog.provider_ready()
    assert dialog.env_status()["deepseek"] is True


def test_deepseek_does_not_claim_gemini_or_openai_readiness(monkeypatch) -> None:
    settings = deepseek_settings()
    monkeypatch.setattr(dialog, "get_settings", lambda: settings)
    status = dialog.env_status()
    assert status["openai"] is False
    assert status["gemini"] is False
    assert status["providerReady"] is True
    assert status["execution"] == "comfy-local"


def test_local_visual_provider_is_ready_without_external_key(monkeypatch) -> None:
    settings = SimpleNamespace(
        vlm_provider="local",
        local_vlm_api_key="local",
        local_vlm_base_url="http://127.0.0.1:1234/v1",
        local_vlm_model="thinkingmachines/inkling-2-mini",
        local_vlm_planner_supports_images=True,
        local_vlm_qa_model="thinkingmachines/inkling-2-mini",
        local_vlm_qa_enabled=True,
        deepseek_api_key="",
        openai_api_key="",
        gemini_api_key="",
        comfyui_mode="local",
    )
    monkeypatch.setattr(vlm_planner, "settings", settings)
    monkeypatch.setattr(translator, "settings", settings)
    monkeypatch.setattr(dialog, "get_settings", lambda: settings)

    assert vlm_planner._use_local()
    assert translator._provider_ready()
    assert dialog.provider_ready()
    status = dialog.env_status()
    assert status["local"] is True
    assert status["providerReady"] is True


def test_local_visual_failure_falls_back_to_ten_task_plan(monkeypatch) -> None:
    async def failed_completion(**_kwargs) -> str:
        raise TimeoutError("local model timed out")

    monkeypatch.setattr(vlm_planner, "_use_local", lambda: True)
    monkeypatch.setattr(vlm_planner, "_compatible_json", failed_completion)

    plan = asyncio.run(
        vlm_planner.generate_sku_visual_plan(
            "手摇咖啡磨豆机",
            ["精工品质", "便携耐用"],
            {"lighting_style": "soft light", "camera_lens": "50mm"},
            ["/media/source.png"],
            [],
        )
    )

    assert len(plan.tasks) == 10


def test_alternate_local_plan_shape_maps_to_standard_matrix() -> None:
    fallback = vlm_planner.build_offline_visual_plan(
        "咖啡磨豆机",
        ["精工品质"],
        {},
    )
    raw = __import__("json").dumps(
        {
            "SkuVisualPlan": {
                "main": [{"description": "本地主图"}],
                "scenes": [{"description": f"本地场景{i}"} for i in range(4)],
                "details": [{"description": f"本地细节{i}"} for i in range(3)],
                "video": [{"description": f"本地视频{i}"} for i in range(2)],
            }
        },
        ensure_ascii=False,
    )

    plan = vlm_planner._coerce_visual_plan(raw, fallback)

    assert len(plan.tasks) == 10
    assert plan.tasks[0].title == "本地主图"
    assert plan.tasks[-1].title == "本地视频1"


def test_deepseek_task_shape_is_normalized_and_strips_forbidden_words() -> None:
    fallback = vlm_planner.build_offline_visual_plan("咖啡磨豆机", ["精工品质"], {})
    types = ["main"] + ["scene"] * 4 + ["detail"] * 3 + ["video"] * 2
    raw = __import__("json").dumps(
        {
            "SkuVisualPlan": {
                "step1_competitor_teardown": {"description": "三分法构图"},
                "step2_brand_injection": {"description": "金属与木质"},
                "tasks": [
                    {
                        "id": f"task-{index}",
                        "type": task_type,
                        "name": f"任务{index}",
                        "positive_prompt": (
                            "premium product scene, soft light, no text, no logo, no watermark"
                        ),
                        "safe_area": "左侧 20% 留白",
                    }
                    for index, task_type in enumerate(types)
                ],
            }
        },
        ensure_ascii=False,
    )

    plan = vlm_planner._coerce_visual_plan(raw, fallback)

    assert len(plan.tasks) == 10
    assert plan.tasks[0].title == "任务0"
    assert plan.tasks[0].safe_area == "left"
    assert "text" not in plan.tasks[0].positive_prompt.lower()
    assert "logo" not in plan.tasks[0].positive_prompt.lower()


def test_local_planner_accepts_fenced_tasks_without_hiding_wrong_slot_types() -> None:
    import json

    fallback = vlm_planner.build_offline_visual_plan("咖啡磨豆机", ["精工品质"], {})
    tasks = [
        {"taskType": task.task_type, "prompt": f"Coffee grinder on a walnut counter, variation {index}"}
        for index, task in enumerate(fallback.tasks)
    ]
    plan = vlm_planner._coerce_visual_plan(f"```json\n{json.dumps(tasks)}\n```", fallback)
    assert plan.tasks[0].positive_prompt.startswith("Coffee grinder on a walnut counter")
    assert [task.task_type for task in plan.tasks] == [task.task_type for task in fallback.tasks]
    tasks[1]["taskType"] = "detail"
    assert vlm_planner._coerce_visual_plan(json.dumps(tasks), fallback) == fallback


def test_text_planner_uses_validated_fixed_slots(monkeypatch) -> None:
    import json

    async def completion(**kwargs):
        assert kwargs["supports_images"] is False
        slots = kwargs["response_schema"]["required"]
        return json.dumps({slot: f"Coffee grinder on a counter, angle {index}" for index, slot in enumerate(slots)})

    monkeypatch.setattr(vlm_planner, "_use_local", lambda: True)
    monkeypatch.setattr(vlm_planner.settings, "local_vlm_planner_supports_images", False)
    monkeypatch.setattr(vlm_planner, "_compatible_json", completion)
    plan = asyncio.run(vlm_planner.generate_sku_visual_plan("咖啡磨豆机", ["便携"], {}, [], []))
    assert len(plan.tasks) == 10
    assert plan.tasks[0].positive_prompt.endswith("angle 0")
    assert plan.tasks[-1].positive_prompt.endswith("angle 9")
