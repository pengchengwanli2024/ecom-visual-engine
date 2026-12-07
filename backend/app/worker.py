import asyncio
import json
import logging
import random
from datetime import datetime, timedelta, timezone
from typing import Any

import redis.asyncio as aioredis
from arq import cron
from arq.connections import RedisSettings
from sqlalchemy import select, update

from app.config import get_settings
from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_service import CollectionService
from app.database import AsyncSessionLocal
from app.models import BrandPreset, IntelReport, RenderTask, SkuProject, Workspace, utc_now
from app.realtime import publish_task_event
from app.schemas import WsTaskEvent
from app.services.comfy_client import RenderExecutor, get_render_executor
from app.workbench.engine import resolve_workflow_json
from app.workbench.workspaces import reset_workspace_context, set_workspace_context
from app.services.preview import PREVIEW_NOTE, LocalPreviewExecutor, extract_cutout_png
from app.services.qa_policy import decide_after_qa, project_status_after_render
from app.services.storage import load_binary_ref, load_media_bytes, store_bytes
from app.services.task_control import render_job_id
from app.services.topology import WORKFLOW_MAP, build_default_canvas_topology
from app.services.vlm_planner import evaluate_render_qa, generate_sku_visual_plan
from app.services.prompt_rules import apply_composition_rules, fix_lens
from app.services.ozon_product_image import (
    dimensions_for_ratio,
    profile_to_meta,
)
from app.telemetry import configure_telemetry, shutdown_telemetry

logger = logging.getLogger(__name__)
settings = get_settings()
RENDER_CONTROL_POLL_SECONDS = 5.0
INTEL_TIMEZONE = timezone(timedelta(hours=8), "Asia/Shanghai")


async def _evaluate_render_qa_with_retry(**kwargs: Any):
    qa = await evaluate_render_qa(**kwargs)
    if qa.qa_score is None:
        logger.warning("QA 返回空分，重试一次")
        qa = await evaluate_render_qa(**kwargs)
    return qa


def failure_feedback(
    feedback: str | None,
    *,
    score: float | None,
    pass_score: float,
    has_source_image: bool,
) -> str:
    """失败任务的反馈要能直接指导下一步：差多少分、是否缺货源图。"""
    notes: list[str] = []
    if score is not None:
        gap = pass_score - score
        notes.append(f"总评 {score:.2f}，低于通过线 {pass_score:.2f}（差 {max(0.0, gap):.2f}）")
    if not has_source_image:
        notes.append("该 SKU 未提供货源图，几何保真度无法校验；补图后重试可复检")
    parts = [part for part in (feedback, *notes) if part]
    return " ｜ ".join(parts)


async def _project_sku_status(
    session,
    sku: SkuProject | None,
) -> str | None:
    if sku is None:
        return None
    active = await session.scalar(
        select(RenderTask.id)
        .where(
            RenderTask.sku_id == sku.id,
            RenderTask.status.in_(["PENDING", "RENDERING", "QA_CHECK"]),
        )
        .limit(1)
    )
    paused = await session.scalar(
        select(RenderTask.id)
        .where(
            RenderTask.sku_id == sku.id,
            RenderTask.status == "PAUSED_FOR_APPROVAL",
        )
        .limit(1)
    )
    incoming = project_status_after_render(
        active=active is not None,
        paused=paused is not None,
    )
    if incoming and sku.status != incoming:
        sku.status = incoming
    return incoming


async def _render_with_control(
    comfy: RenderExecutor,
    workflow: dict[str, Any],
    task_id: str,
    timeout_seconds: int = 180,
    expected_generation: int | None = None,
) -> tuple[str | None, str | None]:
    render_task = asyncio.create_task(
        comfy.submit_and_wait(workflow, timeout_seconds=timeout_seconds)
    )
    try:
        while not render_task.done():
            done, _ = await asyncio.wait(
                {render_task},
                timeout=RENDER_CONTROL_POLL_SECONDS,
            )
            if done:
                return await render_task, None
            async with AsyncSessionLocal() as control_session:
                task = await control_session.get(RenderTask, task_id)
                if task is None:
                    render_task.cancel()
                    return None, "FAILED"
                if (
                    expected_generation is not None
                    and int(task.queue_generation or 1) != expected_generation
                ):
                    render_task.cancel()
                    return None, "SUPERSEDED"
                if task.status == "CANCELLED" or task.cancel_requested_at:
                    render_task.cancel()
                    return None, "CANCELLED"
                now = utc_now()
                started = task.started_at or now
                if started.tzinfo is None:
                    started = started.replace(tzinfo=timezone.utc)
                timeout_seconds = max(1, int(task.timeout_seconds or 600))
                if (now - started).total_seconds() >= timeout_seconds:
                    task.status = "TIMED_OUT"
                    task.finished_at = now
                    task.qa_feedback = f"渲染超过 {timeout_seconds} 秒，已停止等待"
                    await control_session.commit()
                    render_task.cancel()
                    return None, "TIMED_OUT"
                task.heartbeat_at = now
                await control_session.commit()
        return await render_task, None
    finally:
        if render_task.cancelled():
            await asyncio.gather(render_task, return_exceptions=True)


async def startup(ctx: dict[str, Any]) -> None:
    configure_telemetry("ecomflow-worker")
    ctx["redis_pubsub"] = aioredis.from_url(settings.redis_url, decode_responses=True)
    ctx["comfy"] = get_render_executor("image")
    ctx["comfy_video"] = None


async def shutdown(ctx: dict[str, Any]) -> None:
    redis_pubsub: aioredis.Redis | None = ctx.get("redis_pubsub")
    if redis_pubsub:
        await redis_pubsub.aclose()
    shutdown_telemetry()


async def _stage_image(comfy: RenderExecutor, source: str) -> str:
    if source.startswith("/media/"):
        content = await load_media_bytes(source)
        if content is None:
            return source
        return await comfy.upload_image(content, source.rsplit("/", 1)[-1])
    if not source.startswith(("http://", "https://", "data:")):
        return source
    loaded = await load_binary_ref(source)
    if loaded is None:
        return source
    content, _mime, filename = loaded
    try:
        return await comfy.upload_image(content, filename)
    except Exception as exc:
        logger.info("source upload skipped: %s", exc)
        return source


async def plan_sku_project(ctx: dict[str, Any], sku_id: str) -> None:
    """VLM 竞品拉片后落库 10 个子任务，图片入队，视频保持人工审批。"""
    redis_pubsub: aioredis.Redis = ctx["redis_pubsub"]
    arq_pool = ctx["redis"]

    async with AsyncSessionLocal() as session:
        sku = await session.get(SkuProject, sku_id)
        if not sku:
            return
        existing = await session.execute(
            select(RenderTask.id).where(RenderTask.sku_id == sku.id).limit(1)
        )
        if existing.scalar_one_or_none():
            return

        sku.status = "PLANNING"
        await session.commit()

        brand_dict: dict[str, Any] = {}
        if sku.brand_id:
            brand = await session.get(BrandPreset, sku.brand_id)
            if brand:
                brand_dict = {
                    "name": brand.name,
                    "color_palette": brand.color_palette,
                    "lighting_style": brand.lighting_style,
                    "camera_lens": brand.camera_lens,
                    "negative_prompts": brand.negative_prompts,
                }

        context_tokens = set_workspace_context("worker", sku.workspace_id, "editor")
        try:
            from app.workbench.extras import load as load_workbench_document

            document = load_workbench_document()
            sku_meta = document.get("sku_meta", {}).get(sku.id, {})
        finally:
            reset_workspace_context(context_tokens)

        try:
            plan = await generate_sku_visual_plan(
                product_name=sku.product_name,
                selling_points=sku.selling_points,
                brand_preset=brand_dict,
                source_images=sku.source_images,
                competitor_images=sku.competitor_images,
                marketplace_profile=profile_to_meta(
                    sku_meta.get("marketplace_profile")
                ),  # type: ignore[arg-type]
            )
        except Exception as exc:
            sku.status = "FAILED"
            sku.competitor_analysis = f"策划失败: {exc}"[:2000]
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(event_type="SKU_PLANNED", sku_id=sku_id, sku_status="FAILED"),
            )
            return

        context_tokens = set_workspace_context("worker", sku.workspace_id, "editor")
        try:
            from app.workbench.extras import load as load_workbench_document
            from app.workbench.extras import save as save_workbench_document

            document = load_workbench_document()
            meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
            meta["marketplace_profile"] = profile_to_meta(plan.marketplace_profile)
            meta["product_material_features"] = plan.product_material_features
            meta["claim_evidence"] = [
                item.model_dump() for item in plan.claim_evidence
            ]
            meta["delivery_checks"] = list(plan.delivery_checks)
            save_workbench_document(document)
        finally:
            reset_workspace_context(context_tokens)

        render_node_ids: list[str] = []
        enqueued_task_ids: list[str] = []
        for idx, spec in enumerate(plan.tasks):
            node_id = f"render-{sku.id[:6]}-{idx + 1:02d}"
            render_node_ids.append(node_id)
            initial_status = "PAUSED_FOR_APPROVAL" if spec.task_type == "video" else "PENDING"
            task = RenderTask(
                sku_id=sku.id,
                node_id=node_id,
                slot_index=idx,
                task_type=spec.task_type,
                workflow_key=WORKFLOW_MAP[spec.task_type],
                prompt_payload=spec.model_dump(),
                status=initial_status,
                queue_generation=1 if initial_status == "PENDING" else 0,
                timeout_seconds=(
                    settings.render_video_timeout_seconds
                    if spec.task_type == "video"
                    else settings.render_image_timeout_seconds
                ),
            )
            session.add(task)
            await session.flush()
            # Video stays paused. This planner enqueues only non-video PENDING.
            if initial_status == "PENDING" and spec.task_type != "video":
                enqueued_task_ids.append(task.id)

        if sku.source_images and not sku.cutout_image_url:
            try:
                raw = await load_media_bytes(sku.source_images[0])
                if raw:
                    sku.cutout_image_url = await store_bytes(
                        "cutout.png", extract_cutout_png(raw), "image/png", workspace_id=sku.workspace_id
                    )
            except Exception as exc:
                logger.info("cutout skipped for %s: %s", sku.sku_code, exc)

        sku.competitor_analysis = plan.competitor_layout_analysis
        sku.canvas_json = build_default_canvas_topology(sku.id, sku.brand_id, render_node_ids)
        sku.status = "RUNNING"
        await session.commit()

    await publish_task_event(
        redis_pubsub,
        WsTaskEvent(event_type="SKU_PLANNED", sku_id=sku_id, sku_status="RUNNING"),
    )
    for task_id in enqueued_task_ids:
        await arq_pool.enqueue_job(
            "execute_render_task",
            task_id,
            _job_id=f"render-{task_id}-g1",
        )


async def execute_render_task(ctx: dict[str, Any], task_id: str) -> None:
    """Comfy 渲染、三项质检，以及低分换种子重试。状态变更都走 Redis 广播。"""
    redis_pubsub: aioredis.Redis = ctx["redis_pubsub"]
    arq_pool = ctx["redis"]

    async with AsyncSessionLocal() as session:
        task = await session.get(RenderTask, task_id)
        if not task or task.status != "PENDING":
            return
        try:
            if task.task_type == "video":
                comfy = ctx.get("comfy_video") or get_render_executor("video")
                ctx["comfy_video"] = comfy
            else:
                comfy = ctx["comfy"]
        except Exception as exc:
            task.status = "FAILED"
            task.qa_feedback = f"渲染服务器配置错误: {exc}"
            task.finished_at = utc_now()
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="FAILED",
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return

        sku = await session.get(SkuProject, task.sku_id)
        brand = await session.get(BrandPreset, sku.brand_id) if (sku and sku.brand_id) else None

        now = utc_now()
        claim = await session.execute(
            update(RenderTask)
            .where(
                RenderTask.id == task.id,
                RenderTask.status == "PENDING",
            )
            .values(
                status="RENDERING",
                started_at=now,
                heartbeat_at=now,
                finished_at=None,
                cancel_requested_at=None,
            )
        )
        await session.commit()
        if claim.rowcount != 1:
            return
        await session.refresh(task)
        await publish_task_event(
            redis_pubsub,
            WsTaskEvent(
                sku_id=task.sku_id,
                task_id=task.id,
                node_id=task.node_id,
                status="RENDERING",
                retry_count=task.retry_count,
            ),
        )

        seed = random.randint(100_000, 999_999_999)
        source_img = (
            (sku.cutout_image_url or (sku.source_images[0] if sku.source_images else "source.png"))
            if sku
            else "source.png"
        )
        if task.task_type == "video" and task.source_frame_task_id:
            ref_scene = await session.get(RenderTask, task.source_frame_task_id)
            if ref_scene and ref_scene.output_url:
                source_img = ref_scene.output_url
        if task.prompt_payload.get("base_image_url"):
            source_img = str(task.prompt_payload["base_image_url"])

        staged = await _stage_image(comfy, source_img)
        await session.refresh(task)
        if task.status == "CANCELLED" or task.cancel_requested_at:
            return
        task.heartbeat_at = utc_now()
        await session.commit()
        moodboard = ""
        if brand and brand.moodboard_urls:
            moodboard = await _stage_image(comfy, brand.moodboard_urls[0])

        neg_prompt = (
            brand.negative_prompts
            if (brand and brand.negative_prompts)
            else "text, watermark, logo, letters, digits, deformed product"
        )
        if task.qa_feedback and task.retry_count > 0:
            neg_prompt = f"{neg_prompt}, {task.qa_feedback}"

        context_tokens = (
            set_workspace_context("worker", sku.workspace_id, "editor")
            if sku
            else None
        )
        try:
            outpaint_bounds = task.prompt_payload.get("outpaint_bounds")
            image_dimensions = None
            if task.task_type != "video" and isinstance(outpaint_bounds, dict):
                image_dimensions = (
                    int(outpaint_bounds.get("base_width") or 768),
                    int(outpaint_bounds.get("base_height") or 768),
                )
            elif task.task_type != "video":
                image_dimensions = dimensions_for_ratio(
                    task.prompt_payload.get("aspect_ratio")
                )
            mask_staged = ""
            if task.prompt_payload.get("mask_path"):
                mask_staged = await _stage_image(
                    comfy,
                    str(task.prompt_payload["mask_path"]),
                )
            workflow_key = (
                "wf_inpaint"
                if mask_staged
                else (
                    "wf_outpaint"
                    if isinstance(outpaint_bounds, dict)
                    else task.workflow_key
                )
            )
            # 部署环境专属：本机没有 SD1.5 时用 IMAGE_WORKFLOW_KEY 覆盖 img2img 模板
            override_key = (getattr(settings, "image_workflow_key", "") or "").strip()
            if (
                override_key
                and not mask_staged
                and not isinstance(outpaint_bounds, dict)
                and task.task_type in ("main", "scene", "detail")
            ):
                workflow_key = override_key
            workflow = resolve_workflow_json(
                workflow_key,
                image_path=staged,
                prompt=apply_composition_rules(
                    fix_lens(
                        task.prompt_payload.get("positive_prompt", ""),
                        task.task_type,
                    ),
                    task.task_type,
                    task.prompt_payload.get("safe_area"),
                ),
                negative_prompt=neg_prompt,
                seed=seed,
                moodboard_path=moodboard,
                camera_movement=task.prompt_payload.get("camera_movement") or "",
                mask_path=mask_staged,
                left=(
                    int(outpaint_bounds.get("left") or 0)
                    if isinstance(outpaint_bounds, dict)
                    else None
                ),
                top=(
                    int(outpaint_bounds.get("top") or 0)
                    if isinstance(outpaint_bounds, dict)
                    else None
                ),
                right=(
                    int(outpaint_bounds.get("right") or 0)
                    if isinstance(outpaint_bounds, dict)
                    else None
                ),
                bottom=(
                    int(outpaint_bounds.get("bottom") or 0)
                    if isinstance(outpaint_bounds, dict)
                    else None
                ),
                width=image_dimensions[0] if image_dimensions else None,
                height=image_dimensions[1] if image_dimensions else None,
            )
        finally:
            if context_tokens:
                reset_workspace_context(context_tokens)

        try:
            output_url, control_status = await _render_with_control(
                comfy,
                workflow,
                task.id,
                timeout_seconds=max(1, int(task.timeout_seconds or 600)),
                expected_generation=int(task.queue_generation or 1),
            )
        except Exception as exc:
            task.status = "FAILED"
            task.qa_feedback = f"渲染引擎异常: {exc}"
            task.finished_at = utc_now()
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="FAILED",
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return
        await session.refresh(task)
        if control_status == "SUPERSEDED":
            return
        if (
            control_status in {"CANCELLED", "TIMED_OUT"}
            or task.status in {"CANCELLED", "TIMED_OUT"}
            or task.cancel_requested_at
        ):
            await _project_sku_status(session, sku)
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    sku_status=sku.status if sku else None,
                    task_id=task.id,
                    node_id=task.node_id,
                    status=task.status,  # type: ignore[arg-type]
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return
        if not output_url:
            task.status = "FAILED"
            task.qa_feedback = "渲染服务没有返回输出"
            task.finished_at = utc_now()
            await session.commit()
            return

        if isinstance(comfy, LocalPreviewExecutor):
            task.output_url = output_url
            task.qa_score = None
            task.qa_feedback = PREVIEW_NOTE
            task.status = "COMPLETED"
            task.finished_at = utc_now()
            await session.commit()
        elif task.task_type == "video":
            task.output_url = output_url
            task.qa_score = 9.0
            task.status = "COMPLETED"
            task.finished_at = utc_now()
            await session.commit()
        else:
            task.status = "QA_CHECK"
            task.output_url = output_url
            task.heartbeat_at = utc_now()
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="QA_CHECK",
                    retry_count=task.retry_count,
                    output_url=output_url,
                ),
            )
            qa = await _evaluate_render_qa_with_retry(
                source_image_url=source_img,
                generated_image_url=output_url,
                safe_area=task.prompt_payload.get("safe_area", "none"),
                marketplace_profile=profile_to_meta(
                    task.prompt_payload.get("marketplace_profile")
                ),
                aspect_ratio=str(task.prompt_payload.get("aspect_ratio") or ""),
            )
            # 先刷新再写分数：refresh 会从库里重读并丢弃未提交的赋值，
            # 顺序反了会导致 COMPLETED 任务的 qa_score/qa_feedback 永远是 NULL。
            await session.refresh(task)
            if task.status == "CANCELLED" or task.cancel_requested_at:
                return
            task.qa_score = qa.qa_score
            task.qa_feedback = qa.qa_feedback
            outcome = decide_after_qa(
                qa.qa_score,
                task.retry_count,
                pass_score=settings.qa_pass_score,
                max_retries=settings.qa_max_retries,
            )
            if outcome == "retry":
                task.retry_count += 1
                task.queue_generation = int(task.queue_generation or 0) + 1
                task.status = "PENDING"
                task.started_at = None
                task.heartbeat_at = None
                task.finished_at = None
                await session.commit()
                await publish_task_event(
                    redis_pubsub,
                    WsTaskEvent(
                        sku_id=task.sku_id,
                        task_id=task.id,
                        node_id=task.node_id,
                        status="PENDING",
                        retry_count=task.retry_count,
                        qa_score=task.qa_score,
                        qa_feedback=task.qa_feedback,
                    ),
                )
                await arq_pool.enqueue_job(
                    "execute_render_task",
                    task.id,
                    _job_id=render_job_id(task),
                )
                return
            if outcome == "failed":
                task.qa_feedback = failure_feedback(
                    task.qa_feedback,
                    score=qa.qa_score,
                    pass_score=settings.qa_pass_score,
                    has_source_image=bool(source_img),
                )
            task.status = "COMPLETED" if outcome == "completed" else "FAILED"
            task.finished_at = utc_now()
            await session.commit()

        incoming = await _project_sku_status(session, sku)
        if sku and incoming and sku.status != incoming:
            sku.status = incoming
            await session.commit()

        await publish_task_event(
            redis_pubsub,
            WsTaskEvent(
                sku_id=task.sku_id,
                sku_status=sku.status if sku else None,
                task_id=task.id,
                node_id=task.node_id,
                status=task.status,  # type: ignore[arg-type]
                retry_count=task.retry_count,
                qa_score=task.qa_score,
                qa_feedback=task.qa_feedback,
                output_url=task.output_url,
            ),
        )


def _utc_value(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


async def recover_stale_render_tasks(ctx: dict[str, Any]) -> None:
    """Requeue jobs whose worker heartbeat disappeared and expire exhausted retries."""
    redis_pubsub: aioredis.Redis = ctx["redis_pubsub"]
    arq_pool = ctx["redis"]
    now = utc_now()
    heartbeat_cutoff = now - timedelta(
        seconds=max(30, settings.render_stale_heartbeat_seconds)
    )
    pending_cutoff = now - timedelta(
        seconds=max(60, settings.render_stale_pending_seconds)
    )
    requeued: list[RenderTask] = []
    changed: list[tuple[RenderTask, SkuProject | None]] = []

    async with AsyncSessionLocal() as session:
        active = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(
                        RenderTask.status.in_(["RENDERING", "QA_CHECK"])
                    )
                    .limit(200)
                )
            ).scalars()
        )
        pending = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(
                        RenderTask.status == "PENDING",
                        RenderTask.updated_at <= pending_cutoff,
                    )
                    .limit(200)
                )
            ).scalars()
        )
        sku_ids = {task.sku_id for task in [*active, *pending]}
        sku_map = {
            sku.id: sku
            for sku in (
                await session.execute(
                    select(SkuProject).where(SkuProject.id.in_(sku_ids))
                )
            ).scalars()
        }

        for task in active:
            heartbeat = _utc_value(
                task.heartbeat_at or task.started_at or task.updated_at
            )
            if heartbeat is None or heartbeat > heartbeat_cutoff:
                continue
            sku = sku_map.get(task.sku_id)
            if task.cancel_requested_at:
                task.status = "CANCELLED"
                task.finished_at = now
            elif task.retry_count < settings.qa_max_retries:
                task.retry_count += 1
                task.queue_generation = int(task.queue_generation or 0) + 1
                task.status = "PENDING"
                task.started_at = None
                task.heartbeat_at = None
                task.finished_at = None
                task.qa_feedback = "Worker 心跳超时，已自动恢复并重新入队"
                requeued.append(task)
            else:
                task.status = "TIMED_OUT"
                task.finished_at = now
                task.qa_feedback = "Worker 心跳超时，且已达到最大恢复次数"
            changed.append((task, sku))

        for task in pending:
            if task.cancel_requested_at:
                task.status = "CANCELLED"
                task.finished_at = now
                changed.append((task, sku_map.get(task.sku_id)))
                continue
            task.queue_generation = int(task.queue_generation or 0) + 1
            task.updated_at = now
            requeued.append(task)
            changed.append((task, sku_map.get(task.sku_id)))

        for sku in set(value.id for value in sku_map.values()):
            await _project_sku_status(session, sku_map[sku])
        await session.commit()

    for task in requeued:
        await arq_pool.enqueue_job(
            "execute_render_task",
            task.id,
            _job_id=render_job_id(task),
        )
    for task, sku in changed:
        await publish_task_event(
            redis_pubsub,
            WsTaskEvent(
                sku_id=task.sku_id,
                sku_status=sku.status if sku else None,
                task_id=task.id,
                node_id=task.node_id,
                status=task.status,  # type: ignore[arg-type]
                retry_count=task.retry_count,
                qa_score=task.qa_score,
                qa_feedback=task.qa_feedback,
                output_url=task.output_url,
            ),
        )


async def execute_collection_job(ctx: dict[str, Any], job_id: str) -> None:
    """Claim and execute one read-only store snapshot collection job."""
    async with AsyncSessionLocal() as session:
        service = CollectionService(PgSnapshotStore(session))
        job = await service.claim(job_id)
        if job is None:
            return
        try:
            completed = await service.execute_claimed(job)
        except Exception:
            logger.exception("collection job %s failed unexpectedly", job_id)
            current = await service.get(job.workspace_id, job_id)
            current.status = "UNKNOWN"
            current.error_code = "collection_worker_exception"
            current.progress = {"percent": 0, "stage": "outcome_unknown"}
            await service.store.update_job(
                current,
                expected_statuses={"RUNNING"},
                expected_cancel=False,
            )
            completed = current
    await ctx["redis_pubsub"].publish(
        settings.redis_pubsub_channel,
        json.dumps(
            {
                "event_type": "COMMERCE_COLLECTION_UPDATED",
                "workspace_id": completed.workspace_id,
                "job_id": completed.id,
                "status": completed.public()["status"],
            }
        ),
    )


async def recover_collection_jobs(ctx: dict[str, Any]) -> None:
    """Mark interrupted jobs UNKNOWN and enqueue queued jobs idempotently."""
    async with AsyncSessionLocal() as session:
        store = PgSnapshotStore(session)
        service = CollectionService(store)
        recovered = await service.recover_stale()
        queued_ids = await store.queued_job_ids(100)
    for job_id in queued_ids:
        await ctx["redis"].enqueue_job(
            "execute_collection_job",
            job_id,
            _job_id=f"collection-{job_id}",
        )
    if recovered:
        logger.warning("marked %s interrupted collection jobs UNKNOWN", recovered)


def intel_day_start(now: datetime) -> datetime:
    local = now.astimezone(INTEL_TIMEZONE)
    return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


async def generate_daily_intel_reports(ctx: dict[str, Any]) -> None:
    """Write one operations brief per workspace, at most once per calendar day.

    Runs unattended, so it must be safe to retry: an existing report for today
    makes the job a no-op instead of appending a duplicate.
    """
    from app.intel.collect import create_report

    today_start = intel_day_start(utc_now())
    async with AsyncSessionLocal() as session:
        workspace_ids = [row[0] for row in (await session.execute(select(Workspace.id))).all()]
        written = 0
        for workspace_id in workspace_ids:
            existing = (
                await session.execute(
                    select(IntelReport.id).where(
                        IntelReport.workspace_id == workspace_id,
                        IntelReport.generated_at >= today_start,
                    ).limit(1)
                )
            ).first()
            if existing:
                continue
            report = await create_report(
                session,
                workspace_id=workspace_id,
                window_hours=24,
                created_by="system",
            )
            # Deliver after persisting: a failed push must never lose the report.
            from app.intel import digest

            delivery = await digest.push_digest(digest.report_dict(report))
            payload = dict(report.payload_json or {})
            payload["delivery"] = delivery
            report.payload_json = payload
            await session.commit()
            if delivery.get("status") == "failed":
                logger.warning("intel digest delivery failed for %s: %s", workspace_id, delivery)
            written += 1
    logger.info("daily intel reports written: %s", written)


class WorkerSettings:
    functions = [plan_sku_project, execute_render_task, execute_collection_job]
    on_startup = startup
    on_shutdown = shutdown
    health_check_interval = 10
    timezone = INTEL_TIMEZONE
    max_jobs = settings.arq_max_jobs
    job_timeout = max(
        300,
        settings.render_video_timeout_seconds + 120,
        settings.render_image_timeout_seconds + 120,
    )
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    cron_jobs = [
        cron(
            recover_stale_render_tasks,
            minute=set(range(60)),
            second=0,
            run_at_startup=True,
            unique=True,
            timeout=60,
            keep_result=0,
        ),
        cron(
            recover_collection_jobs,
            minute=set(range(60)),
            second=5,
            run_at_startup=True,
            unique=True,
            timeout=60,
            keep_result=0,
        ),
        cron(
            generate_daily_intel_reports,
            hour=8,
            minute=0,
            unique=True,
            timeout=180,
            keep_result=0,
        ),
    ]
