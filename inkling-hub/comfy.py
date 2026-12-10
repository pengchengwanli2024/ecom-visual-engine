"""ComfyUI bridge: chat-driven image and video generation on the local A6000.

VRAM is shared with llama-server, so every job leases the GPU from gpu-broker
(which stops llama), renders, then hands the GPU back. Prompts are rewritten by
the local LLM first, with a template fallback.
"""
from __future__ import annotations

import asyncio
import json
import os
import random
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, Optional

import httpx

BASE_DIR = Path(__file__).resolve().parent
WORKFLOW_DIR = BASE_DIR / "workflows"
UPLOAD_DIR = Path(os.environ.get("HUB_DATA_DIR", BASE_DIR / "data")) / "uploads"

COMFY_BASE = os.environ.get("HUB_COMFY_BASE", "http://127.0.0.1:8188").rstrip("/")
BROKER_BASE = os.environ.get("HUB_BROKER_BASE", "http://127.0.0.1:8090").rstrip("/")
LLAMA_BASE = os.environ.get("HUB_LLAMA_BASE", "http://127.0.0.1:8080").rstrip("/")
LLAMA_HEALTH = LLAMA_BASE + "/health"
COMFY_OUTPUT = Path(os.environ.get("HUB_COMFY_OUTPUT", "/opt/ComfyUI/output"))
COMFY_INPUT = Path(os.environ.get("HUB_COMFY_INPUT", "/opt/ComfyUI/input"))

STYLE_PRESETS = {
    "product": "commercial product photography, clean seamless background, controlled studio softbox lighting, crisp material texture, catalog quality",
    "lifestyle": "lifestyle photography, natural window light, lived-in context, shallow depth of field, warm neutral palette",
    "cinematic": "cinematic still, anamorphic look, dramatic side light, volumetric haze, film grain, teal and amber grade",
    "minimal": "minimalist composition, generous negative space, single subject, muted tones, precise geometric framing",
    "poster": "editorial poster art, bold graphic composition, high contrast, deliberate color blocking",
}

MOTION_PRESETS = {
    "product": "slow dolly-in on the product, subtle parallax, soft studio light sweep, stable framing, 24fps, no text overlays",
    "lifestyle": "gentle handheld drift, natural light shifts, shallow focus breathing, candid atmosphere, 24fps",
    "cinematic": "slow cinematic push-in, controlled rack focus, atmospheric haze movement, 24fps, filmic contrast",
    "minimal": "locked-off frame with a slow lateral slide, restrained motion, clean background, 24fps",
    "poster": "slow vertical reveal, geometric parallax, high contrast light sweep, 24fps",
}


class ComfyError(RuntimeError):
    pass


def _load_workflow(name: str, values: dict[str, Any]) -> dict[str, Any]:
    path = WORKFLOW_DIR / (name + ".json")
    if not path.exists():
        raise ComfyError("workflow not found: %s" % name)
    raw = json.loads(path.read_text(encoding="utf-8"))
    bindings = raw.pop("_meta_bindings", {})
    for key, value in values.items():
        target = bindings.get(key)
        if target and len(target) == 2 and target[0] in raw and value is not None:
            node = raw[target[0]]
            if isinstance(node, dict) and isinstance(node.get("inputs"), dict):
                node["inputs"][target[1]] = value
    return raw


async def _lease(owner: str, ttl: int = 900) -> None:
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=3.0, read=60.0, write=5.0, pool=5.0)) as client:
            await client.post(BROKER_BASE + "/lease", json={"owner": owner, "ttl": ttl})
    except Exception as exc:
        raise ComfyError("GPU 租约失败：%s" % exc) from exc


async def _wait_llama(timeout: float = 120.0) -> bool:
    deadline = time.time() + timeout
    async with httpx.AsyncClient(timeout=3.0) as client:
        while time.time() < deadline:
            try:
                if (await client.get(LLAMA_HEALTH)).status_code == 200:
                    return True
            except Exception:
                pass
            await asyncio.sleep(1.5)
    return False


async def release_gpu() -> None:
    """Hand the GPU back to the LLM while keeping ComfyUI warm (KEEP_COMFY=1)."""
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=3.0, read=90.0, write=5.0, pool=5.0)) as client:
            await client.post(BROKER_BASE + "/lease", json={"owner": "llm", "ttl": 0})
    except Exception:
        pass
    await _wait_llama()


def _collect_outputs(data: dict) -> list[str]:
    names: list[str] = []
    for node_output in (data.get("outputs") or {}).values():
        if not isinstance(node_output, dict):
            continue
        for items in node_output.values():
            if not isinstance(items, list):
                continue
            for item in items:
                if isinstance(item, dict) and item.get("filename"):
                    names.append(str(item["filename"]))
    return names


async def _run(workflow: dict[str, Any], timeout: float) -> tuple[str, str]:
    client_id = uuid.uuid4().hex
    async with httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0)) as client:
        resp = await client.post(COMFY_BASE + "/prompt", json={"prompt": workflow, "client_id": client_id})
    if resp.status_code >= 400:
        raise ComfyError("ComfyUI 拒绝任务：%s" % resp.text[:200])
    prompt_id = resp.json().get("prompt_id")
    if not prompt_id:
        raise ComfyError("ComfyUI 未返回 prompt_id")

    deadline = time.time() + timeout
    async with httpx.AsyncClient(timeout=10.0) as client:
        while time.time() < deadline:
            await asyncio.sleep(2.0)
            hist = await client.get(COMFY_BASE + "/history/" + prompt_id)
            if hist.status_code >= 400:
                continue
            data = hist.json().get(prompt_id) or {}
            if (data.get("status") or {}).get("status_str", "") == "error":
                raise ComfyError("ComfyUI 执行失败")
            names = _collect_outputs(data)
            if names:
                return prompt_id, names[0]
    raise ComfyError("等待渲染超时（%d 秒）" % int(timeout))


def _save_upload(filename: str) -> Path:
    source = COMFY_OUTPUT / filename
    if not source.exists():
        raise ComfyError("找不到输出文件：%s" % filename)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    suffix = Path(filename).suffix.lower() or ".bin"
    target = UPLOAD_DIR / (uuid.uuid4().hex + suffix)
    shutil.copyfile(source, target)
    return target


async def enhance_prompt(
    prompt: str,
    kind: str = "image",
    style: str = "product",
    timeout: float = 45.0,
    examples: Optional[list] = None,
) -> str:
    """Rewrite a short request into a production prompt for MiniMax H3.

    JSON mode keeps the model from narrating the task; failures fall back to a
    style template so generation never depends on the rewrite succeeding.
    """
    prompt = (prompt or "").strip()
    style = style if style in STYLE_PRESETS else "product"
    base = STYLE_PRESETS[style] if kind == "image" else MOTION_PRESETS[style]
    fallback = "%s, %s" % (prompt, base) if prompt else base

    if kind == "image":
        target = "a still image"
        focus = "subject and materials, composition, lighting, color, lens"
    else:
        target = "an image-to-video shot"
        focus = "subject and action, camera movement, lighting change, pacing"
    system = (
        "You write prompts for a commercial generative model. Turn the user's request into "
        + target + " prompt in English. Describe only " + focus + ". At most 90 words, one paragraph. "
        "Never mention the request, the user, or these rules. "
        'Return strict JSON: {"prompt": "<prompt>"} with no other keys.'
    )
    learned = ""
    if examples:
        learned = "Style references this user kept:\n" + "\n".join(
            "- %s => %s" % (item.get("original", "")[:60], item.get("enhanced", "")[:180])
            for item in examples[:2]
        ) + "\n\n"
    payload = {
        "model": os.environ.get("HUB_MODEL_ID", "inkling-2-mini"),
        "messages": [
            {"role": "system", "content": system + " Preferred style: " + base + "."},
            {"role": "user", "content": learned + "request: " + (prompt or "a clean commercial product shot")},
        ],
        "temperature": 0.4,
        "max_tokens": 600,
        "stream": False,
        "response_format": {"type": "json_object"},
        "chat_template_kwargs": {"enable_thinking": False},
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=3.0, read=timeout, write=5.0, pool=5.0)) as client:
            resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=payload)
        message = (resp.json().get("choices") or [{}])[0].get("message", {}) or {}
        raw = (message.get("content") or message.get("reasoning_content") or "").strip()
        text = ""
        try:
            text = str(json.loads(raw).get("prompt") or "")
        except Exception:
            match = re.search(r'"prompt"\s*:\s*"(.*)', raw, re.S)
            if match:
                text = match.group(1).rstrip('"\\')
        text = " ".join(text.replace("\\n", " ").split()).strip()
        lowered = text.lower()
        bad_starts = ("the user", "here", "sure", "certainly", "i ", "i'll", "this prompt", "request:", "{")
        if len(text) < 20 or lowered.startswith(bad_starts) or "the user wants" in lowered:
            return fallback
        return text[:900]
    except Exception:
        return fallback


async def generate_image(
    prompt: str,
    width: int = 1024,
    height: int = 1024,
    steps: int = 6,
    seed: Optional[int] = None,
    timeout: float = 420.0,
    style: str = "product",
    enhance: bool = True,
    examples: Optional[list] = None,
    cfg: float = 1.0,
    scheduler: str = "simple",
) -> dict[str, Any]:
    """Render one image through ComfyUI and return its public URL."""
    original = (prompt or "").strip()
    if not original:
        raise ComfyError("提示词为空")
    used = await enhance_prompt(original, "image", style, examples=examples) if enhance else original
    width = max(512, min(int(width), 1536))
    height = max(512, min(int(height), 1536))
    steps = max(2, min(int(steps), 30))
    seed = random.randint(1, 2**31 - 1) if seed is None else int(seed)
    workflow = _load_workflow("h3_t2i", {"prompt": used, "width": width, "height": height, "seed": seed,
                                        "steps": steps, "cfg": float(cfg), "scheduler": str(scheduler)})

    await _lease("comfy")
    try:
        prompt_id, filename = await _run(workflow, timeout)
        target = _save_upload(filename)
        return {
            "path": str(target),
            "url": "/api/uploads/" + target.name,
            "filename": filename,
            "prompt_id": prompt_id,
            "seed": seed,
            "width": width,
            "height": height,
            "kind": "image",
            "prompt_original": original,
            "prompt_used": used,
        }
    finally:
        await release_gpu()


def resolve_upload_image(image_path: str) -> Path:
    """将 /api/uploads/<name> 或上传目录内路径安全解析到 UPLOAD_DIR，阻止任意本地文件读取。"""
    raw = (image_path or "").strip()
    if not raw:
        raise ComfyError("首帧图片路径为空")
    upload_root = UPLOAD_DIR.resolve()
    if raw.startswith("/api/uploads/"):
        name = raw[len("/api/uploads/"):].split("?", 1)[0].split("#", 1)[0]
        if not name or "/" in name or "\\" in name or ".." in name:
            raise ComfyError("非法首帧图片路径")
        candidate = (upload_root / name).resolve()
    elif "/" not in raw and "\\" not in raw and ".." not in raw:
        candidate = (upload_root / raw).resolve()
    else:
        candidate = Path(raw).resolve()
    if not candidate.is_relative_to(upload_root) or candidate.parent != upload_root:
        raise ComfyError("首帧图片必须位于上传目录内")
    if not candidate.is_file():
        raise ComfyError("首帧图片不存在")
    return candidate


async def generate_video(
    prompt: str,
    image_path: str = "",
    seed: Optional[int] = None,
    timeout: float = 900.0,
    style: str = "product",
    enhance: bool = True,
    examples: Optional[list] = None,
    steps: int = 8,
    scheduler: str = "simple",
    sampler: str = "res_multistep",
) -> dict[str, Any]:
    """Image-to-video: animate a local image (or a freshly generated first frame)."""
    original = (prompt or "").strip()
    if not original:
        raise ComfyError("提示词为空")
    used = await enhance_prompt(original, "video", style, examples=examples) if enhance else original
    seed = random.randint(1, 2**31 - 1) if seed is None else int(seed)

    first_frame_path = image_path
    if not first_frame_path:
        still = await generate_image(original, 768, 768, 6, seed, style=style, enhance=False)
        first_frame_path = still["path"]
    source = resolve_upload_image(first_frame_path)
    COMFY_INPUT.mkdir(parents=True, exist_ok=True)
    comfy_name = "hub_" + uuid.uuid4().hex + ".png"
    shutil.copyfile(source, COMFY_INPUT / comfy_name)

    workflow = _load_workflow("i2v_video", {"prompt": used, "image_path": comfy_name, "seed": seed,
                                            "steps": max(2, min(int(steps), 40)),
                                            "scheduler": str(scheduler), "sampler": str(sampler)})
    await _lease("comfy")
    try:
        prompt_id, filename = await _run(workflow, timeout)
        target = _save_upload(filename)
        return {
            "path": str(target),
            "url": "/api/uploads/" + target.name,
            "filename": filename,
            "prompt_id": prompt_id,
            "seed": seed,
            "kind": "video",
            "prompt_original": original,
            "prompt_used": used,
        }
    finally:
        await release_gpu()



async def submit_image(
    prompt: str,
    width: int = 1024,
    height: int = 1024,
    steps: int = 6,
    style: str = "product",
    enhance: bool = True,
    seed: Optional[int] = None,
    examples: Optional[list] = None,
    timeout: float = 420.0,
) -> dict[str, Any]:
    """Queue one image in ComfyUI and return both the job id and the saved file."""
    return await generate_image(
        prompt, width=width, height=height, steps=steps, seed=seed,
        timeout=timeout, style=style, enhance=enhance, examples=examples,
    )
