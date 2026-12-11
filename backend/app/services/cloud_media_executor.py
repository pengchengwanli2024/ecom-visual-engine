"""Cloud-additive media executors & hybrid compute routing gateway.

Local models (Local ComfyUI, Local VLM / Ollama / LM Studio, Offline Preview)
always remain first-class citizens. This module adds Nano Banana cloud image
generation/editing (via google-genai) and Cloud Video adapters (Gemini Video /
Veo, Kling API, Seedance API) plus transparent Local-Free vs Cloud-Metered
routing helpers.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import logging
import time
import uuid
from typing import Any, Literal

import httpx
from PIL import Image

from app.config import get_settings, usable_secret
from app.services.storage import persist_remote_asset, store_bytes

logger = logging.getLogger(__name__)

ALLOWED_IMAGE_MODES = {"offline", "local", "serverless", "nano_banana", "gemini_image"}
ALLOWED_VIDEO_MODES = {
    "offline",
    "local",
    "serverless",
    "gemini_video",
    "kling_api",
    "seedance_api",
}
ALLOWED_ROUTING_POLICIES = {
    "local_batch",
    "cloud_flagship",
    "hybrid_draft_local_final_cloud",
}
ALLOWED_NANO_BANANA_MODELS = (
    "gemini-nano-banana-3",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
)
ALLOWED_CLOUD_VIDEO_PROVIDERS = (
    "gemini_video",
    "kling_api",
    "seedance_api",
)


class CloudMediaError(RuntimeError):
    """Cloud media execution error or output integrity violation."""


class CloudMediaUnavailable(CloudMediaError):
    """Cloud media provider is unavailable due to missing API key or endpoint."""


def normalize_image_mode(raw: str | None) -> str:
    """Maps 'gemini_image' -> 'nano_banana'; defaults unknown/blank safely."""
    value = str(raw or "").strip().lower()
    if value == "gemini_image":
        return "nano_banana"
    if value in {"offline", "local", "serverless", "nano_banana"}:
        return value
    return "local"


def normalize_video_mode(raw: str | None) -> str:
    """Normalizes video mode safely, defaulting unknown/blank to 'offline'."""
    value = str(raw or "").strip().lower()
    if value in ALLOWED_VIDEO_MODES:
        return value
    return "offline"


def is_cloud_image_ready(cfg: Any) -> bool:
    """Returns True if Nano Banana (Gemini) credentials are configured."""
    return usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))


def is_cloud_video_ready(cfg: Any, provider: str | None = None) -> bool:
    """Returns True if the requested (or any) cloud video provider is configured."""
    if provider is not None:
        prov = str(provider).strip().lower()
        if prov == "gemini_video":
            return usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
        if prov == "kling_api":
            return usable_secret(str(getattr(cfg, "kling_api_key", "") or "")) and bool(
                str(getattr(cfg, "kling_api_base_url", "") or "").strip()
            )
        if prov == "seedance_api":
            return usable_secret(str(getattr(cfg, "seedance_api_key", "") or "")) and bool(
                str(getattr(cfg, "seedance_api_base_url", "") or "").strip()
            )
        return False
    return any(is_cloud_video_ready(cfg, p) for p in ALLOWED_CLOUD_VIDEO_PROVIDERS)


def _local_fallback_mode(task_type: Literal["image", "video"], cfg: Any) -> str:
    comfy_url = str(getattr(cfg, "comfyui_base_url", "") or "").strip()
    if task_type == "image":
        env_mode = normalize_image_mode(getattr(cfg, "comfyui_mode", "local"))
        if env_mode == "offline":
            return "offline"
        return "local" if comfy_url else "offline"
    env_vmode = normalize_video_mode(getattr(cfg, "comfyui_video_mode", "offline"))
    if env_vmode == "offline":
        return "offline"
    return "local" if comfy_url else "offline"


def _preferred_cloud_video_provider(cfg: Any, eng: dict[str, Any]) -> str:
    pref = str(eng.get("video_mode_preference") or "inherit").strip().lower()
    if pref in ALLOWED_CLOUD_VIDEO_PROVIDERS:
        return pref
    configured_prov = str(eng.get("cloud_video_provider") or "").strip().lower()
    if configured_prov in ALLOWED_CLOUD_VIDEO_PROVIDERS:
        return configured_prov
    env_vmode = str(getattr(cfg, "comfyui_video_mode", "") or "").strip().lower()
    if env_vmode in ALLOWED_CLOUD_VIDEO_PROVIDERS:
        return env_vmode
    return "gemini_video"


def resolve_routed_mode(
    task_type: Literal["image", "video"],
    *,
    stage: Literal["draft", "final"] = "final",
    routing_policy: str | None = None,
    cfg: Any | None = None,
    engine_config: dict[str, Any] | None = None,
) -> str:
    """Pure hybrid compute routing resolver.

    - local_batch: prefers local ComfyUI if configured, else offline (zero cloud spend).
    - cloud_flagship: prefers nano_banana (image) / configured cloud video (video)
      if credentials are ready, else configured mode.
    - hybrid_draft_local_final_cloud: stage=='draft' -> local/offline;
      stage=='final' -> cloud if credentials ready else local/offline.
    """
    resolved_cfg = cfg if cfg is not None else get_settings()
    eng = engine_config if isinstance(engine_config, dict) else {}

    raw_policy = (
        routing_policy
        or eng.get("routing_policy")
        or getattr(resolved_cfg, "compute_routing_policy", "local_batch")
    )
    policy = str(raw_policy or "local_batch").strip().lower()
    if policy not in ALLOWED_ROUTING_POLICIES:
        policy = "local_batch"

    if task_type == "image":
        env_mode = normalize_image_mode(getattr(resolved_cfg, "comfyui_mode", "local"))
        pref = str(eng.get("image_mode_preference") or "inherit").strip().lower()
        if policy == "local_batch":
            if pref in {"local", "offline"}:
                return pref
            return _local_fallback_mode("image", resolved_cfg)
        if policy == "hybrid_draft_local_final_cloud":
            if stage == "draft":
                return _local_fallback_mode("image", resolved_cfg)
            if pref in {"local", "offline", "serverless"}:
                return pref
            return "nano_banana" if is_cloud_image_ready(resolved_cfg) else _local_fallback_mode("image", resolved_cfg)
        # cloud_flagship
        if pref != "inherit" and pref in ALLOWED_IMAGE_MODES:
            norm_pref = normalize_image_mode(pref)
            if norm_pref != "nano_banana":
                return norm_pref
            return "nano_banana" if is_cloud_image_ready(resolved_cfg) else env_mode
        return "nano_banana" if is_cloud_image_ready(resolved_cfg) else env_mode

    # task_type == "video"
    env_vmode = normalize_video_mode(getattr(resolved_cfg, "comfyui_video_mode", "serverless"))
    pref = str(eng.get("video_mode_preference") or "inherit").strip().lower()
    preferred_cloud = _preferred_cloud_video_provider(resolved_cfg, eng)

    if policy == "local_batch":
        if pref in {"local", "offline"}:
            return pref
        return _local_fallback_mode("video", resolved_cfg)

    if policy == "hybrid_draft_local_final_cloud":
        if stage == "draft":
            return _local_fallback_mode("video", resolved_cfg)
        if pref in {"local", "offline", "serverless"}:
            return pref
        if is_cloud_video_ready(resolved_cfg, preferred_cloud):
            return preferred_cloud
        return _local_fallback_mode("video", resolved_cfg)

    # cloud_flagship
    if pref != "inherit" and pref in {"local", "offline", "serverless"}:
        return pref
    if is_cloud_video_ready(resolved_cfg, preferred_cloud):
        return preferred_cloud
    return env_vmode


def compute_cost_transparency(
    cfg: Any,
    engine_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return transparent Local-Free vs Cloud-Metered compute metadata (never fabricated spend)."""
    eng = engine_config if isinstance(engine_config, dict) else {}
    raw_policy = eng.get("routing_policy") or getattr(cfg, "compute_routing_policy", "local_batch")
    policy = str(raw_policy or "local_batch").strip().lower()
    if policy not in ALLOWED_ROUTING_POLICIES:
        policy = "local_batch"

    effective_image = resolve_routed_mode("image", stage="final", routing_policy=policy, cfg=cfg, engine_config=eng)
    effective_video = resolve_routed_mode("video", stage="final", routing_policy=policy, cfg=cfg, engine_config=eng)
    nb_model = str(
        eng.get("nano_banana_model")
        or getattr(cfg, "nano_banana_model", ALLOWED_NANO_BANANA_MODELS[0])
        or ALLOWED_NANO_BANANA_MODELS[0]
    )
    cloud_vid = _preferred_cloud_video_provider(cfg, eng)

    if policy == "local_batch":
        billing_mode = "local_free"
        active_summary = "本地省钱批量：优先使用本机 ComfyUI / Local VLM，零云端扣费"
    elif policy == "hybrid_draft_local_final_cloud":
        billing_mode = "hybrid"
        if is_cloud_image_ready(cfg) or is_cloud_video_ready(cfg, cloud_vid):
            active_summary = "混合路由：初稿与批量探索走本地免费算力 (¥0)，终渲精修走云端旗舰模型"
        else:
            active_summary = "混合路由（当前未配置云端 Key，终渲自动回退本地/离线免费模式）"
    else:
        billing_mode = "cloud_metered"
        if is_cloud_image_ready(cfg) or is_cloud_video_ready(cfg, cloud_vid):
            active_summary = "云端旗舰精修：优先调用 Nano Banana 与云端视频模型按量计费直出"
        else:
            active_summary = "云端旗舰精修（未检测到有效云端 Key，自动保持本地/离线模式）"

    return {
        "billing_mode": billing_mode,
        "routing_policy": policy,
        "effective_image_mode": effective_image,
        "effective_video_mode": effective_video,
        "local_cost_label": "本地算力免费 (¥0 / 0 积分)",
        "cloud_image_estimate": f"Nano Banana ({nb_model}) · 云端按量计费（约 2 积分/图）",
        "cloud_video_estimate": f"Cloud Video ({cloud_vid}) · 云端按量计费（约 6–12 积分/条）",
        "active_summary": active_summary,
    }


def _detect_image_mime(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and len(data) >= 12 and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def _decode_possible_bytes(value: Any) -> bytes | None:
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    if isinstance(value, str) and value.strip():
        try:
            return base64.b64decode(value)
        except Exception:
            return None
    return None


def _extract_genai_image_bytes(response: Any) -> bytes | None:
    """Extract raw image bytes from google-genai GenerateContentResponse or GenerateImagesResponse."""
    if response is None:
        return None

    # 1. Candidates -> content -> parts -> inline_data.data
    candidates = response.get("candidates") if isinstance(response, dict) else getattr(response, "candidates", None)
    if candidates:
        for cand in candidates:
            content = cand.get("content") if isinstance(cand, dict) else getattr(cand, "content", None)
            parts = (content.get("parts") if isinstance(content, dict) else getattr(content, "parts", None)) if content else None
            if not parts:
                continue
            for part in parts:
                inline = part.get("inline_data") if isinstance(part, dict) else getattr(part, "inline_data", None)
                if inline is None:
                    continue
                mime = str((inline.get("mime_type") if isinstance(inline, dict) else getattr(inline, "mime_type", "")) or "")
                if mime and not mime.startswith("image/"):
                    continue
                raw = inline.get("data") if isinstance(inline, dict) else getattr(inline, "data", None)
                decoded = _decode_possible_bytes(raw)
                if decoded:
                    return decoded

    # 2. Direct top-level parts
    direct_parts = response.get("parts") if isinstance(response, dict) else getattr(response, "parts", None)
    if direct_parts:
        for part in direct_parts:
            inline = part.get("inline_data") if isinstance(part, dict) else getattr(part, "inline_data", None)
            if inline is None:
                continue
            raw = inline.get("data") if isinstance(inline, dict) else getattr(inline, "data", None)
            decoded = _decode_possible_bytes(raw)
            if decoded:
                return decoded

    # 3. GenerateImagesResponse.generated_images
    gen_images = (
        response.get("generated_images")
        if isinstance(response, dict)
        else getattr(response, "generated_images", None)
    )
    if gen_images:
        for item in gen_images:
            img_obj = item.get("image") if isinstance(item, dict) else getattr(item, "image", None)
            raw = (
                (img_obj.get("image_bytes") if isinstance(img_obj, dict) else getattr(img_obj, "image_bytes", None))
                if img_obj is not None
                else (item.get("image_bytes") if isinstance(item, dict) else getattr(item, "image_bytes", None))
            )
            decoded = _decode_possible_bytes(raw)
            if decoded:
                return decoded

    return None


def _validate_and_encode_png(raw_bytes: bytes) -> bytes:
    """Validate bytes with Pillow and normalize to lossless PNG (preserving RGBA alpha if present)."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img.load()
            has_alpha = "A" in img.getbands() or img.mode in {"RGBA", "LA"}
            converted = img.convert("RGBA" if has_alpha else "RGB")
            buf = io.BytesIO()
            converted.save(buf, format="PNG")
            return buf.getvalue()
    except Exception as exc:
        raise CloudMediaError(f"Nano Banana 返回的图像内容无效: {type(exc).__name__}") from exc


async def run_nano_banana_image_edit(
    image_bytes: bytes,
    prompt: str,
    *,
    model: str | None = None,
    reference_images: list[bytes] | None = None,
    timeout_seconds: int = 120,
    api_key: str | None = None,
    client: Any | None = None,
) -> tuple[bytes, str]:
    """Direct Nano Banana image edit/generation helper shared with polish.py and NanoBananaImageExecutor.

    1. Fails fast with CloudMediaUnavailable if usable_secret(api_key) is False (when no injected client).
    2. Calls google.genai.Client(api_key=...).aio.models.generate_content(
           model=resolved_model,
           contents=[prompt, Part.from_bytes(image_bytes, mime), *(ref parts)],
           config=types.GenerateContentConfig(response_modalities=['IMAGE', 'TEXT']),
       ) (with generate_images fallback for text-only generation).
    3. Extracts image bytes, validates & normalizes with Pillow.
    4. Enforces strict SHA-256 != source check (blocks silent no-op).
    5. Returns (output_png_bytes, resolved_model).
    """
    cfg = get_settings()
    resolved_key = api_key if api_key is not None else str(getattr(cfg, "gemini_api_key", "") or "")
    if client is None and not usable_secret(resolved_key):
        raise CloudMediaUnavailable("未配置有效 GEMINI_API_KEY，无法启用 Nano Banana 云端生图")

    resolved_model = (
        str(model or "").strip()
        or str(getattr(cfg, "nano_banana_model", ALLOWED_NANO_BANANA_MODELS[0]) or ALLOWED_NANO_BANANA_MODELS[0]).strip()
    )

    from google import genai
    from google.genai import types

    genai_client = client if client is not None else genai.Client(api_key=resolved_key)
    clean_prompt = (prompt or "").strip() or (
        "Commercial studio product photograph, crisp natural lighting, exact product geometry, clean background without text"
    )

    parts: list[Any] = [clean_prompt]
    if image_bytes:
        parts.append(types.Part.from_bytes(data=image_bytes, mime_type=_detect_image_mime(image_bytes)))
    for ref in (reference_images or [])[:4]:
        if ref:
            parts.append(types.Part.from_bytes(data=ref, mime_type=_detect_image_mime(ref)))

    raw_output: bytes | None = None
    try:
        async with asyncio.timeout(max(5, int(timeout_seconds))):
            resp = await genai_client.aio.models.generate_content(
                model=resolved_model,
                contents=parts,
                config=types.GenerateContentConfig(response_modalities=["IMAGE", "TEXT"]),
            )
            raw_output = _extract_genai_image_bytes(resp)
            if raw_output is None and not image_bytes and hasattr(genai_client.aio.models, "generate_images"):
                img_resp = await genai_client.aio.models.generate_images(
                    model=resolved_model,
                    prompt=clean_prompt,
                    config=types.GenerateImagesConfig(number_of_images=1),
                )
                raw_output = _extract_genai_image_bytes(img_resp)
    except CloudMediaError:
        raise
    except TimeoutError as exc:
        raise CloudMediaError(f"Nano Banana 云端生图超时 ({timeout_seconds}s)") from exc
    except Exception as exc:
        raise CloudMediaError(f"Nano Banana 云端生图调用失败: {type(exc).__name__}") from exc

    if not raw_output:
        raise CloudMediaError("Nano Banana 未返回可用图像数据")

    output_png = _validate_and_encode_png(raw_output)

    if image_bytes:
        source_sha = hashlib.sha256(image_bytes).hexdigest()
        raw_sha = hashlib.sha256(raw_output).hexdigest()
        out_sha = hashlib.sha256(output_png).hexdigest()
        if raw_sha == source_sha or out_sha == source_sha:
            raise CloudMediaError("Nano Banana 返回图像与原图 SHA-256 完全一致，已拦截无效空转输出")

    return output_png, resolved_model


def _extract_prompt_and_refs(workflow_payload: dict[str, Any]) -> tuple[str, str, list[str]]:
    """Extract (positive_prompt, negative_prompt, image_refs) from ComfyUI workflow JSON or flat dict."""
    if not isinstance(workflow_payload, dict):
        return "", "", []

    positive = str(workflow_payload.get("prompt") or workflow_payload.get("positive_prompt") or "").strip()
    negative = str(workflow_payload.get("negative_prompt") or "").strip()
    refs: list[str] = []

    for key in ("image_ref", "source_image", "first_frame"):
        val = workflow_payload.get(key)
        if isinstance(val, str) and val.strip():
            refs.append(val.strip())
    for list_key in ("image_refs", "reference_images"):
        val = workflow_payload.get(list_key)
        if isinstance(val, list):
            for item in val:
                if isinstance(item, str) and item.strip():
                    refs.append(item.strip())

    # Identify positive / negative node IDs from KSampler if present
    pos_node_id: str | None = None
    neg_node_id: str | None = None
    for node in workflow_payload.values():
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        if node.get("class_type") == "KSampler":
            pos_link = inputs.get("positive")
            neg_link = inputs.get("negative")
            if isinstance(pos_link, list) and pos_link:
                pos_node_id = str(pos_link[0])
            if isinstance(neg_link, list) and neg_link:
                neg_node_id = str(neg_link[0])
        if node.get("class_type") == "LoadImage":
            img_ref = inputs.get("image")
            if isinstance(img_ref, str) and img_ref.strip():
                refs.append(img_ref.strip())

    if not positive and pos_node_id and isinstance(workflow_payload.get(pos_node_id), dict):
        pos_text = (workflow_payload[pos_node_id].get("inputs") or {}).get("text")
        if isinstance(pos_text, str) and pos_text.strip():
            positive = pos_text.strip()
    if not negative and neg_node_id and isinstance(workflow_payload.get(neg_node_id), dict):
        neg_text = (workflow_payload[neg_node_id].get("inputs") or {}).get("text")
        if isinstance(neg_text, str) and neg_text.strip():
            negative = neg_text.strip()

    if not positive:
        for node_id, node in workflow_payload.items():
            if not isinstance(node, dict) or str(node_id) == neg_node_id:
                continue
            inputs = node.get("inputs")
            if not isinstance(inputs, dict):
                continue
            candidate_prompt = inputs.get("prompt") or inputs.get("text")
            if isinstance(candidate_prompt, str) and candidate_prompt.strip():
                positive = candidate_prompt.strip()
                break

    dedup_refs: list[str] = []
    for ref in refs:
        if ref not in dedup_refs:
            dedup_refs.append(ref)
    return positive, negative, dedup_refs


def _extract_video_params(workflow_payload: dict[str, Any]) -> tuple[str, int, str]:
    """Extract (aspect_ratio, duration_seconds, camera_movement) from workflow payload."""
    width = 0
    height = 0
    frames = 0
    camera_movement = str(workflow_payload.get("camera_movement") or "").strip()
    aspect = str(workflow_payload.get("aspect_ratio") or "").strip()
    duration_raw = workflow_payload.get("duration_sec") or workflow_payload.get("duration")

    for node in workflow_payload.values():
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        w = inputs.get("width") or inputs.get("target_width")
        h = inputs.get("height") or inputs.get("target_height")
        if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
            width, height = w, h
        length = inputs.get("length")
        if isinstance(length, int) and length > 0:
            frames = length

    if not aspect:
        if width and height:
            aspect = "9:16" if height > width else ("1:1" if width == height else "16:9")
        else:
            aspect = "16:9"

    duration_sec = 5
    if isinstance(duration_raw, (int, float)) and duration_raw > 0:
        duration_sec = max(3, min(15, int(round(duration_raw))))
    elif isinstance(duration_raw, str):
        digits = "".join(ch for ch in duration_raw if ch.isdigit())
        if digits:
            duration_sec = max(3, min(15, int(digits)))
    elif frames > 0:
        duration_sec = max(3, min(15, int(round(frames / 24.0))))

    return aspect, duration_sec, camera_movement


async def _persist_remote_media(url: str, persist: bool) -> str:
    if not persist or url.startswith(("/media/", "data:")):
        return url
    try:
        return await persist_remote_asset(url)
    except Exception as exc:
        cfg = get_settings()
        if str(getattr(cfg, "app_env", "development")).strip().lower() == "production":
            raise
        logger.info("keep origin cloud media url after persist miss: %s", type(exc).__name__)
        return url


class NanoBananaImageExecutor:
    """Conforms to RenderExecutor protocol for Nano Banana cloud image generation/editing."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        client: Any | None = None,
    ) -> None:
        cfg = get_settings()
        self.api_key = api_key if api_key is not None else str(getattr(cfg, "gemini_api_key", "") or "")
        self.model = (
            str(model or "").strip()
            or str(getattr(cfg, "nano_banana_model", ALLOWED_NANO_BANANA_MODELS[0]) or ALLOWED_NANO_BANANA_MODELS[0]).strip()
        )
        self._client = client
        if self._client is None and not usable_secret(self.api_key):
            raise CloudMediaUnavailable("未配置有效 GEMINI_API_KEY，无法启用 Nano Banana 云端生图")
        self._staged_images: dict[str, bytes] = {}
        self._staged_by_name: dict[str, bytes] = {}
        self._ref_order: list[str] = []

    async def upload_image(self, content: bytes, filename: str) -> str:
        ref = await store_bytes(filename, content, _detect_image_mime(content))
        self._staged_images[ref] = content
        self._staged_by_name[filename] = content
        if ref not in self._ref_order:
            self._ref_order.append(ref)
        return ref

    def _resolve_staged_images(self, workflow_refs: list[str]) -> tuple[bytes, list[bytes]]:
        ordered_bytes: list[bytes] = []
        seen_hashes: set[str] = set()

        def _append(blob: bytes | None) -> None:
            if not blob:
                return
            digest = hashlib.sha256(blob).hexdigest()
            if digest not in seen_hashes:
                seen_hashes.add(digest)
                ordered_bytes.append(blob)

        for ref in workflow_refs:
            _append(self._staged_images.get(ref) or self._staged_by_name.get(ref))
        for ref in self._ref_order:
            _append(self._staged_images.get(ref))

        if not ordered_bytes:
            return b"", []
        return ordered_bytes[0], ordered_bytes[1:5]

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
    ) -> str:
        positive, negative, refs = _extract_prompt_and_refs(workflow_payload)
        primary_bytes, extra_refs = self._resolve_staged_images(refs)

        prompt_parts = [
            positive or "Commercial hero product photograph, exact product geometry, clean studio light"
        ]
        if primary_bytes:
            prompt_parts.append(
                "Strictly preserve the primary product geometry, proportions, material texture, and authentic markings from the reference image without leaking text onto background props."
            )
        if negative:
            prompt_parts.append(f"Avoid: {negative}")
        combined_prompt = "\n".join(prompt_parts)

        output_png, _used_model = await run_nano_banana_image_edit(
            primary_bytes,
            combined_prompt,
            model=self.model,
            reference_images=extra_refs,
            timeout_seconds=timeout_seconds,
            api_key=self.api_key,
            client=self._client,
        )
        if persist:
            return await store_bytes("nano_banana_out.png", output_png, "image/png")
        return "data:image/png;base64," + base64.b64encode(output_png).decode("ascii")


def _extract_http_task_id(payload: dict[str, Any]) -> str | None:
    for key in ("task_id", "id", "run_id", "request_id"):
        if payload.get(key):
            return str(payload[key])
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    for key in ("task_id", "taskId", "id", "run_id"):
        if data.get(key):
            return str(data[key])
    return None


def _extract_http_video_url(payload: dict[str, Any]) -> str | None:
    for key in ("video_url", "output_url", "url", "fileUrl"):
        if isinstance(payload.get(key), str) and payload[key].strip():
            return payload[key].strip()
    content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    if isinstance(content.get("video_url"), str) and content["video_url"].strip():
        return content["video_url"].strip()
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    for key in ("video_url", "output_url", "url", "fileUrl"):
        if isinstance(data.get(key), str) and data[key].strip():
            return data[key].strip()
    task_result = data.get("task_result") if isinstance(data.get("task_result"), dict) else {}
    videos = task_result.get("videos")
    if isinstance(videos, list):
        for item in videos:
            if isinstance(item, dict) and isinstance(item.get("url"), str) and item["url"].strip():
                return item["url"].strip()
    results = data.get("results") or data.get("outputs") or payload.get("outputs")
    if isinstance(results, list):
        for item in results:
            if isinstance(item, dict):
                for key in ("video_url", "url", "fileUrl"):
                    if isinstance(item.get(key), str) and item[key].strip():
                        return item[key].strip()
    return None


def _parse_cloud_video_status(payload: dict[str, Any]) -> tuple[Literal["pending", "done", "failed"], str | None, str | None]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    statuses = {
        str(payload.get("status") or "").strip().lower(),
        str(data.get("task_status") or "").strip().lower(),
        str(data.get("taskStatus") or "").strip().lower(),
        str(data.get("status") or "").strip().lower(),
    } - {""}

    if statuses & {"failed", "error", "cancelled", "canceled", "rejected"}:
        msg = str(
            payload.get("error")
            or data.get("task_status_msg")
            or data.get("failedReason")
            or data.get("msg")
            or "云端视频任务失败"
        )
        return "failed", None, msg

    video_url = _extract_http_video_url(payload)
    if statuses & {"succeed", "succeeded", "success", "completed", "done"}:
        if not video_url:
            return "failed", None, "云端视频任务完成但未返回视频地址"
        return "done", video_url, None

    if video_url and not (statuses & {"submitted", "pending", "queued", "processing", "running", "starting"}):
        return "done", video_url, None

    return "pending", None, None


class CloudVideoExecutor:
    """Conforms to RenderExecutor protocol for gemini_video | kling_api | seedance_api."""

    def __init__(
        self,
        provider: Literal["gemini_video", "kling_api", "seedance_api"],
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        http: httpx.AsyncClient | None = None,
        client: Any | None = None,
    ) -> None:
        prov = str(provider or "").strip().lower()
        if prov not in ALLOWED_CLOUD_VIDEO_PROVIDERS:
            raise ValueError(f"不支持的云端视频引擎: {provider}")
        self.provider: Literal["gemini_video", "kling_api", "seedance_api"] = prov  # type: ignore[assignment]
        cfg = get_settings()
        self._http = http
        self._client = client

        if self.provider == "gemini_video":
            self.api_key = api_key if api_key is not None else str(getattr(cfg, "gemini_api_key", "") or "")
            self.base_url = (base_url or "https://generativelanguage.googleapis.com").rstrip("/")
            self.model = (
                str(model or "").strip()
                or str(getattr(cfg, "gemini_video_model", "gemini-omni-1.2-flash") or "gemini-omni-1.2-flash").strip()
            )
            if self._client is None and not usable_secret(self.api_key):
                raise CloudMediaUnavailable("未配置有效 GEMINI_API_KEY，无法启用 Gemini Video 云端视频引擎")
        elif self.provider == "kling_api":
            self.api_key = api_key if api_key is not None else str(getattr(cfg, "kling_api_key", "") or "")
            self.base_url = (
                base_url if base_url is not None else str(getattr(cfg, "kling_api_base_url", "https://api.klingai.com") or "")
            ).strip().rstrip("/")
            self.model = (
                str(model or "").strip()
                or str(getattr(cfg, "kling_video_model", "kling-v2-master") or "kling-v2-master").strip()
            )
            if not usable_secret(self.api_key):
                raise CloudMediaUnavailable("未配置有效 KLING_API_KEY，无法启用 Kling 云端视频引擎")
            if not self.base_url:
                raise CloudMediaUnavailable("未配置有效 KLING_API_BASE_URL，无法启用 Kling 云端视频引擎")
        else:
            self.api_key = api_key if api_key is not None else str(getattr(cfg, "seedance_api_key", "") or "")
            self.base_url = (
                base_url if base_url is not None else str(getattr(cfg, "seedance_api_base_url", "") or "")
            ).strip().rstrip("/")
            self.model = (
                str(model or "").strip()
                or str(getattr(cfg, "seedance_video_model", "seedance-2.0") or "seedance-2.0").strip()
            )
            if not usable_secret(self.api_key):
                raise CloudMediaUnavailable("未配置有效 SEEDANCE_API_KEY，无法启用 Seedance 云端视频引擎")
            if not self.base_url:
                raise CloudMediaUnavailable("未配置有效 SEEDANCE_API_BASE_URL，无法启用 Seedance 云端视频引擎")

        self._staged_images: dict[str, bytes] = {}
        self._staged_by_name: dict[str, bytes] = {}
        self._ref_order: list[str] = []

    def _borrow_http(self) -> tuple[httpx.AsyncClient, bool]:
        if self._http is not None:
            return self._http, False
        return httpx.AsyncClient(timeout=45.0), True

    async def upload_image(self, content: bytes, filename: str) -> str:
        ref = await store_bytes(filename, content, _detect_image_mime(content))
        self._staged_images[ref] = content
        self._staged_by_name[filename] = content
        if ref not in self._ref_order:
            self._ref_order.append(ref)
        return ref

    def _first_frame_bytes(self, refs: list[str]) -> bytes | None:
        for ref in refs:
            found = self._staged_images.get(ref) or self._staged_by_name.get(ref)
            if found:
                return found
        if self._ref_order:
            return self._staged_images.get(self._ref_order[0])
        return None

    async def _submit_gemini_video(
        self,
        prompt: str,
        first_frame: bytes | None,
        aspect_ratio: str,
        timeout_seconds: int,
        persist: bool,
        poll_interval: float,
    ) -> str:
        from google import genai
        from google.genai import types

        genai_client = self._client if self._client is not None else genai.Client(api_key=self.api_key)
        kwargs: dict[str, Any] = {
            "model": self.model,
            "prompt": prompt,
            "config": types.GenerateVideosConfig(aspect_ratio=aspect_ratio),
        }
        if first_frame:
            kwargs["image"] = types.Image(
                image_bytes=first_frame,
                mime_type=_detect_image_mime(first_frame),
            )

        deadline = time.monotonic() + max(5, int(timeout_seconds))
        try:
            operation = await genai_client.aio.models.generate_videos(**kwargs)
            while not bool(getattr(operation, "done", False)):
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"Gemini Video 渲染超时 ({timeout_seconds}s)")
                if poll_interval > 0:
                    await asyncio.sleep(poll_interval)
                operation = await genai_client.aio.operations.get(operation)
        except TimeoutError:
            raise
        except Exception as exc:
            raise CloudMediaError(f"Gemini Video 调用失败: {type(exc).__name__}") from exc

        op_error = getattr(operation, "error", None)
        if op_error:
            raise CloudMediaError(f"Gemini Video 生成失败: {op_error}")

        response = getattr(operation, "response", None) or getattr(operation, "result", None)
        generated = getattr(response, "generated_videos", None) if response is not None else None
        if not generated:
            raise CloudMediaError("Gemini Video 未返回视频结果")
        first = generated[0]
        video_obj = getattr(first, "video", None) or first
        video_bytes = getattr(video_obj, "video_bytes", None)
        if isinstance(video_bytes, (bytes, bytearray)) and video_bytes:
            if persist:
                return await store_bytes("gemini_video_out.mp4", bytes(video_bytes), "video/mp4")
            return "data:video/mp4;base64," + base64.b64encode(bytes(video_bytes)).decode("ascii")
        uri = getattr(video_obj, "uri", None) or getattr(video_obj, "url", None)
        if isinstance(uri, str) and uri.strip():
            return await _persist_remote_media(uri.strip(), persist)
        raise CloudMediaError("Gemini Video 结果缺少有效视频数据或地址")

    async def _submit_http_video(
        self,
        *,
        submit_path: str,
        poll_path_template: str,
        body: dict[str, Any],
        idempotency_key: str,
        timeout_seconds: int,
        persist: bool,
        poll_interval: float,
    ) -> str:
        http, owns = self._borrow_http()
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "X-Idempotency-Key": idempotency_key,
        }
        try:
            resp = await http.post(
                f"{self.base_url}{submit_path}",
                json=body,
                headers=headers,
                follow_redirects=False,
            )
            resp.raise_for_status()
            submit_payload = resp.json()
            if not isinstance(submit_payload, dict):
                raise CloudMediaError(f"{self.provider} 提交响应格式无效")

            phase, immediate_url, immediate_err = _parse_cloud_video_status(submit_payload)
            if phase == "done" and immediate_url:
                return await _persist_remote_media(immediate_url, persist)
            if phase == "failed":
                raise CloudMediaError(immediate_err or f"{self.provider} 任务提交即失败")

            task_id = _extract_http_task_id(submit_payload)
            if not task_id:
                raise CloudMediaError(f"{self.provider} 未返回有效任务 ID")

            deadline = time.monotonic() + max(5, int(timeout_seconds))
            poll_url = f"{self.base_url}{poll_path_template.format(task_id=task_id)}"
            while True:
                poll_resp = await http.get(
                    poll_url,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    follow_redirects=False,
                )
                poll_resp.raise_for_status()
                poll_payload = poll_resp.json()
                if not isinstance(poll_payload, dict):
                    raise CloudMediaError(f"{self.provider} 轮询响应格式无效")
                phase, video_url, err_msg = _parse_cloud_video_status(poll_payload)
                if phase == "done" and video_url:
                    return await _persist_remote_media(video_url, persist)
                if phase == "failed":
                    raise CloudMediaError(err_msg or f"{self.provider} 视频渲染失败")
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"{self.provider} 视频渲染超时 ({timeout_seconds}s)")
                if poll_interval > 0:
                    await asyncio.sleep(poll_interval)
        except (CloudMediaError, TimeoutError):
            raise
        except httpx.HTTPStatusError as exc:
            raise CloudMediaError(
                f"{self.provider} HTTP 请求失败 (status={exc.response.status_code})"
            ) from exc
        except Exception as exc:
            raise CloudMediaError(f"{self.provider} 视频渲染请求异常: {type(exc).__name__}") from exc
        finally:
            if owns:
                await http.aclose()

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 600,
        *,
        persist: bool = True,
        idempotency_key: str | None = None,
        poll_interval: float = 3.0,
    ) -> str:
        positive, negative, refs = _extract_prompt_and_refs(workflow_payload)
        aspect_ratio, duration_sec, camera_movement = _extract_video_params(workflow_payload)
        prompt = positive or "Cinematic commercial product showcase, smooth camera motion"
        if camera_movement and camera_movement.casefold() not in prompt.casefold():
            prompt = f"{prompt}\nCamera movement: {camera_movement}"

        first_frame = self._first_frame_bytes(refs)
        idem = (idempotency_key or f"{self.provider}-{uuid.uuid4().hex}").strip()

        if self.provider == "gemini_video":
            return await self._submit_gemini_video(
                prompt=prompt,
                first_frame=first_frame,
                aspect_ratio=aspect_ratio,
                timeout_seconds=timeout_seconds,
                persist=persist,
                poll_interval=poll_interval,
            )

        if self.provider == "kling_api":
            if first_frame:
                body: dict[str, Any] = {
                    "model_name": self.model,
                    "prompt": prompt,
                    "duration": str(duration_sec),
                    "aspect_ratio": aspect_ratio,
                    "image": base64.b64encode(first_frame).decode("ascii"),
                }
                if negative:
                    body["negative_prompt"] = negative
                return await self._submit_http_video(
                    submit_path="/v1/videos/image2video",
                    poll_path_template="/v1/videos/image2video/{task_id}",
                    body=body,
                    idempotency_key=idem,
                    timeout_seconds=timeout_seconds,
                    persist=persist,
                    poll_interval=poll_interval,
                )
            body = {
                "model_name": self.model,
                "prompt": prompt,
                "duration": str(duration_sec),
                "aspect_ratio": aspect_ratio,
            }
            if negative:
                body["negative_prompt"] = negative
            return await self._submit_http_video(
                submit_path="/v1/videos/text2video",
                poll_path_template="/v1/videos/text2video/{task_id}",
                body=body,
                idempotency_key=idem,
                timeout_seconds=timeout_seconds,
                persist=persist,
                poll_interval=poll_interval,
            )

        # seedance_api
        body = {
            "model": self.model,
            "prompt": prompt,
            "duration": duration_sec,
            "aspect_ratio": aspect_ratio,
        }
        if first_frame:
            mime = _detect_image_mime(first_frame)
            body["first_frame_image"] = f"data:{mime};base64,{base64.b64encode(first_frame).decode('ascii')}"
        if negative:
            body["negative_prompt"] = negative
        return await self._submit_http_video(
            submit_path="/v1/videos/generations",
            poll_path_template="/v1/videos/generations/{task_id}",
            body=body,
            idempotency_key=idem,
            timeout_seconds=timeout_seconds,
            persist=persist,
            poll_interval=poll_interval,
        )
