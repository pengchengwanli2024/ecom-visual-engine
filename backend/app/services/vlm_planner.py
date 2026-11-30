import base64
import json
import re
from io import BytesIO
from typing import Any

import httpx
from PIL import Image, ImageChops, ImageFilter, ImageStat

from app.config import get_settings, usable_secret
from app.schemas import MarketplaceProfile, QACheckResult, SkuVisualPlan, TaskSpec
from app.services.gpu_lease import local_model_lease
from app.services.ozon_product_image import (
    OZON_PLANNER_RULES,
    OZON_PROFILE,
    apply_ozon_profile,
    profile_to_meta,
)

settings = get_settings()

PLANNER_SYSTEM_PROMPT = """你是一位资深跨境电商视觉总监。你将收到：
1. [货源图与卖点]：需要售卖的真实产品名称与核心卖点。
2. [竞品参考图]：目标类目的高转化参考图。
3. [品牌基因 JSON]：{brand_preset_json}

请严格按以下 3 步规划整套视觉方案：
- 第一步（竞品拉片）：拆解竞品图的构图网格、主光源方向与道具层次，但禁止直接照抄竞品品牌元素。
- 第二步（品牌注入）：把 [品牌基因] 的主色调与色温融入所有分镜；但**镜头必须按任务类型选择**，禁止把同一焦段套用到全部任务：
  · main 主图：50mm 定焦、f/8，产品完整入画、占画面 70–85%、正面或微侧、纯色或极简背景；禁止微距特写、禁止浅景深把主体拍虚。
  · scene 场景：35mm 环境镜头、f/4，产品放在真实使用场景中，环境可虚化但产品必须清晰完整。
  · detail 细节：100mm 微距、f/5.6，只拍材质与工艺局部，此时才可使用品牌基因里的微距焦段。
  · video 视频：按叙事指定镜头运动，不要用静物焦段描述。
  整套图的统一感应来自色调、光位与构图规范，而不是统一焦段。
- 第三步（防乱码原则）：所有英文生图提示词绝对禁止包含任何文字、Logo、字母或数字；必须在画面中按 safe_area 留出干净的虚化或纯色区域，供后续程序贴字。positive_prompt 中不要出现引号，也不要出现 text、logo、watermark 这些词。

请严格按 SkuVisualPlan JSON 结构输出 10 个任务（1主图 main + 4场景 scene + 3细节 detail + 2视频 video）。"""

QA_SYSTEM_PROMPT = """你是跨境电商视觉质检员。对比货源原图与 AI 生成图，只按三个维度打分并给出 qa_feedback：
1. geometry_fidelity：产品几何保真度，0 到 4 分。检查形变、比例失真、多余肢体或结构穿帮。
2. lighting_blend：光影融合自然度，0 到 3 分。
3. safe_area_cleanliness：指定留白区是否干净、没有乱码字母或水印，0 到 3 分。
qa_score 等于三项之和。严格按 QACheckResult JSON 输出。"""


def build_openai_messages(system: str, text: str, image_urls: list[str]) -> list[dict[str, Any]]:
    content: list[dict[str, Any]] = [{"type": "text", "text": text}]
    for url in image_urls:
        if url.startswith(("http://", "https://", "data:image/")):
            content.append({"type": "image_url", "image_url": {"url": url}})
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": content},
    ]


async def _gemini_json(
    model: str,
    system: str,
    text: str,
    image_urls: list[str],
    schema: type[SkuVisualPlan] | type[QACheckResult],
) -> str:
    from google import genai
    from google.genai import types

    from app.services.storage import load_binary_ref

    client = genai.Client(api_key=settings.gemini_api_key)
    parts: list[Any] = [text]
    for url in image_urls:
        loaded = await load_binary_ref(url)
        if not loaded:
            continue
        content, mime, _filename = loaded
        if not mime.startswith("image/"):
            continue
        parts.append(types.Part.from_bytes(data=content, mime_type=mime))
    resp = await client.aio.models.generate_content(
        model=model,
        contents=parts,
        config=types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            response_schema=schema,
            temperature=0.2,
        ),
    )
    return resp.text or "{}"


async def _compatible_json(
    *,
    base_url: str,
    api_key: str,
    model: str,
    system: str,
    text: str,
    image_urls: list[str],
    supports_images: bool,
    json_mode: bool = True,
    timeout_seconds: float = 90.0,
) -> str:
    materialized_images = (
        await _materialize_compatible_images(image_urls) if supports_images else []
    )
    async with local_model_lease(base_url, timeout_seconds):
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            payload: dict[str, Any] = {
                "model": model,
                "temperature": 0.2,
                "messages": build_openai_messages(
                    system,
                    text,
                    materialized_images,
                ),
            }
            if json_mode:
                payload["response_format"] = {"type": "json_object"}
            resp = await client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
            resp.raise_for_status()
            return str(resp.json()["choices"][0]["message"]["content"])


async def _materialize_compatible_images(image_urls: list[str]) -> list[str]:
    materialized: list[str] = []
    for url in image_urls:
        if url.startswith(("http://", "https://", "data:image/")):
            materialized.append(url)
            continue
        from app.services.storage import load_binary_ref

        loaded = await load_binary_ref(url, max_bytes=20_000_000)
        if not loaded or not loaded[1].startswith("image/"):
            continue
        payload = base64.b64encode(loaded[0]).decode("ascii")
        materialized.append(f"data:{loaded[1]};base64,{payload}")
    return materialized


def _use_openai() -> bool:
    return settings.vlm_provider.lower() == "openai" and usable_secret(settings.openai_api_key)


def _use_local() -> bool:
    return (
        settings.vlm_provider.lower() == "local"
        and bool(settings.local_vlm_base_url.strip())
        and bool(settings.local_vlm_model.strip())
    )


def _use_local_qa() -> bool:
    return (
        bool(settings.local_vlm_qa_enabled)
        and bool(settings.local_vlm_base_url.strip())
        and bool(settings.local_vlm_qa_model.strip())
    )


def _use_deepseek() -> bool:
    return (
        settings.vlm_provider.lower() == "deepseek"
        and usable_secret(settings.deepseek_api_key)
    )


def _use_gemini() -> bool:
    return settings.vlm_provider.lower() != "openai" and usable_secret(settings.gemini_api_key)


def build_offline_visual_plan(
    product_name: str,
    selling_points: list[str],
    brand_preset: dict[str, Any],
    marketplace_profile: MarketplaceProfile = "general",
) -> SkuVisualPlan:
    """无模型密钥时的确定性 10 格清单，提示词不含引号和 text/logo/watermark。"""
    subject = product_name.replace('"', "").replace("'", "").strip() or "product"
    lighting = brand_preset.get("lighting_style") or "soft diffused studio lighting, 5200K"
    lens = brand_preset.get("camera_lens") or "85mm f/2.8 macro"
    sp0 = selling_points[0] if selling_points else "精工品质 · 旗舰体验"
    sp1 = selling_points[1] if len(selling_points) > 1 else "全场景长效耐用"

    specs: list[TaskSpec] = [
        TaskSpec(
            task_type="main",
            title="高点击首屏主图",
            positive_prompt=(
                f"Commercial hero product photograph of {subject} on the right third, {lighting}, "
                f"{lens}, clean blurred negative space covering the left forty percent, empty of lettering"
            ),
            safe_area="left",
            overlay_copy_title=product_name,
            overlay_copy_sub=sp0,
        )
    ]
    scene_titles = ["极简桌面使用场景", "自然晨光居家场景", "户外便携随行场景", "礼盒陈列氛围场景"]
    scene_sides: list[str] = ["right", "left", "right", "top"]
    for idx, (title, side) in enumerate(zip(scene_titles, scene_sides), start=1):
        specs.append(
            TaskSpec(
                task_type="scene",
                title=title,
                positive_prompt=(
                    f"Lifestyle scene {idx} featuring {subject}, {lighting}, {lens}, "
                    f"harmonious props, clean out-of-focus {side} safe area, empty of lettering"
                ),
                safe_area=side,  # type: ignore[arg-type]
                overlay_copy_title=title,
                overlay_copy_sub=sp1,
            )
        )
    detail_titles = ["微距材质纹理特写", "精密接缝工艺特写", "核心结构局部放大"]
    for idx, title in enumerate(detail_titles, start=1):
        specs.append(
            TaskSpec(
                task_type="detail",
                title=title,
                positive_prompt=(
                    f"Extreme macro close-up {idx} of {subject} surface craft, {lighting}, "
                    f"100mm macro lens, clean blurred top safe area"
                ),
                safe_area="top",
                overlay_copy_title=title,
                overlay_copy_sub=sp0,
            )
        )
    video_moves = [
        ("主场景缓慢推轨特写", "slow dolly-in toward the product with a subtle rim light shift"),
        ("45度环绕光影展示", "smooth 45-degree orbital camera move around the product"),
    ]
    for title, move in video_moves:
        specs.append(
            TaskSpec(
                task_type="video",
                title=title,
                positive_prompt=f"Cinematic five second product showcase of {subject}, {lighting}, {move}",
                camera_movement=move,
                safe_area="bottom",
                overlay_copy_title=title,
                overlay_copy_sub=sp0,
            )
        )
    return SkuVisualPlan(
        competitor_layout_analysis="竞品采用三分法主体偏置构图，侧逆柔光突出材质轮廓，并预留大块纯色呼吸区承载卖点。",
        product_material_features=f"{subject} 主体轮廓分明，重点保留表面工艺肌理与边缘高光过渡。",
        tasks=specs,
        marketplace_profile=marketplace_profile,
    )


async def _finalize_marketplace_plan(
    plan: SkuVisualPlan,
    *,
    marketplace_profile: MarketplaceProfile,
    product_name: str,
    selling_points: list[str],
    source_images: list[str],
    competitor_images: list[str],
) -> SkuVisualPlan:
    if marketplace_profile != OZON_PROFILE:
        return plan.model_copy(update={"marketplace_profile": "general"})
    return await apply_ozon_profile(
        plan,
        product_name=product_name,
        selling_points=selling_points,
        source_count=len(source_images),
        competitor_count=len(competitor_images),
    )


def _safe_positive_prompt(value: Any, fallback: str) -> str:
    text = str(value or "").replace('"', "").replace("'", "")
    parts = [
        part.strip()
        for part in re.split(r"[,;\n]+", text)
        if part.strip()
        and not re.search(
            r"\b(text|logo|watermark|letters|numbers)\b",
            part,
            flags=re.IGNORECASE,
        )
    ]
    return ", ".join(parts)[:1200] or fallback


def _safe_area(value: Any, fallback: str) -> str:
    text = str(value or "").lower()
    if any(word in text for word in ("top", "upper", "上方", "上侧", "顶部")):
        return "top"
    if any(word in text for word in ("bottom", "lower", "下方", "下侧", "底部")):
        return "bottom"
    if any(word in text for word in ("left", "左侧", "左边")):
        return "left"
    if any(word in text for word in ("right", "右侧", "右边")):
        return "right"
    return fallback if fallback in {"left", "right", "top", "bottom", "none"} else "none"


def _plan_root(data: Any) -> dict[str, Any] | None:
    if not isinstance(data, dict):
        return None
    if isinstance(data.get("tasks"), list):
        return data
    for key, value in data.items():
        if str(key).lower() == "skuvisualplan" and isinstance(value, dict):
            return value
    return None


def _coerce_visual_plan(raw: str, fallback: SkuVisualPlan) -> SkuVisualPlan:
    try:
        return SkuVisualPlan.model_validate_json(raw)
    except Exception:
        pass
    try:
        data = json.loads(raw)
    except Exception:
        return fallback
    root = _plan_root(data)
    if root and isinstance(root.get("tasks"), list):
        tasks = root["tasks"]
        expected_types = ["main", *(["scene"] * 4), *(["detail"] * 3), *(["video"] * 2)]
        actual_types = [
            str(item.get("task_type") or item.get("type") or "")
            for item in tasks
            if isinstance(item, dict)
        ]
        if len(tasks) != 10 or actual_types != expected_types:
            return fallback
        normalized = []
        for index, (item, task_type) in enumerate(zip(tasks, expected_types)):
            template = fallback.tasks[index]
            title = str(item.get("name") or item.get("title") or template.title)[:40]
            normalized.append(
                TaskSpec(
                    task_type=task_type,
                    title=title,
                    positive_prompt=_safe_positive_prompt(
                        item.get("positive_prompt"),
                        template.positive_prompt,
                    ),
                    camera_movement=(
                        item.get("camera_movement")
                        or (
                            "smooth cinematic product camera move"
                            if task_type == "video"
                            else None
                        )
                    ),
                    safe_area=_safe_area(
                        item.get("safe_area"),
                        template.safe_area,
                    ),
                    overlay_copy_title=str(
                        item.get("name")
                        or item.get("overlay_copy_title")
                        or template.overlay_copy_title
                    )[:40],
                    overlay_copy_sub=template.overlay_copy_sub,
                )
            )
        step1 = root.get("step1_competitor_teardown")
        brand = root.get("step2_brand_injection")
        return SkuVisualPlan(
            competitor_layout_analysis=str(
                (step1 or {}).get("description")
                if isinstance(step1, dict)
                else fallback.competitor_layout_analysis
            )[:2000],
            product_material_features=str(
                (brand or {}).get("description")
                if isinstance(brand, dict)
                else fallback.product_material_features
            )[:2000],
            tasks=normalized,
        )
    if isinstance(data.get("SkuVisualPlan"), dict):
        data = data["SkuVisualPlan"]
    groups = [
        data.get("main"),
        data.get("scenes"),
        data.get("details"),
        data.get("video"),
    ]
    if not all(
        isinstance(group, list) and len(group) == count
        for group, count in zip(groups, [1, 4, 3, 2])
    ):
        return fallback
    generated = [item for group in groups for item in group]
    tasks = []
    for template, item in zip(fallback.tasks, generated):
        description = str(item.get("description") or "").strip()
        title = description[:40] or template.title
        tasks.append(
            template.model_copy(
                update={"title": title, "overlay_copy_title": title}
            )
        )
    return fallback.model_copy(
        update={
            "competitor_layout_analysis": (
                "本地 Qwen 已依据商品与卖点生成分镜草稿；"
                "货图像素由本地视觉模型在质检阶段核验。"
            ),
            "tasks": tasks,
        }
    )


async def generate_sku_visual_plan(
    product_name: str,
    selling_points: list[str],
    brand_preset: dict[str, Any],
    source_images: list[str],
    competitor_images: list[str],
    marketplace_profile: MarketplaceProfile = "general",
) -> SkuVisualPlan:
    """多模态策划：货源图与竞品图作为图像输入，输出经 Pydantic 校验的 10 格清单。"""
    marketplace_profile = profile_to_meta(marketplace_profile)  # type: ignore[assignment]
    sys_prompt = PLANNER_SYSTEM_PROMPT.format(
        brand_preset_json=json.dumps(brand_preset, ensure_ascii=False)
    )
    if marketplace_profile == OZON_PROFILE:
        sys_prompt = f"{sys_prompt}\n\n{OZON_PLANNER_RULES}"
    user_prompt = (
        f"产品名称：{product_name}\n"
        f"核心卖点：{', '.join(selling_points)}\n"
        f"货源图数量：{len(source_images)}，竞品图数量：{len(competitor_images)}。\n"
        f"商品图规范：{marketplace_profile}。"
        "图像按货源在前、竞品在后附上。"
    )
    images = [*source_images, *competitor_images]
    if _use_local():
        fallback = build_offline_visual_plan(
            product_name,
            selling_points,
            brand_preset,
            marketplace_profile,
        )
        supports_images = bool(settings.local_vlm_planner_supports_images)
        try:
            raw = await _compatible_json(
                base_url=settings.local_vlm_base_url,
                api_key=settings.local_vlm_api_key or "local",
                model=settings.local_vlm_model,
                system=sys_prompt,
                text=(
                    user_prompt
                    if supports_images
                    else user_prompt
                    + "\n当前本地 Planner 为纯文本模型，请依据商品和卖点生成分镜，"
                    "不要声称已读取具体像素。"
                ),
                image_urls=images if supports_images else [],
                supports_images=supports_images,
                json_mode=False,
                timeout_seconds=120.0,
            )
            plan = _coerce_visual_plan(raw, fallback)
        except Exception:
            plan = fallback
        return await _finalize_marketplace_plan(
            plan,
            marketplace_profile=marketplace_profile,
            product_name=product_name,
            selling_points=selling_points,
            source_images=source_images,
            competitor_images=competitor_images,
        )
    if _use_openai():
        raw = await _compatible_json(
            base_url=settings.openai_base_url,
            api_key=settings.openai_api_key,
            model=settings.openai_planner_model,
            system=sys_prompt,
            text=user_prompt,
            image_urls=images,
            supports_images=True,
        )
        plan = SkuVisualPlan.model_validate_json(raw)
        return await _finalize_marketplace_plan(
            plan,
            marketplace_profile=marketplace_profile,
            product_name=product_name,
            selling_points=selling_points,
            source_images=source_images,
            competitor_images=competitor_images,
        )
    if _use_deepseek():
        fallback = build_offline_visual_plan(
            product_name,
            selling_points,
            brand_preset,
            marketplace_profile,
        )
        raw = await _compatible_json(
            base_url=settings.deepseek_base_url,
            api_key=settings.deepseek_api_key,
            model=settings.deepseek_planner_model,
            system=sys_prompt,
            text=(
                user_prompt
                + "\n当前 DeepSeek 文本端点不能读取图片，请根据商品名、卖点、品牌和图片数量"
                "给出可执行的视觉计划，不要声称已经看过具体像素。"
            ),
            image_urls=[],
            supports_images=False,
        )
        plan = _coerce_visual_plan(raw, fallback)
        return await _finalize_marketplace_plan(
            plan,
            marketplace_profile=marketplace_profile,
            product_name=product_name,
            selling_points=selling_points,
            source_images=source_images,
            competitor_images=competitor_images,
        )
    if _use_gemini():
        raw = await _gemini_json(settings.vlm_planner_model, sys_prompt, user_prompt, images, SkuVisualPlan)
        plan = SkuVisualPlan.model_validate_json(raw)
        return await _finalize_marketplace_plan(
            plan,
            marketplace_profile=marketplace_profile,
            product_name=product_name,
            selling_points=selling_points,
            source_images=source_images,
            competitor_images=competitor_images,
        )
    plan = build_offline_visual_plan(
        product_name,
        selling_points,
        brand_preset,
        marketplace_profile,
    )
    return await _finalize_marketplace_plan(
        plan,
        marketplace_profile=marketplace_profile,
        product_name=product_name,
        selling_points=selling_points,
        source_images=source_images,
        competitor_images=competitor_images,
    )


async def evaluate_render_qa(
    source_image_url: str | None,
    generated_image_url: str,
    safe_area: str,
    marketplace_profile: MarketplaceProfile = "general",
    aspect_ratio: str = "",
) -> QACheckResult:
    """把货源原图和生成图一起送入轻量模型，按 4+3+3 打分。"""
    prompt = f"请对比附带的货源原图与生成图。要求留白方位：{safe_area}。"
    if marketplace_profile == OZON_PROFILE:
        prompt += (
            "\n当前为 Ozon 商品图规范：货源图是唯一产品身份依据；画面必须只有一个"
            "完整产品主体，产品约占 65%–80%，比例为 3:4，不得添加竞品造型或不存在"
            "的功能、配件和结构。底图不评价文案渲染，文案由安全区图层负责。"
        )
    if aspect_ratio:
        prompt += f"\n要求输出比例：{aspect_ratio}。"
    images = [url for url in (source_image_url, generated_image_url) if url]
    if _use_local_qa():
        try:
            return await _local_visual_qa(
                source_image_url,
                generated_image_url,
                safe_area,
                aspect_ratio,
            )
        except Exception:
            pass
    if _use_local():
        if not settings.local_vlm_qa_enabled:
            return await _local_pixel_qa(
                source_image_url,
                generated_image_url,
                safe_area,
                aspect_ratio,
            )
        try:
            raw = await _compatible_json(
                base_url=settings.local_vlm_base_url,
                api_key=settings.local_vlm_api_key or "local",
                model=settings.local_vlm_qa_model,
                system=QA_SYSTEM_PROMPT,
                text=prompt,
                image_urls=images,
                supports_images=True,
                json_mode=False,
                timeout_seconds=90.0,
            )
            return QACheckResult.model_validate_json(raw)
        except Exception:
            return await _local_pixel_qa(
                source_image_url,
                generated_image_url,
                safe_area,
                aspect_ratio,
            )
    if _use_openai():
        raw = await _compatible_json(
            base_url=settings.openai_base_url,
            api_key=settings.openai_api_key,
            model=settings.openai_qa_model,
            system=QA_SYSTEM_PROMPT,
            text=prompt,
            image_urls=images,
            supports_images=True,
        )
        return QACheckResult.model_validate_json(raw)
    if _use_deepseek():
        return await _local_pixel_qa(
            source_image_url,
            generated_image_url,
            safe_area,
            aspect_ratio,
        )
    if _use_gemini():
        raw = await _gemini_json(settings.vlm_qa_model, QA_SYSTEM_PROMPT, prompt, images, QACheckResult)
        return QACheckResult.model_validate_json(raw)
    return await _local_pixel_qa(
        source_image_url,
        generated_image_url,
        safe_area,
        aspect_ratio,
    )


async def _load_qa_image(url: str | None) -> Image.Image | None:
    if not url:
        return None
    from app.services.storage import load_binary_ref

    loaded = await load_binary_ref(url, max_bytes=30_000_000)
    if not loaded or not loaded[1].startswith("image/"):
        return None
    try:
        image = Image.open(BytesIO(loaded[0]))
        if image.mode in {"RGBA", "LA"}:
            rgba = image.convert("RGBA")
            background = Image.new("RGBA", rgba.size, "white")
            return Image.alpha_composite(background, rgba).convert("RGB")
        return image.convert("RGB")
    except Exception:
        return None


def _parse_local_qa_response(raw: str) -> QACheckResult:
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("视觉模型没有返回 JSON")
    data = json.loads(text[start : end + 1])
    normalized = {str(key).strip().lower(): value for key, value in data.items()}
    return QACheckResult(
        geometry_fidelity=float(normalized.get("geometry_fidelity", 0)),
        lighting_blend=float(normalized.get("lighting_blend", 0)),
        safe_area_cleanliness=float(
            normalized.get(
                "safe_area_cleanliness",
                normalized.get("safe_area_clean", normalized.get("cleanliness", 0)),
            )
        ),
        qa_feedback=str(
            normalized.get("qa_feedback")
            or normalized.get("feedback")
            or "本地视觉模型已评分"
        )[:1000],
    )


async def _local_visual_qa(
    source_image_url: str | None,
    generated_image_url: str,
    safe_area: str,
    aspect_ratio: str = "",
) -> QACheckResult:
    source = await _load_qa_image(source_image_url)
    output = await _load_qa_image(generated_image_url)
    if output is None:
        raise ValueError("生成图片无法读取")
    panel_size = 384
    comparison = Image.new("RGB", (panel_size * 2, panel_size), "white")
    for index, image in enumerate((source or output, output)):
        copy = image.copy()
        copy.thumbnail((panel_size - 12, panel_size - 12), Image.Resampling.LANCZOS)
        x = index * panel_size + (panel_size - copy.width) // 2
        y = (panel_size - copy.height) // 2
        comparison.paste(copy, (x, y))
    buffer = BytesIO()
    comparison.save(buffer, format="JPEG", quality=86)
    image_url = (
        "data:image/jpeg;base64,"
        + base64.b64encode(buffer.getvalue()).decode("ascii")
    )
    instruction = (
        "This image is a side-by-side comparison. LEFT is the source product; "
        "RIGHT is the generated result. Compare the product identity and composition. "
        f"The required clean safe area is {safe_area}."
    )
    if aspect_ratio:
        instruction += f" Expected aspect ratio: {aspect_ratio}."
    instruction += (
        " Return strict JSON only using exactly these keys: "
        '{"geometry_fidelity":0-4,"lighting_blend":0-3,'
        '"safe_area_cleanliness":0-3,"qa_feedback":"short Chinese feedback"}.'
    )
    raw = await _compatible_json(
        base_url=settings.local_vlm_base_url,
        api_key=settings.local_vlm_api_key or "local",
        model=settings.local_vlm_qa_model,
        system="You are a strict ecommerce product-image QA inspector.",
        text=instruction,
        image_urls=[image_url],
        supports_images=True,
        json_mode=False,
        timeout_seconds=30.0,
    )
    visual = _parse_local_qa_response(raw)
    pixel = await _local_pixel_qa(
        source_image_url,
        generated_image_url,
        safe_area,
        aspect_ratio,
    )
    return QACheckResult(
        geometry_fidelity=round(
            pixel.geometry_fidelity * 0.65 + visual.geometry_fidelity * 0.35,
            2,
        ),
        lighting_blend=round(
            pixel.lighting_blend * 0.65 + visual.lighting_blend * 0.35,
            2,
        ),
        safe_area_cleanliness=round(
            pixel.safe_area_cleanliness * 0.65
            + visual.safe_area_cleanliness * 0.35,
            2,
        ),
        qa_feedback=(
            f"本地视觉模型：{visual.qa_feedback}；"
            f"像素校准：{pixel.qa_feedback}"
        )[:1400],
    )


def _edge_map(image: Image.Image) -> Image.Image:
    gray = image.convert("L").resize((256, 256), Image.Resampling.LANCZOS)
    return gray.filter(ImageFilter.FIND_EDGES)


def _edge_mask(image: Image.Image, threshold: int = 20) -> Image.Image:
    return _edge_map(image).point(lambda value: 255 if value > threshold else 0)


def _white_fraction(mask: Image.Image) -> float:
    total = mask.width * mask.height
    return ImageStat.Stat(mask).sum[0] / max(1, total * 255)


async def _local_pixel_qa(
    source_image_url: str | None,
    generated_image_url: str,
    safe_area: str,
    aspect_ratio: str = "",
) -> QACheckResult:
    """在没有视觉模型时检查真实像素结构、曝光和留白，不宣称理解语义。"""
    source = await _load_qa_image(source_image_url)
    output = await _load_qa_image(generated_image_url)
    if output is None:
        return QACheckResult(
            geometry_fidelity=0.0,
            lighting_blend=0.0,
            safe_area_cleanliness=0.0,
            qa_feedback="生成图片无法读取，本地像素质检失败。",
        )

    if source is not None:
        source_mask = _edge_mask(source)
        output_mask = _edge_mask(output)
        dilated = output_mask.filter(ImageFilter.MaxFilter(7))
        source_count = ImageStat.Stat(source_mask).sum[0] / 255
        overlap = (
            ImageStat.Stat(ImageChops.multiply(source_mask, dilated)).sum[0]
            / 255
            / source_count
            if source_count
            else 0.0
        )
        geometry = round(min(4.0, 4.0 * (0.25 + 0.75 * overlap)), 2)
        geometry_note = f"边缘结构重合率 {overlap:.0%}"
    else:
        geometry = 2.0
        geometry_note = "货源图不可读，几何保真度仅给中性分"

    gray = output.convert("L").resize((192, 192), Image.Resampling.LANCZOS)
    stats = ImageStat.Stat(gray)
    mean = stats.mean[0] / 255.0
    contrast = stats.stddev[0] / 255.0
    exposure_error = abs(mean - 0.55)
    lighting = 3.0 - min(2.4, exposure_error * 2.8)
    if contrast < 0.035:
        lighting -= 1.0
    histogram = gray.histogram()
    if sum(histogram[:4]) / max(1, gray.width * gray.height) > 0.45:
        lighting -= 0.8
    lighting = round(max(0.0, min(3.0, lighting)), 2)

    width, height = output.size
    ratio_note = ""
    expected_ratio = {
        "1:1": 1.0,
        "4:3": 4 / 3,
        "3:4": 3 / 4,
        "16:9": 16 / 9,
        "9:16": 9 / 16,
    }.get(aspect_ratio)
    if expected_ratio is not None:
        actual_ratio = width / max(1, height)
        if abs(actual_ratio - expected_ratio) / expected_ratio > 0.02:
            geometry = min(geometry, 2.5)
        ratio_note = f"；实际比例 {width}×{height}"
    if safe_area == "left":
        area = output.crop((0, 0, int(width * 0.36), height))
    elif safe_area == "right":
        area = output.crop((int(width * 0.64), 0, width, height))
    elif safe_area == "top":
        area = output.crop((0, 0, width, int(height * 0.28)))
    elif safe_area == "bottom":
        area = output.crop((0, int(height * 0.72), width, height))
    else:
        area = None
    if area is None:
        safe_score = 2.4
        safe_note = "未指定留白区"
    else:
        edge_fraction = _white_fraction(_edge_mask(area, threshold=30))
        safe_score = round(max(0.0, 3.0 - min(2.8, edge_fraction * 34.0)), 2)
        safe_note = f"{safe_area} 留白高频边缘占比 {edge_fraction:.1%}"

    return QACheckResult(
        geometry_fidelity=geometry,
        lighting_blend=lighting,
        safe_area_cleanliness=safe_score,
        qa_feedback=(
            f"本地像素质检：{geometry_note}；曝光均值 {mean:.2f}，"
            f"对比度 {contrast:.2f}；{safe_note}{ratio_note}。本检查不包含语义识别。"
        ),
    )
