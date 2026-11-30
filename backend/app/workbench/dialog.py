"""画布对话、体检、节点对话、技能优化与梦境。

有可用模型密钥时走现有 VLM；没有密钥或模型失败时，返回可直接应用的本机回复。
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from app.config import get_settings, usable_secret
from app.services.gpu_lease import local_model_lease
from app.workbench.shape import agent_reply, architect_turn, checkup, spec_from_prompt, standard_matrix_spec

LOCAL_NOTE = "本机回复：模型服务不可用或未配置，下面按当前画布整理。"
FALLBACK_NOTE = "模型没有返回可用结果，已改用本机回复。"

_ACTION_TYPES = {
    "update_task_prompt",
    "switch_task_type",
    "enqueue_tasks",
    "trigger_videos",
    "localize_sku",
    "build_workflow",
}
_SAFE_AREAS = {"left", "right", "top", "bottom", "none"}
_LANGS = {"en", "zh", "fr", "de", "ar", "ru"}
_TASK_TYPES = {"main", "scene", "detail", "video"}
_RATIOS = {"1:1", "4:3", "3:4", "16:9", "9:16"}
_TASK_PATCH_KEYS = {
    "positive_prompt",
    "camera_movement",
    "safe_area",
    "aspect_ratio",
    "overlay_copy_title",
    "overlay_copy_sub",
    "enqueue",
}
_NODE_PATCH_KEYS = {
    "label",
    "promptText",
    "systemPrompt",
    "userTemplate",
    "field",
    "operator",
    "value",
    "codeBody",
    "method",
    "endpointUrl",
    "targetLang",
    "copyStyle",
    "triggerMode",
    "cronExpr",
    "exportProvider",
    "mergeMode",
}


def provider_ready() -> bool:
    settings = get_settings()
    if settings.vlm_provider.lower() == "local":
        return bool(settings.local_vlm_base_url.strip()) and bool(
            settings.local_vlm_model.strip()
        )
    if settings.vlm_provider.lower() == "openai":
        return usable_secret(settings.openai_api_key)
    if settings.vlm_provider.lower() == "deepseek":
        return usable_secret(settings.deepseek_api_key)
    return usable_secret(settings.gemini_api_key)


def env_status() -> dict[str, Any]:
    settings = get_settings()
    ready = provider_ready()
    provider = settings.vlm_provider.lower()
    execution = {
        "offline": "local-preview",
        "local": "comfy-local",
        "serverless": "comfy-serverless",
    }.get(settings.comfyui_mode.lower(), f"comfy-{settings.comfyui_mode.lower()}")
    return {
        "gemini": ready and provider == "gemini",
        "openai": ready and provider == "openai",
        "deepseek": ready and provider == "deepseek",
        "local": ready and provider == "local",
        "providerReady": ready,
        "planner": "configured-vlm" if ready else "local",
        "execution": execution,
        "note": "" if ready else "模型服务未配置或不可用，对话、体检和节点助手使用本机回复。",
    }


async def complete_json(system: str, user: str) -> dict[str, Any] | None:
    """向已配置的 VLM 要一份 JSON。失败时返回 None，不把密钥写进结果。"""
    if not provider_ready():
        return None
    settings = get_settings()
    try:
        if settings.vlm_provider.lower() in {"openai", "deepseek", "local"}:
            raw = await _openai_json(system, user)
        else:
            raw = await _gemini_json(system, user)
        data = json.loads(_slice_json(raw))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _slice_json(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        return text[start : end + 1]
    return text or "{}"


async def _openai_json(system: str, user: str) -> str:
    settings = get_settings()
    provider = settings.vlm_provider.lower()
    base_url = (
        settings.deepseek_base_url
        if provider == "deepseek"
        else (
            settings.local_vlm_base_url
            if provider == "local"
            else settings.openai_base_url
        )
    )
    api_key = (
        settings.deepseek_api_key
        if provider == "deepseek"
        else (
            settings.local_vlm_api_key
            if provider == "local"
            else settings.openai_api_key
        )
    )
    model = (
        settings.deepseek_qa_model
        if provider == "deepseek"
        else (
            settings.local_vlm_qa_model
            if provider == "local"
            else settings.openai_qa_model
        )
    )
    async with local_model_lease(base_url, 40.0):
        async with httpx.AsyncClient(timeout=40.0) as client:
            response = await client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": model,
                    "temperature": 0.2,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                },
            )
            response.raise_for_status()
            return str(response.json()["choices"][0]["message"]["content"])


async def _gemini_json(system: str, user: str) -> str:
    from google import genai
    from google.genai import types

    settings = get_settings()
    client = genai.Client(api_key=settings.gemini_api_key)
    response = await client.aio.models.generate_content(
        model=settings.vlm_qa_model,
        contents=user,
        config=types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            temperature=0.2,
        ),
    )
    return response.text or "{}"


def _sku_brief(sku: dict[str, Any] | None, brand: dict[str, Any] | None) -> str:
    sku = sku or {}
    brand = brand or {}
    points = sku.get("selling_points") or []
    if not isinstance(points, list):
        points = []
    return (
        f"SKU {sku.get('sku_code') or ''} · {sku.get('product_name') or '未命名产品'}。"
        f"卖点：{'；'.join(str(item) for item in points[:4]) or '未填'}。"
        f"品牌：{brand.get('name') or '未绑定'}，布光 {brand.get('lighting_style') or '未设'}。"
    )


def _clean_prompt(text: str) -> str:
    prompt = " ".join(str(text or "").replace('"', " ").split())
    lowered = prompt.lower()
    if "no letters" not in lowered and "no watermark" not in lowered:
        prompt = f"{prompt}, empty safe area, no letters, no watermark".strip(" ,")
    return prompt[:700]


def _sanitize_actions(actions: Any, task_ids: set[str]) -> list[dict[str, Any]]:
    if not isinstance(actions, list):
        return []
    cleaned: list[dict[str, Any]] = []
    for item in actions[:6]:
        if not isinstance(item, dict) or item.get("type") not in _ACTION_TYPES:
            continue
        action: dict[str, Any] = {
            "type": item["type"],
            "summary": str(item.get("summary") or "按对话调整当前 SKU")[:120],
        }
        ids = item.get("task_ids")
        if isinstance(ids, list):
            action["task_ids"] = [str(task_id) for task_id in ids if str(task_id) in task_ids][:8]
        if isinstance(item.get("positive_prompt"), str):
            action["positive_prompt"] = _clean_prompt(item["positive_prompt"])
        if item.get("safe_area") in _SAFE_AREAS:
            action["safe_area"] = item["safe_area"]
        if isinstance(item.get("camera_movement"), str):
            action["camera_movement"] = item["camera_movement"][:160]
        if isinstance(item.get("overlay_copy_title"), str):
            action["overlay_copy_title"] = item["overlay_copy_title"][:80]
        if isinstance(item.get("overlay_copy_sub"), str):
            action["overlay_copy_sub"] = item["overlay_copy_sub"][:120]
        if item.get("task_type") in _TASK_TYPES:
            action["task_type"] = item["task_type"]
        if item.get("target_lang") in _LANGS:
            action["target_lang"] = item["target_lang"]
        if isinstance(item.get("copy_style"), str):
            action["copy_style"] = item["copy_style"][:40]
        if isinstance(item.get("workflow_prompt"), str):
            action["workflow_prompt"] = item["workflow_prompt"][:400]
        if item.get("workflow_mode") in {"replace", "append"}:
            action["workflow_mode"] = item["workflow_mode"]
        cleaned.append(action)
    return cleaned


def _sanitize_task_patch(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    patch: dict[str, Any] = {}
    if isinstance(raw.get("positive_prompt"), str) and raw["positive_prompt"].strip():
        patch["positive_prompt"] = _clean_prompt(raw["positive_prompt"])
    if isinstance(raw.get("camera_movement"), str):
        patch["camera_movement"] = raw["camera_movement"][:160]
    if raw.get("safe_area") in _SAFE_AREAS:
        patch["safe_area"] = raw["safe_area"]
    if raw.get("aspect_ratio") in _RATIOS:
        patch["aspect_ratio"] = raw["aspect_ratio"]
    if isinstance(raw.get("overlay_copy_title"), str):
        patch["overlay_copy_title"] = raw["overlay_copy_title"][:80]
    if isinstance(raw.get("overlay_copy_sub"), str):
        patch["overlay_copy_sub"] = raw["overlay_copy_sub"][:120]
    if raw.get("enqueue") is True:
        patch["enqueue"] = True
    return {key: value for key, value in patch.items() if key in _TASK_PATCH_KEYS} or None


def _sanitize_node_patch(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return None
    if not isinstance(raw, dict):
        return None
    patch: dict[str, Any] = {}
    for key in _NODE_PATCH_KEYS:
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            patch[key] = value[:1200]
    return patch or None


def _clean_spec(raw: Any, fallback: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict) or not isinstance(raw.get("tasks"), list):
        return fallback
    tasks = []
    for item in raw["tasks"][:12]:
        if not isinstance(item, dict):
            continue
        task_type = item.get("task_type") if item.get("task_type") in _TASK_TYPES else "scene"
        tasks.append(
            {
                "task_type": task_type,
                "title": str(item.get("title") or task_type)[:40],
                "positive_prompt": _clean_prompt(str(item.get("positive_prompt") or "product photo")),
                "camera_movement": item.get("camera_movement") if task_type == "video" else None,
                "safe_area": item.get("safe_area") if item.get("safe_area") in _SAFE_AREAS else "left",
                "overlay_copy_title": str(item.get("overlay_copy_title") or "")[:40],
                "overlay_copy_sub": str(item.get("overlay_copy_sub") or "")[:80],
            }
        )
    if not tasks:
        return fallback
    spec = dict(fallback)
    spec["workflow_name"] = str(raw.get("workflow_name") or fallback.get("workflow_name") or "对话工作流")[:80]
    spec["summary"] = str(raw.get("summary") or fallback.get("summary") or "")[:180]
    spec["tasks"] = tasks
    return spec


async def canvas_agent_turn(
    message: str,
    tasks: list[dict],
    sku: dict[str, Any] | None = None,
    brand: dict[str, Any] | None = None,
    history: list[dict] | None = None,
) -> dict[str, Any]:
    local = agent_reply(message, tasks)
    local["reply"] = f"{LOCAL_NOTE}{local['reply']}"
    local["source"] = "local"
    if not provider_ready():
        return local
    task_ids = {str(task.get("id")) for task in tasks}
    digest = [
        {
            "id": task.get("id"),
            "type": task.get("task_type"),
            "title": task.get("title"),
            "status": task.get("status"),
        }
        for task in tasks[:12]
    ]
    recent = ""
    if isinstance(history, list):
        recent = "\n".join(
            f"{item.get('role')}: {item.get('content')}"
            for item in history[-6:]
            if isinstance(item, dict)
        )
    data = await complete_json(
        "你是跨境电商视觉工作台的画布助手。只输出 JSON："
        '{"reply":"中文","actions":[{"type":"update_task_prompt|switch_task_type|enqueue_tasks|trigger_videos|localize_sku|build_workflow",'
        '"task_ids":[],"summary":"","positive_prompt":"","safe_area":"left|right|top|bottom|none",'
        '"target_lang":"en|zh|fr|de|ar|ru","workflow_prompt":"","workflow_mode":"replace|append"}]}。'
        "positive_prompt 禁止要求画面生成文字、标志或水印。视频动作只用 trigger_videos，不要直接入队。",
        f"{_sku_brief(sku, brand)}\n节点：{json.dumps(digest, ensure_ascii=False)}\n{recent}\n用户：{message}",
    )
    if not data or not isinstance(data.get("reply"), str) or not data["reply"].strip():
        local["reply"] = FALLBACK_NOTE + local["reply"]
        return local
    return {
        "reply": data["reply"].strip()[:600],
        "actions": _sanitize_actions(data.get("actions"), task_ids),
        "source": "vlm",
    }


async def checkup_turn(tasks: list[dict], sku: dict[str, Any] | None = None) -> dict[str, Any]:
    local = checkup(tasks)
    local["summary"] = f"{LOCAL_NOTE}{local['summary']}"
    local["source"] = "local"
    if not provider_ready():
        return local
    valid = {str(task.get("id")) for task in tasks}
    data = await complete_json(
        "你是画布体检员。只输出 JSON："
        '{"score":0,"summary":"中文","issues":[{"id":"","severity":"high|medium|low","task_id":"",'
        '"category":"consistency|layout|copy|qa|video","issue":"","suggestion":"",'
        '"auto_fix":{"safe_area":"left|right|top|bottom|none","enqueue":false}}]}。'
        "阿语建议右侧留白。不要建议把文字画进底图。",
        f"{_sku_brief(sku, None)}\n节点：{json.dumps([{k: task.get(k) for k in ('id','task_type','title','status','qa_score')} for task in tasks[:12]], ensure_ascii=False)}",
    )
    issues = data.get("issues") if isinstance(data, dict) else None
    if not isinstance(issues, list):
        local["summary"] = FALLBACK_NOTE + local["summary"]
        return local
    cleaned = []
    for index, item in enumerate(issues[:6]):
        if not isinstance(item, dict):
            continue
        task_id = str(item.get("task_id") or "")
        cleaned.append(
            {
                "id": str(item.get("id") or f"chk-{index}"),
                "severity": item.get("severity") if item.get("severity") in {"high", "medium", "low"} else "low",
                "task_id": task_id if task_id in valid else None,
                "category": item.get("category") if item.get("category") in {"consistency", "layout", "copy", "qa", "video"} else "qa",
                "issue": str(item.get("issue") or "需要再看一眼")[:160],
                "suggestion": str(item.get("suggestion") or "先改留白或提示词")[:160],
                "auto_fix": _sanitize_task_patch(item.get("auto_fix")),
            }
        )
    score = data.get("score") if isinstance(data, dict) else None
    try:
        numeric = max(0, min(100, int(float(score))))
    except (TypeError, ValueError):
        numeric = local["score"]
    return {
        "score": numeric,
        "summary": str(data.get("summary") or local["summary"])[:240],
        "issues": cleaned,
        "source": "vlm",
    }


def local_node_chat(body: dict[str, Any]) -> dict[str, Any]:
    label = str(body.get("label") or "节点")
    message = str(body.get("message") or body.get("text") or "").strip()
    node_type = str(body.get("nodeType") or "")
    data = body.get("nodeData") if isinstance(body.get("nodeData"), dict) else {}
    task_patch: dict[str, Any] | None = None
    node_patch: dict[str, Any] | None = None
    summary = "可应用到当前节点"
    if node_type == "renderNode" or body.get("taskId"):
        patch: dict[str, Any] = {}
        if "右" in message or "阿语" in message or "rtl" in message.lower():
            patch["safe_area"] = "right"
        elif "顶" in message or "上" in message:
            patch["safe_area"] = "top"
        elif "底" in message or "下" in message:
            patch["safe_area"] = "bottom"
        elif "左" in message:
            patch["safe_area"] = "left"
        if any(word in message for word in ("高光", "金属", "质感", "摄影")):
            patch["positive_prompt"] = _clean_prompt(
                "Commercial product photograph, crisp metal highlights, controlled studio light, clean empty margin"
            )
        if any(word in message for word in ("标题", "卖点", "文案")):
            current = str(data.get("overlay_copy_title") or label)
            patch["overlay_copy_title"] = current[:12] or "核心卖点"
            patch["overlay_copy_sub"] = "留白区短句，不进底图"
        task_patch = patch or None
        summary = "已整理画面或留白修改"
    elif node_type == "conditionNode":
        if "阿" in message or "ar" in message.lower():
            node_patch = {"field": "copy_lang", "operator": "==", "value": "ar"}
        else:
            node_patch = {"field": "qa_score", "operator": ">=", "value": "8.5"}
        summary = "已写成可试运行的条件"
    elif node_type in {"promptNode", "llmNode"}:
        base = str(data.get("promptText") or data.get("userTemplate") or "product photo")
        extra = " empty safe area, no letters, no watermark"
        if "高端" in message or "摄影" in message:
            base = "Editorial luxury product photograph, soft directional light, clean negative space"
        node_patch = {"promptText": _clean_prompt(base + extra), "userTemplate": _clean_prompt(base + extra)}
        summary = "已改成不含文字的画面描述"
    else:
        node_patch = {"label": label}
        summary = "已保留节点名称，可继续改参数"
    reply = f"{LOCAL_NOTE}「{label}」按「{message[:80]}」准备了一处修改。"
    return {
        "reply": reply,
        "summary": summary,
        "task_patch": task_patch,
        "node_data_patch": node_patch,
        "source": "local",
    }


async def chat_with_node(body: dict[str, Any], sku: dict[str, Any] | None = None) -> dict[str, Any]:
    message = str(body.get("message") or "").strip()
    if not message:
        history = body.get("history") if isinstance(body.get("history"), list) else []
        if history and isinstance(history[-1], dict):
            message = str(history[-1].get("content") or "").strip()
    if not message:
        raise ValueError("请输入对话指令")
    payload = {**body, "message": message}
    local = local_node_chat(payload)
    if not provider_ready():
        return local
    data = await complete_json(
        "你是单个画布节点的配置助手。只输出 JSON："
        '{"reply":"中文","summary":"","task_patch":{"positive_prompt":"","safe_area":"left|right|top|bottom|none",'
        '"overlay_copy_title":"","overlay_copy_sub":"","aspect_ratio":"1:1","enqueue":false},'
        '"node_data_patch":{"promptText":"","field":"","operator":"","value":"","codeBody":""}}。'
        "咨询时两个 patch 用 null。positive_prompt 禁止画面文字。codeBody 只能是 return 表达式，不要函数调用。",
        f"{_sku_brief(sku, None)}\n节点 {payload.get('nodeType')} {payload.get('label')}："
        f"{json.dumps(payload.get('nodeData') or {}, ensure_ascii=False)[:1200]}\n用户：{message}",
    )
    if not data or not isinstance(data.get("reply"), str) or not data["reply"].strip():
        local["reply"] = FALLBACK_NOTE + local["reply"]
        return local
    return {
        "reply": data["reply"].strip()[:600],
        "summary": str(data.get("summary") or "")[:160] or None,
        "task_patch": _sanitize_task_patch(data.get("task_patch")),
        "node_data_patch": _sanitize_node_patch(data.get("node_data_patch") or data.get("node_data_patch_json")),
        "source": "vlm",
    }


async def choose_workflow_spec(prompt: str, product_name: str) -> dict[str, Any]:
    local = spec_from_prompt(prompt, product_name) or standard_matrix_spec(product_name)
    if not provider_ready():
        return local
    data = await complete_json(
        "你是工作流架构师。只输出 JSON："
        '{"workflow_name":"","summary":"","tasks":[{"task_type":"main|scene|detail|video","title":"",'
        '"positive_prompt":"","safe_area":"left|right|top|bottom|none","overlay_copy_title":"",'
        '"overlay_copy_sub":"","camera_movement":""}]}。'
        "视频不要自动开拍。positive_prompt 禁止画面文字。不要编造店铺网址。",
        f"产品：{product_name}\n需求：{prompt}",
    )
    spec = _clean_spec(data, local)
    for key in ("include_source", "include_brand", "include_planner", "include_translate", "include_export"):
        if key not in spec:
            spec[key] = local.get(key, False)
    return spec


async def architect_dialog(messages: list[dict], product_name: str) -> dict[str, Any]:
    local = architect_turn(messages, product_name)
    local["assistant_message"] = f"{LOCAL_NOTE}{local['assistant_message']}"
    local["source"] = "local"
    if not provider_ready():
        return local
    last = ""
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == "user":
            last = str(message.get("content") or "")
            break
    data = await complete_json(
        "你是工作流架构师。只输出 JSON："
        '{"stage":"clarifying|ready","assistant_message":"中文","ready_to_build":false,'
        '"proposed_spec":{"workflow_name":"","summary":"","tasks":[{"task_type":"main|scene|detail|video",'
        '"title":"","positive_prompt":"","safe_area":"left","overlay_copy_title":"","overlay_copy_sub":""}]}}。'
        "信息不够时 ready_to_build=false 且 proposed_spec=null。视频任务不要自动开拍。",
        f"产品：{product_name}\n用户：{last}",
    )
    if not data or not isinstance(data.get("assistant_message"), str):
        local["assistant_message"] = FALLBACK_NOTE + local["assistant_message"]
        return local
    ready = bool(data.get("ready_to_build")) and isinstance(data.get("proposed_spec"), dict)
    spec = _clean_spec(data.get("proposed_spec"), local.get("proposed_spec") or {}) if ready else None
    if ready and not spec.get("tasks"):
        ready = False
        spec = None
    return {
        "stage": "ready" if ready else "clarifying",
        "assistant_message": data["assistant_message"].strip()[:500],
        "checklist": local.get("checklist") or [],
        "questions": [] if ready else local.get("questions") or [],
        "capability_gaps": [],
        "proposed_spec": spec,
        "ready_to_build": ready,
        "source": "vlm",
    }


async def optimize_copy(skill: dict[str, Any], goal: str) -> dict[str, str]:
    goal = goal.strip() or "更适合留白排版"
    current = str(skill.get("instructions") or "").strip()
    local_instructions = f"{current}\n优化目标：{goal}。底图不写文字，卖点只放安全区。".strip()
    local = {
        "description": str(skill.get("description") or "")[:240],
        "instructions": local_instructions[:4000],
        "changelog": f"本机回复：补充了目标「{goal}」。",
        "source": "local",
    }
    if not provider_ready():
        return local
    data = await complete_json(
        "你在优化一条视觉技能说明。只输出 JSON："
        '{"description":"","instructions":"","changelog":""}。'
        "指令必须可执行，禁止要求把文字画进底图，不要包含密钥。",
        f"名称：{skill.get('name')}\n现有指令：{current[:1500]}\n目标：{goal}",
    )
    instructions = str((data or {}).get("instructions") or "").strip()
    if not data or not instructions:
        local["changelog"] = FALLBACK_NOTE + local["changelog"]
        return local
    return {
        "description": str(data.get("description") or local["description"])[:240],
        "instructions": instructions[:4000],
        "changelog": str(data.get("changelog") or "已按模型收紧技能指令")[:240],
        "source": "vlm",
    }


async def dream_copy(mode: str, signal: str) -> dict[str, Any]:
    dreaming = mode != "hermes_evolution"
    local_memory = {
        "tier": "episodic" if dreaming else "procedural",
        "scope": "global",
        "title": "本轮质检习惯" if dreaming else "本轮进化复盘",
        "content": f"{LOCAL_NOTE}{signal} 失败格先改留白和提示词，再重跑。视频等静帧通过后再放行。",
        "confidence": 0.6,
        "source": "dream_consolidation" if dreaming else "hermes_evolution",
        "pinned": False,
    }
    local_proposal = {
        "kind": "upgrade_skill",
        "title": "把留白规则写进视觉技能",
        "rationale": f"{signal} 文字应该留在安全区，而不是画进底图。",
        "proposed_instructions": "主图左侧或阿语右侧留白。底图提示词禁止文字、标志和水印。",
        "status": "pending",
    }
    if not provider_ready():
        return {"memory": local_memory, "proposal": local_proposal, "summary": local_memory["content"], "source": "local"}
    data = await complete_json(
        "你在整理工作台记忆。只输出 JSON："
        '{"memory":{"title":"","content":""},"proposal":{"title":"","rationale":"","proposed_instructions":""},"summary":""}。'
        "不要编造外部店铺，不要写密钥。",
        f"模式：{mode}\n信号：{signal}",
    )
    memory = data.get("memory") if isinstance(data, dict) else None
    proposal = data.get("proposal") if isinstance(data, dict) else None
    if not isinstance(memory, dict) or not str(memory.get("content") or "").strip():
        return {
            "memory": local_memory,
            "proposal": local_proposal,
            "summary": FALLBACK_NOTE + local_memory["content"],
            "source": "local",
        }
    return {
        "memory": {
            **local_memory,
            "title": str(memory.get("title") or local_memory["title"])[:80],
            "content": str(memory["content"])[:500],
        },
        "proposal": {
            **local_proposal,
            "title": str((proposal or {}).get("title") or local_proposal["title"])[:80],
            "rationale": str((proposal or {}).get("rationale") or local_proposal["rationale"])[:240],
            "proposed_instructions": str((proposal or {}).get("proposed_instructions") or local_proposal["proposed_instructions"])[:800],
        },
        "summary": str((data or {}).get("summary") or memory["content"])[:240],
        "source": "vlm",
    }


async def enrich_logic_node(body: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    if result.get("status") != "ok" or str(body.get("nodeType") or "") not in {"promptNode", "llmNode"}:
        return result
    if not provider_ready():
        updated = dict(result)
        updated["summary"] = f"{LOCAL_NOTE}{updated.get('summary') or ''}"
        updated["source"] = "local"
        return updated
    data = await complete_json(
        '把节点内容整理成一条商业摄影提示词。只输出 JSON：{"summary":"中文","prompt":""}。'
        "prompt 使用英文，禁止画面文字、标志和水印。",
        json.dumps(
            {
                "label": body.get("label"),
                "nodeData": body.get("nodeData") or {},
                "upstream": body.get("upstreamOutputs") or {},
                "rendered_prompt": result.get("output"),
            },
            ensure_ascii=False,
        )[:1500],
    )
    prompt = str((data or {}).get("prompt") or "").strip()
    if not prompt:
        updated = dict(result)
        updated["summary"] = FALLBACK_NOTE + str(updated.get("summary") or "")
        return updated
    return {
        **result,
        "summary": str(data.get("summary") or "已用模型整理画面描述")[:160],
        "output": {"prompt": _clean_prompt(prompt)},
        "base_summary": result.get("summary"),
        "base_output": result.get("output"),
        "source": "vlm",
    }
