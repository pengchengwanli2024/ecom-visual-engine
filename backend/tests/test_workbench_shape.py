import pytest

from app.workbench.extras import set_password, verify_password
from app.workbench.shape import (
    assert_public_http_url,
    blueprint_spec,
    default_locales,
    studio_canvas,
    upgrade_canvas,
)


def test_old_topology_becomes_studio_handles() -> None:
    canvas = upgrade_canvas(
        {
            "nodes": [
                {"id": "src", "type": "sourceNode", "position": {"x": 1, "y": 2}, "ref_id": "sku-1"},
                {"id": "render-1", "type": "renderNode", "position": {"x": 3, "y": 4}, "ref_id": "task-1"},
            ],
            "edges": [
                {
                    "id": "e1",
                    "source": "src",
                    "target": "render-1",
                    "sourceHandle": "image",
                    "targetHandle": "image",
                }
            ],
        },
        "sku-1",
    )
    assert canvas["nodes"][0]["data"]["skuId"] == "sku-1"
    assert canvas["nodes"][1]["data"]["taskId"] == "task-1"
    assert canvas["edges"][0]["sourceHandle"] == "image-out"
    assert canvas["edges"][0]["targetHandle"] == "image-in"


def test_default_locales_include_japanese() -> None:
    ordered = default_locales()
    locales = {item["code"]: item for item in ordered}
    assert {"zh", "en", "ja", "de", "fr", "ar", "ru"} <= set(locales)
    assert [item["code"] for item in ordered[:3]] == ["en", "zh", "ja"]
    assert locales["ja"]["nativeName"] == "日本語"
    assert locales["ja"]["preferredSafeArea"] == "left"


def test_studio_canvas_links_planner_to_renders() -> None:
    canvas = studio_canvas(
        "sku",
        [{"id": "t1", "node_id": "n1", "title": "主图", "status": "PENDING"}],
        translate=True,
    )
    assert any(node["type"] == "translateNode" for node in canvas["nodes"])
    assert any(edge["target"] == "n1" and edge["targetHandle"] == "plan-in" for edge in canvas["edges"])


def test_blueprints_cover_the_palette() -> None:
    for key in ("bp_amazon_fast", "bp_tiktok_video", "bp_me_arabic_rtl", "bp_full_publish"):
        spec = blueprint_spec(key)
        assert spec is not None
        assert spec["tasks"]


def test_public_url_blocks_local_and_metadata() -> None:
    with pytest.raises(ValueError):
        assert_public_http_url("http://127.0.0.1/latest")
    with pytest.raises(ValueError):
        assert_public_http_url("http://169.254.169.254/latest/meta-data")
    with pytest.raises(ValueError):
        assert_public_http_url("file:///etc/passwd")


def test_code_node_transforms_input_and_rejects_calls() -> None:
    from app.workbench.service import execute_node

    ok = execute_node(
        {
            "nodeType": "codeNode",
            "nodeData": {"codeBody": "return { ...input, ready: true };"},
            "upstreamOutputs": {"hero": "a.png"},
        }
    )
    assert ok["status"] == "ok"
    assert ok["output"]["ready"] is True
    assert ok["output"]["hero"] == "a.png"
    blocked = execute_node(
        {"nodeType": "codeNode", "nodeData": {"codeBody": "return process.exit()"}}
    )
    assert blocked["status"] == "error"


def test_search_keeps_public_links_only() -> None:
    from app.workbench.research_search import public_result_url, unwrap_search_href

    href = "//duckduckgo.com/l/?uddg=https%3A%2F%2Fshop.example%2Fitem"
    assert unwrap_search_href(href) == "https://shop.example/item"
    assert public_result_url("//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%2Fsecret") is None


def test_oauth_url_needs_local_callback_and_secret() -> None:
    from app.workbench.oauth_flow import begin_authorize, safe_app_origin

    with pytest.raises(ValueError):
        safe_app_origin("https://evil.example/steal")
    with pytest.raises(ValueError):
        begin_authorize(
            "github",
            {"client_id": "", "secret_env_var": "GITHUB_CLIENT_SECRET", "scopes": "read:user"},
            "http://127.0.0.1:5173",
        )


def test_offline_copy_covers_french_and_arabic() -> None:
    from app.services.translator import offline_translate

    assert "Précision" in offline_translate("精工品质 · 旗舰体验", "fr")
    assert offline_translate("Precision craft. Flagship feel.", "ar")


def test_local_dialogs_do_not_call_a_model(monkeypatch) -> None:
    import asyncio

    def explode(*_args, **_kwargs):
        raise AssertionError("没有密钥时不应请求模型")

    monkeypatch.setattr("app.workbench.dialog.provider_ready", lambda: False)
    monkeypatch.setattr("app.workbench.dialog.complete_json", explode)
    from app.workbench.dialog import canvas_agent_turn, chat_with_node, dream_copy, env_status, optimize_copy

    tasks = [
        {
            "id": "t1",
            "task_type": "main",
            "title": "主图",
            "status": "FAILED",
            "prompt_payload": {},
        }
    ]
    chat = asyncio.run(
        canvas_agent_turn("重跑图片", tasks, {"product_name": "杯", "sku_code": "C1", "selling_points": []})
    )
    assert chat["source"] == "local"
    assert "本机回复" in chat["reply"]
    assert any(action["type"] == "enqueue_tasks" and action["task_ids"] == ["t1"] for action in chat["actions"])

    node = asyncio.run(
        chat_with_node(
            {"nodeType": "renderNode", "label": "主图", "message": "切换阿语右侧留白", "taskId": "t1"}
        )
    )
    assert node["task_patch"]["safe_area"] == "right"
    assert "本机回复" in node["reply"]

    skill = asyncio.run(optimize_copy({"name": "留白", "instructions": "保持干净", "description": ""}, "阿语靠右"))
    assert "阿语靠右" in skill["instructions"]
    assert "本机回复" in skill["changelog"]

    dream = asyncio.run(dream_copy("dream_consolidation", "失败 1 格"))
    assert "失败 1 格" in dream["memory"]["content"]
    assert dream["proposal"]["status"] == "pending"

    status = env_status()
    assert status["planner"] == "local"
    assert status["execution"] in {"local-preview", "comfy-local", "comfy-serverless"}
    assert "api_key" not in str(status)


def test_vlm_dialog_keeps_only_real_task_ids(monkeypatch) -> None:
    import asyncio

    async def fake(_system: str, _user: str) -> dict:
        return {
            "reply": "右侧留白",
            "actions": [
                {
                    "type": "update_task_prompt",
                    "task_ids": ["missing", "t1"],
                    "safe_area": "right",
                    "positive_prompt": "draw the word SALE",
                    "summary": "改留白",
                }
            ],
        }

    monkeypatch.setattr("app.workbench.dialog.provider_ready", lambda: True)
    monkeypatch.setattr("app.workbench.dialog.complete_json", fake)
    from app.workbench.dialog import canvas_agent_turn, chat_with_node
    from app.workbench.service import execute_node

    result = asyncio.run(
        canvas_agent_turn(
            "留白改到右边",
            [{"id": "t1", "task_type": "main", "title": "主图", "status": "PENDING", "prompt_payload": {}}],
            {"product_name": "杯"},
        )
    )
    assert result["source"] == "vlm"
    assert result["actions"][0]["task_ids"] == ["t1"]
    assert "no letters" in result["actions"][0]["positive_prompt"]

    async def code_patch(_system: str, _user: str) -> dict:
        return {"reply": "先存下来", "node_data_patch": {"codeBody": "return process.exit()"}}

    monkeypatch.setattr("app.workbench.dialog.complete_json", code_patch)
    suggested = asyncio.run(chat_with_node({"nodeType": "codeNode", "label": "代码", "message": "跑一下"}))
    blocked = execute_node(
        {"nodeType": "codeNode", "nodeData": {"codeBody": suggested["node_data_patch"]["codeBody"]}}
    )
    assert blocked["status"] == "error"


def test_prompt_picks_existing_blueprint() -> None:
    from app.workbench.shape import spec_from_prompt

    assert spec_from_prompt("   ", "杯") is None
    arabic = spec_from_prompt("做一套中东阿语主图和视频", "杯")
    assert arabic is not None
    assert "阿语" in arabic["workflow_name"]
    assert arabic["include_translate"] is True
    assert any(task["safe_area"] == "right" for task in arabic["tasks"])
    video = spec_from_prompt("来一条 TikTok 9:16 短视频", "杯")
    assert video is not None
    assert any(task["task_type"] == "video" for task in video["tasks"])
    images = spec_from_prompt("只要亚马逊主图", "杯")
    assert images is not None
    assert all(task["task_type"] != "video" for task in images["tasks"])


def test_canvas_trial_uses_sku_and_blocks_local_http() -> None:
    from app.workbench.service import execute_node

    context = {
        "sku": {
            "id": "sku",
            "sku_code": "CUP",
            "product_name": "杯",
            "selling_points": ["精工品质 · 旗舰体验"],
            "source_images": ["https://cdn.example/a.png"],
            "competitor_images": [],
            "target_lang": "fr",
            "copy_style": "luxury_minimal",
        },
        "brand": {
            "id": "b",
            "name": "北欧",
            "color_palette": {"primary": "#111111"},
            "lighting_style": "soft",
            "camera_lens": "85mm",
            "negative_prompts": "text",
        },
        "tasks": [
            {
                "id": "t1",
                "slot_index": 0,
                "task_type": "main",
                "title": "主图",
                "qa_score": 6,
                "status": "COMPLETED",
                "output_url": "https://cdn.example/out.png",
                "prompt_payload": {
                    "overlay_copy_title": "精工品质 · 旗舰体验",
                    "overlay_copy_sub": "全场景长效耐用",
                },
            }
        ],
    }
    source = execute_node({"nodeType": "sourceNode", "label": "原图"}, context)
    assert source["status"] == "ok"
    assert source["output"]["source_images"] == ["https://cdn.example/a.png"]
    assert source["output"]["selling_points"] == ["精工品质 · 旗舰体验"]

    low = execute_node(
        {"nodeType": "conditionNode", "nodeData": {"field": "qa_score", "operator": ">=", "value": "8.0"}},
        context,
    )
    assert low["branch"] == "false-out"
    high = execute_node(
        {"nodeType": "conditionNode", "nodeData": {"field": "qa_score", "operator": ">=", "value": "5"}},
        context,
    )
    assert high["branch"] == "true-out"

    code = execute_node(
        {
            "nodeType": "codeNode",
            "nodeData": {"codeBody": "return { ...input, ready: true };"},
            "upstreamOutputs": {"hero": "a.png"},
        },
        context,
    )
    assert code["output"]["hero"] == "a.png"
    assert code["output"]["sku_code"] == "CUP"
    assert code["output"]["ready"] is True

    blocked = execute_node(
        {"nodeType": "httpNode", "nodeData": {"endpointUrl": "http://127.0.0.1/hook", "method": "POST"}},
        context,
    )
    assert blocked["status"] == "error"
    metadata = execute_node(
        {"nodeType": "httpNode", "nodeData": {"endpointUrl": "http://169.254.169.254/latest/meta-data"}},
        context,
    )
    assert metadata["status"] == "error"
    dry = execute_node(
        {
            "nodeType": "httpNode",
            "nodeData": {"endpointUrl": "https://api.example.com/webhooks/visual-ready", "method": "POST"},
        },
        context,
    )
    assert dry["output"]["dry_run"] is True
    assert "Authorization" not in str(dry)

    translated = execute_node({"nodeType": "translateNode", "nodeData": {"targetLang": "fr"}}, context)
    assert "Précision" in translated["output"]["title"]
    assert translated["output"]["direction"] == "ltr"

    exported = execute_node({"nodeType": "exportNode", "nodeData": {"exportProvider": "shopify"}}, context)
    assert exported["output"]["synced"] is False
    assert exported["output"]["ready_assets_count"] == 1
    assert exported["output"]["assets"][0]["url"] == "https://cdn.example/out.png"
    assert "myshopify" not in str(exported)


def test_planner_consumes_image_and_brand_port_contracts() -> None:
    from app.workbench.node_exec import execute_node

    context = {
        "sku": {
            "id": "sku",
            "sku_code": "CUP",
            "product_name": "杯",
            "source_images": ["https://cdn.example/source.png"],
            "competitor_images": [],
            "selling_points": ["耐用"],
            "target_lang": "zh",
        },
        "tasks": [
            {
                "id": "task-1",
                "node_id": "render-1",
                "task_type": "main",
                "title": "主图",
                "status": "PENDING",
                "prompt_payload": {
                    "positive_prompt": "clean cup",
                    "safe_area": "left",
                    "overlay_copy_title": "耐用",
                    "overlay_copy_sub": "日常使用",
                },
            }
        ],
    }
    result = execute_node(
        {
            "nodeType": "plannerNode",
            "upstreamOutputs": {
                "source": {
                    "contract_version": 1,
                    "port_kind": "image",
                    "source_images": ["https://cdn.example/source.png"],
                    "competitor_images": [],
                },
                "brand": {
                    "contract_version": 1,
                    "port_kind": "brand",
                    "brand_id": "brand-1",
                    "name": "品牌",
                    "palette": {"primary": "#111111"},
                },
            },
        },
        context,
    )
    assert result["status"] == "ok"
    assert result["output"]["port_kind"] == "plan"
    assert result["output"]["tasks"][0]["task_id"] == "task-1"
    assert result["output"]["brand"]["brand_id"] == "brand-1"

    missing_brand = execute_node(
        {
            "nodeType": "plannerNode",
            "upstreamOutputs": {
                "source": {
                    "port_kind": "image",
                    "source_images": ["https://cdn.example/source.png"],
                }
            },
        },
        context,
    )
    assert missing_brand["status"] == "error"
    assert "brand" in missing_brand["error"]


def test_password_hash_roundtrip() -> None:
    document = {"password_hashes": {}}
    set_password(document, "user_owner", "studio-pass")
    stored = document["password_hashes"]["user_owner"]
    assert "studio-pass" not in stored
    assert verify_password("studio-pass", stored)
    assert not verify_password("other-pass", stored)


def test_variable_bindings_resolve_nested_upstream_fields() -> None:
    from app.workbench.node_exec import execute_node

    context = {
        "sku": {
            "id": "sku",
            "sku_code": "CUP",
            "product_name": "杯",
            "selling_points": ["耐用"],
            "target_lang": "en",
        },
        "tasks": [],
    }
    bindings = [
        {
            "key": "title",
            "sourceNodeId": "source-1",
            "path": "product.name",
            "required": True,
        },
        {
            "key": "score",
            "sourceNodeId": "qa-1",
            "path": "metrics[0].score",
            "required": True,
        },
        {
            "key": "first_image",
            "sourceNodeId": "source-1",
            "path": "images[0]",
            "required": True,
        },
    ]
    upstream_by_id = {
        "source-1": {
            "product": {"name": "Travel Cup"},
            "images": ["https://cdn.example/cup.png"],
        },
        "qa-1": {"metrics": [{"score": 8.7}]},
    }
    code = execute_node(
        {
            "nodeType": "codeNode",
            "nodeData": {
                "codeBody": "return { title: input.title, score: input.score, variables: input.variables };",
                "variableBindings": bindings,
            },
            "upstreamOutputsById": upstream_by_id,
        },
        context,
    )
    assert code["status"] == "ok"
    assert code["output"]["title"] == "Travel Cup"
    assert code["output"]["score"] == 8.7
    assert code["output"]["variables"]["first_image"] == "https://cdn.example/cup.png"

    condition = execute_node(
        {
            "nodeType": "conditionNode",
            "nodeData": {
                "field": "score",
                "operator": ">=",
                "value": "8.5",
                "variableBindings": bindings,
            },
            "upstreamOutputsById": upstream_by_id,
        },
        context,
    )
    assert condition["branch"] == "true-out"

    prompt = execute_node(
        {
            "nodeType": "llmNode",
            "nodeData": {
                "userTemplate": "{{title}} / {{score}}",
                "variableBindings": bindings,
            },
            "upstreamOutputsById": upstream_by_id,
        },
        context,
    )
    assert prompt["status"] == "ok"
    assert "Travel Cup" in prompt["output"]["prompt"]
    assert "8.7" in prompt["output"]["prompt"]

    http_preview = execute_node(
        {
            "nodeType": "httpNode",
            "nodeData": {
                "endpointUrl": "https://api.example.com/hooks/{{title}}",
                "variableBindings": bindings,
            },
            "upstreamOutputsById": upstream_by_id,
        },
        context,
    )
    assert http_preview["status"] == "ok"
    assert http_preview["output"]["dry_run"] is True
    assert http_preview["output"]["url"].endswith("/Travel%20Cup")

    missing = execute_node(
        {
            "nodeType": "llmNode",
            "nodeData": {
                "variableBindings": [
                    {
                        "key": "missing",
                        "sourceNodeId": "source-404",
                        "path": "name",
                        "required": True,
                    }
                ]
            },
            "upstreamOutputsById": upstream_by_id,
        },
        context,
    )
    assert missing["status"] == "error"
    assert "来源节点" in missing["error"]


def test_workflow_validation_rejects_invalid_variable_sources() -> None:
    from app.workbench.workflow import validate_workflow

    canvas = {
        "nodes": [
            {"id": "source", "type": "sourceNode", "data": {}},
            {
                "id": "code",
                "type": "codeNode",
                "data": {
                    "variableBindings": [
                        {
                            "key": "title",
                            "sourceNodeId": "missing",
                            "path": "name",
                        },
                        {
                            "key": "title",
                            "sourceNodeId": "source",
                            "path": "product_name",
                        },
                    ]
                },
            },
        ],
        "edges": [
            {
                "id": "edge-1",
                "source": "source",
                "target": "code",
                "sourceHandle": "image-out",
                "targetHandle": "data-in",
            }
        ],
    }
    issues = validate_workflow(
        canvas,
        task_ids=set(),
        source_image_count=1,
        brand_bound=True,
    )
    codes = {issue["code"] for issue in issues}
    assert "variable_source_missing" in codes
    assert "duplicate_variable_key" in codes


def test_studio_projections_preserve_defaults_and_unpublished_flags() -> None:
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from app.workbench.shape import brand_to_studio, sku_to_studio, task_to_studio

    stamp = datetime(2026, 12, 3, 8, 0, tzinfo=timezone.utc)
    task = SimpleNamespace(
        id="t-1",
        sku_id="s-1",
        node_id="n-1",
        task_type="main",
        slot_index=0,
        workflow_key="wf_relight_main",
        prompt_payload={"title": "主图"},
        status="PENDING",
        retry_count=0,
        qa_score=None,
        qa_feedback=None,
        output_url=None,
        source_frame_task_id=None,
        timeout_seconds=None,
        queue_generation=2,
        cancel_requested_at=None,
        started_at=None,
        heartbeat_at=None,
        finished_at=None,
        updated_at=stamp,
    )
    projected_task = task_to_studio(task)
    assert projected_task["prompt_payload"]["safe_area"] == "left"
    assert projected_task["timeout_seconds"] == 600
    assert projected_task["queue_generation"] == 2

    canvas = {"nodes": [{"id": "src", "type": "sourceNode", "position": {"x": 10, "y": 20}, "data": {"skuId": "s-1"}}], "edges": []}
    sku = SimpleNamespace(
        id="s-1",
        sku_code="SKU-1",
        brand_id=None,
        product_name="羊绒围巾",
        selling_points=["保暖"],
        source_images=[],
        cutout_image_url=None,
        competitor_images=[],
        competitor_analysis=None,
        canvas_json=canvas,
        published_canvas_json=canvas,
        canvas_revision=3,
        canvas_version=1,
        canvas_published_at=stamp,
        status="COMPLETED",
        created_at=stamp,
    )
    projected_sku = sku_to_studio(sku, {})
    assert projected_sku["workflow_has_unpublished_changes"] is False

    sku.published_canvas_json = None
    assert sku_to_studio(sku, {})["workflow_has_unpublished_changes"] is True

    brand = SimpleNamespace(
        id="b-1",
        name="Brand",
        color_palette={"primary": "#abcdef", "accent": "not-a-hex"},
        lighting_style="soft",
        camera_lens="50mm",
        negative_prompts="",
        moodboard_urls=[],
        created_at=stamp,
    )
    projected_brand = brand_to_studio(brand, {})
    assert projected_brand["color_palette"]["primary"] == "#ABCDEF"
    assert projected_brand["color_palette"]["accent"] == "#E5A93C"
