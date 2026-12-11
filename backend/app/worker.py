import asyncio
import hashlib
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
from app.commerce.listing_pg import PgStore
from app.database import AsyncSessionLocal
from app.models import BrandPreset, IntelReport, RenderTask, SkuArtifact, SkuProject, WorkflowRun, Workspace, utc_now
from app.realtime import publish_task_event, publish_workspace_invalidation
from app.schemas import WsTaskEvent
from app.services.comfy_client import (
    ComfyUIClient, RenderExecutor, ServerlessComfyAdapter, configured_serverless_renderers, get_render_executor,
)
from app.services.comfy_dispatch import ComfyDispatch, UNRESOLVED_COMFY_DISPATCH, reconcile_comfy_dispatches
from app.workbench.engine import resolve_video_workflow, resolve_workflow_json
from app.workbench.service import WorkbenchError
from app.workbench.workflow_runs import (
    WORKFLOW_RECOVERY_DELAY,
    claim_background_workflow_node,
    enqueue_background_workflow,
    execute_workflow_node,
    record_background_node_error,
)
from app.workbench.workspaces import reset_workspace_context, set_workspace_context
from app.services.preview import PREVIEW_NOTE, LocalPreviewExecutor, extract_cutout_png
from app.services.qa_policy import decide_after_qa
from app.services.media_review import reference_sha256
from app.services.source_framing import fit_source_photo
from app.services.storage import load_binary_ref, load_media_bytes, store_bytes
from app.services.task_control import (
    RUNNING_RENDER_STATUSES,
    render_heartbeat_cutoff,
    render_job_id,
    stale_render_heartbeat,
    sync_sku_render_status,
)
from app.services.video_evidence import (
    FRAME_SOURCE_CHANGED, VideoEvidenceError, approved_frame_artifact_type,
    read_approved_frame, read_artifact_frame, verify_video,
)
from app.services.video_spec import video_settings
from app.services.topology import WORKFLOW_MAP, build_default_canvas_topology
from app.services.vlm_planner import VisualQAUnavailable, evaluate_render_qa, generate_sku_visual_plan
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


async def _render_with_control(
    comfy: RenderExecutor,
    workflow: dict[str, Any],
    task_id: str,
    timeout_seconds: int = 180,
    expected_generation: int | None = None,
) -> tuple[str | None, str | None]:
    if expected_generation is not None and isinstance(comfy, (ComfyUIClient, ServerlessComfyAdapter)):
        rendering = comfy.submit_and_wait(
            workflow, timeout_seconds=timeout_seconds, dispatch=ComfyDispatch(task_id, expected_generation),
        )
    else:
        rendering = comfy.submit_and_wait(workflow, timeout_seconds=timeout_seconds)
    render_task = asyncio.create_task(rendering)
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
                    return None, "FAILED"
                if (
                    expected_generation is not None
                    and int(task.queue_generation or 1) != expected_generation
                ):
                    return None, "SUPERSEDED"
                if task.status == "CANCELLED" or task.cancel_requested_at:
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
                    return None, "TIMED_OUT"
                task.heartbeat_at = now
                await control_session.commit()
        return await render_task, None
    finally:
        if not render_task.done():
            render_task.cancel()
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


async def _upload_staged_bytes(
    comfy: RenderExecutor,
    content: bytes,
    filename: str,
    *,
    is_auxiliary: bool = False,
) -> str:
    if isinstance(comfy, LocalPreviewExecutor):
        return await comfy.upload_image(content, filename, is_auxiliary=is_auxiliary)
    return await comfy.upload_image(content, filename)


async def _stage_image(
    comfy: RenderExecutor,
    source: str,
    *,
    fit_dimensions: tuple[int, int] | None = None,
    is_auxiliary: bool = False,
) -> str:
    if fit_dimensions:
        original = await load_binary_ref(source)
        if original is not None:
            content, _, filename = original
            fitted = await asyncio.to_thread(fit_source_photo, content, fit_dimensions)
            if fitted is not None:
                filename = f"fitted-{hashlib.sha256(fitted).hexdigest()[:20]}.png"
                content = fitted
            return await _upload_staged_bytes(comfy, content, filename, is_auxiliary=is_auxiliary)
    if source.startswith("/media/"):
        content = await load_media_bytes(source)
        if content is None:
            return source
        return await _upload_staged_bytes(
            comfy, content, source.rsplit("/", 1)[-1], is_auxiliary=is_auxiliary
        )
    if not source.startswith(("http://", "https://", "data:")):
        return source
    loaded = await load_binary_ref(source)
    if loaded is None:
        return source
    content, _mime, filename = loaded
    try:
        return await _upload_staged_bytes(comfy, content, filename, is_auxiliary=is_auxiliary)
    except Exception as exc:
        logger.info("source upload skipped: %s", exc)
        return source


async def _unplanned_sku(session, sku_id: str, revision: int | None = None) -> SkuProject | None:
    sku = await session.get(SkuProject, sku_id, with_for_update=True, populate_existing=True)
    if not sku or (revision is not None and sku.canvas_revision != revision):
        return None
    existing = await session.scalar(select(RenderTask.id).where(RenderTask.sku_id == sku.id).limit(1))
    return sku if existing is None else None


async def plan_sku_project(ctx: dict[str, Any], sku_id: str) -> None:
    """VLM 竞品拉片后落库 10 个子任务，图片入队，视频保持人工审批。"""
    redis_pubsub: aioredis.Redis = ctx["redis_pubsub"]
    arq_pool = ctx["redis"]
    async with AsyncSessionLocal() as session:
        sku = await _unplanned_sku(session, sku_id)
        if not sku:
            return
        revision = sku.canvas_revision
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
            sku = await _unplanned_sku(session, sku_id, revision)
            if sku is None:
                return
            sku.status = "FAILED"
            sku.competitor_analysis = f"策划失败: {exc}"[:2000]
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(event_type="SKU_PLANNED", sku_id=sku_id, sku_status="FAILED"),
            )
            return

        sku = await _unplanned_sku(session, sku_id, revision)
        if sku is None:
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
            payload = spec.model_dump()
            if spec.task_type == "video":
                payload.update(video_settings(payload, document.get("engineConfig", {})))
            task = RenderTask(
                sku_id=sku.id,
                node_id=node_id,
                slot_index=idx,
                task_type=spec.task_type,
                workflow_key=WORKFLOW_MAP[spec.task_type],
                prompt_payload=payload,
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
            if initial_status == "PENDING":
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
        sku.canvas_revision = int(sku.canvas_revision or 0) + 1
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
        if not task or task.status != "PENDING" or not task.queue_generation:
            return
        if ctx.get("job_id") and ctx["job_id"] != render_job_id(task):
            return
        generation = int(task.queue_generation)
        try:
            if task.task_type == "video":
                comfy = ctx.get("comfy_video") or get_render_executor("video")
                ctx["comfy_video"] = comfy
            else:
                comfy = ctx["comfy"]
        except Exception as exc:
            sku = await session.get(SkuProject, task.sku_id)
            task.status = "FAILED"
            task.qa_feedback = f"渲染服务器配置错误: {exc}"
            task.finished_at = utc_now()
            await sync_sku_render_status(session, sku)
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    sku_status=sku.status if sku else None,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="FAILED",
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return

        sku = await session.get(SkuProject, task.sku_id)
        if sku is None:
            return
        brand = await session.get(BrandPreset, sku.brand_id) if sku.brand_id else None

        now = utc_now()
        claim = await session.execute(
            update(RenderTask)
            .where(
                RenderTask.id == task.id,
                RenderTask.status == "PENDING",
                RenderTask.queue_generation == generation,
                ~UNRESOLVED_COMFY_DISPATCH,
            )
            .values(
                status="RENDERING",
                image_check=None,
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
        if task.status != "RENDERING" or task.queue_generation != generation:
            return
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

        queued_inputs = task.queued_inputs_json
        payload = queued_inputs["prompt_payload"] if queued_inputs else task.prompt_payload
        source_images = (queued_inputs["sku"]["source_images"] if queued_inputs else sku.source_images) or []
        cutout_image_url = queued_inputs["sku"]["cutout_image_url"] if queued_inputs else sku.cutout_image_url
        render_brand = queued_inputs["brand"] if queued_inputs else (
            {"negative_prompts": brand.negative_prompts, "moodboard_urls": brand.moodboard_urls} if brand else None
        )
        initial_workflow = queued_inputs["workflow_key"] if queued_inputs else task.workflow_key
        timeout = queued_inputs["timeout_seconds"] if queued_inputs else task.timeout_seconds
        seed = random.randint(100_000, 999_999_999)
        if queued_inputs and not task.retry_count and isinstance(payload.get("seed"), int):
            seed = payload["seed"]
        source_img = cutout_image_url or (source_images[0] if source_images else "source.png")
        if task.task_type != "video" and payload.get("base_image_url"):
            source_img = str(payload["base_image_url"])

        if task.task_type == "video":
            tokens = set_workspace_context("worker", sku.workspace_id, "editor")
            try:
                approval = task.video_approval or {}
                preview_only = isinstance(comfy, LocalPreviewExecutor)
                source_hash = None
                if approval.get("scene_artifact_id") or approval.get("product_source_sha256") or queued_inputs:
                    current_sources = await session.scalar(select(SkuProject.source_images).where(SkuProject.id == sku.id))
                    source_hash = await reference_sha256((current_sources or [""])[0], sku.workspace_id, raise_on_unavailable=True)
                if (
                    queued_inputs and "product_source_sha256" in queued_inputs
                    and queued_inputs["product_source_sha256"] != source_hash
                ) or (approval.get("product_source_sha256") and approval["product_source_sha256"] != source_hash):
                    raise VideoEvidenceError(FRAME_SOURCE_CHANGED)
                if artifact_id := approval.get("scene_artifact_id"):
                    artifact = await session.scalar(select(SkuArtifact).where(
                        SkuArtifact.id == artifact_id, SkuArtifact.sku_id == sku.id,
                        SkuArtifact.workspace_id == sku.workspace_id,
                        SkuArtifact.artifact_type == approved_frame_artifact_type(approval),
                    ))
                    if artifact is None or approval.get("preview_only") is not preview_only:
                        raise VideoEvidenceError("请重新审核视频首帧")
                    content, filename = await read_artifact_frame(
                        approval, workspace_id=sku.workspace_id, product_source_sha256=source_hash,
                        artifact_type=artifact.artifact_type, artifact_ref=artifact.url,
                        metadata=artifact.meta_json or {}, review=artifact.media_review,
                    )
                else:
                    first_frame_review = await session.scalar(select(RenderTask.media_review).where(
                        RenderTask.id == task.source_frame_task_id,
                        RenderTask.sku_id == sku.id,
                    ))
                    content, filename = await read_approved_frame(
                        approval, scene_task_id=task.source_frame_task_id,
                        workspace_id=sku.workspace_id, preview_only=preview_only, scene_review=first_frame_review,
                    )
                staged = await comfy.upload_image(content, filename)
            except Exception as exc:
                await session.refresh(task)
                if task.status != "RENDERING" or int(task.queue_generation or 1) != generation:
                    return
                needs_review = isinstance(exc, VideoEvidenceError)
                task.status = "PAUSED_FOR_APPROVAL" if needs_review else "FAILED"
                task.qa_score = None
                task.qa_feedback = str(exc) if needs_review else f"上传已审核首帧失败: {exc}"
                task.output_url = None
                task.video_check = None
                task.finished_at = utc_now()
                if needs_review:
                    task.video_approval = None
                    task.source_frame_task_id = None
                await sync_sku_render_status(session, sku)
                await session.commit()
                await publish_task_event(redis_pubsub, WsTaskEvent(
                    sku_id=task.sku_id, sku_status=sku.status, task_id=task.id, node_id=task.node_id,
                    status=task.status, retry_count=task.retry_count, qa_feedback=task.qa_feedback,
                ))
                return
            finally:
                reset_workspace_context(tokens)
        else:
            tokens = set_workspace_context("worker", sku.workspace_id, "editor")
            try:
                preserve_frame = (
                    initial_workflow in {"wf_relight_main", "wf_scene_style"}
                    and not payload.get("mask_path")
                    and not payload.get("outpaint_bounds")
                    and not settings.image_workflow_key.strip()
                )
                fit_dimensions = (
                    dimensions_for_ratio(payload.get("aspect_ratio")) if preserve_frame else None
                )
                staged = await _stage_image(comfy, source_img, fit_dimensions=fit_dimensions)
            finally:
                reset_workspace_context(tokens)
        await session.refresh(task)
        if task.status != "RENDERING" or task.cancel_requested_at or int(task.queue_generation or 1) != generation:
            return
        task.heartbeat_at = utc_now()
        await session.commit()
        neg_prompt = (render_brand or {}).get("negative_prompts") or "text, watermark, logo, letters, digits, deformed product"
        if task.qa_feedback and task.retry_count > 0:
            neg_prompt = f"{neg_prompt}, {task.qa_feedback}"

        context_tokens = (
            set_workspace_context("worker", sku.workspace_id, "editor")
            if sku
            else None
        )
        expected_video = None
        try:
            moodboard = ""
            moodboard_urls = (render_brand or {}).get("moodboard_urls") or []
            if task.task_type != "video" and moodboard_urls:
                moodboard = await _stage_image(comfy, moodboard_urls[0], is_auxiliary=True)
            outpaint_bounds = payload.get("outpaint_bounds")
            if task.task_type == "video":
                outpaint_bounds = None
            image_dimensions = None
            if task.task_type != "video" and isinstance(outpaint_bounds, dict):
                image_dimensions = (
                    int(outpaint_bounds.get("base_width") or 768),
                    int(outpaint_bounds.get("base_height") or 768),
                )
            elif task.task_type != "video":
                image_dimensions = dimensions_for_ratio(
                    payload.get("aspect_ratio")
                )
            mask_staged = ""
            if task.task_type != "video" and payload.get("mask_path"):
                mask_staged = await _stage_image(
                    comfy,
                    str(payload["mask_path"]),
                    is_auxiliary=True,
                )
            workflow_key = (
                "wf_inpaint"
                if mask_staged
                else (
                    "wf_outpaint"
                    if isinstance(outpaint_bounds, dict)
                    else initial_workflow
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
            render_params = dict(
                image_path=staged,
                prompt=apply_composition_rules(
                    fix_lens(
                        payload.get("positive_prompt", ""),
                        task.task_type,
                    ),
                    task.task_type,
                    payload.get("safe_area"),
                ),
                negative_prompt=neg_prompt,
                seed=seed,
                # 内置单 LoadImage 的 wf_scene_style 中 moodboard_path 与 image_path 共享节点 2；
                # 当已有货源产品图时不得让品牌情绪板覆盖产品主体，自定义双图模板仍可消费 moodboard_path。
                moodboard_path="" if (staged and workflow_key == "wf_scene_style") else moodboard,
                camera_movement=payload.get("camera_movement") or "",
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
            if task.task_type == "video":
                workflow, expected_video = resolve_video_workflow(workflow_key, payload, **render_params)
            else:
                workflow = resolve_workflow_json(workflow_key, **render_params)
        finally:
            if context_tokens:
                reset_workspace_context(context_tokens)

        output_context = set_workspace_context("worker", sku.workspace_id, "editor") if sku else None
        try:
            output_url, control_status = await _render_with_control(
                comfy,
                workflow,
                task.id,
                timeout_seconds=max(1, int(timeout or 600)),
                expected_generation=generation,
            )
        except Exception as exc:
            await session.refresh(task)
            if task.status != "RENDERING" or task.queue_generation != generation:
                return
            task.status = "FAILED"
            task.qa_feedback = f"渲染引擎异常: {exc}"
            task.finished_at = utc_now()
            await sync_sku_render_status(session, sku)
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    sku_status=sku.status if sku else None,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="FAILED",
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return
        finally:
            if output_context:
                reset_workspace_context(output_context)
        await session.refresh(task)
        if control_status == "SUPERSEDED" or int(task.queue_generation or 1) != generation:
            return
        if (
            control_status in {"CANCELLED", "TIMED_OUT"}
            or task.status in {"CANCELLED", "TIMED_OUT"}
            or task.cancel_requested_at
        ):
            await sync_sku_render_status(session, sku)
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
            await sync_sku_render_status(session, sku)
            await session.commit()
            await publish_task_event(
                redis_pubsub,
                WsTaskEvent(
                    sku_id=task.sku_id,
                    sku_status=sku.status if sku else None,
                    task_id=task.id,
                    node_id=task.node_id,
                    status="FAILED",
                    retry_count=task.retry_count,
                    qa_feedback=task.qa_feedback,
                ),
            )
            return

        if isinstance(comfy, LocalPreviewExecutor):
            preview_check = (
                {"video_check": {"status": "PREVIEW"}} if task.task_type == "video"
                else {"image_check": {"status": "PREVIEW", "method": "placeholder"}}
            )
            completed = await session.execute(update(RenderTask).where(
                RenderTask.id == task.id, RenderTask.status == "RENDERING", RenderTask.queue_generation == generation,
            ).values(
                output_url=output_url, qa_score=None, qa_feedback=PREVIEW_NOTE,
                status="COMPLETED", finished_at=utc_now(), **preview_check,
            ))
            await session.commit()
            if completed.rowcount != 1:
                return
        elif task.task_type == "video":
            checking = await session.execute(update(RenderTask).where(
                RenderTask.id == task.id, RenderTask.status == "RENDERING", RenderTask.queue_generation == generation,
            ).values(status="QA_CHECK", heartbeat_at=utc_now()))
            await session.commit()
            if checking.rowcount != 1:
                return
            await publish_task_event(redis_pubsub, WsTaskEvent(
                sku_id=task.sku_id, task_id=task.id, node_id=task.node_id,
                status="QA_CHECK", retry_count=task.retry_count,
            ))
            tokens = set_workspace_context("worker", sku.workspace_id, "editor")
            try:
                proof = await verify_video(output_url)
                feedback = (
                    f"已解码 {proof['width']}×{proof['height']} 视频，"
                    f"{proof['duration_seconds']:.2f} 秒、{proof['frames']} 帧。请人工复核成片画面。"
                )
                if expected_video:
                    proof["expected_output"] = expected_video.as_evidence()
                    errors = expected_video.format_errors(proof)
                    if errors:
                        proof["status"] = "FAILED"
                        proof["format_errors"] = errors
                        feedback = "成片参数不符：" + "，".join(errors)
            except VideoEvidenceError as exc:
                proof = {"status": "FAILED"}
                feedback = str(exc)
            except Exception:
                logger.exception("video inspection failed for task %s", task_id)
                proof = {"status": "FAILED"}
                feedback = "成片检查未完成，请核对渲染 Worker 日志"
            finally:
                reset_workspace_context(tokens)
            valid = proof["status"] == "DECODED"
            updated = await session.execute(update(RenderTask).where(
                RenderTask.id == task_id,
                RenderTask.status == "QA_CHECK",
                RenderTask.cancel_requested_at.is_(None),
                RenderTask.queue_generation == generation,
            ).values(
                status="COMPLETED" if valid else "FAILED", output_url=output_url if valid else None,
                qa_score=None, qa_feedback=feedback, video_check=proof, finished_at=utc_now(),
            ))
            await session.commit()
            if updated.rowcount != 1:
                return
            await session.refresh(task)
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
            tokens = set_workspace_context("worker", sku.workspace_id, "editor")
            try:
                reference_img = source_images[0] if source_images else None
                qa = await _evaluate_render_qa_with_retry(
                    source_image_url=reference_img,
                    generated_image_url=output_url,
                    safe_area=payload.get("safe_area", "none"),
                    marketplace_profile=profile_to_meta(
                        payload.get("marketplace_profile")
                    ),
                    aspect_ratio=str(payload.get("aspect_ratio") or ""),
                    task_type=task.task_type,
                )
            except Exception as exc:
                logger.exception("render QA crashed for task %s", task.id)
                await session.refresh(task)
                if task.status == "QA_CHECK" and not task.cancel_requested_at and task.queue_generation == generation:
                    task.status = "FAILED"
                    task.qa_score = None
                    task.qa_feedback = str(exc) if isinstance(exc, VisualQAUnavailable) else "质检评估异常，请核对 Worker 日志"
                    task.image_check = {"status": "HOLD", "method": "unavailable"}
                    task.finished_at = utc_now()
                    await sync_sku_render_status(session, sku)
                    await session.commit()
                    await publish_task_event(
                        redis_pubsub,
                        WsTaskEvent(
                            sku_id=task.sku_id,
                            sku_status=sku.status if sku else None,
                            task_id=task.id,
                            node_id=task.node_id,
                            status="FAILED",
                            retry_count=task.retry_count,
                            qa_feedback=task.qa_feedback,
                            output_url=task.output_url,
                            image_check=task.image_check,
                        ),
                    )
                return
            finally:
                reset_workspace_context(tokens)
            # 先刷新再写分数：refresh 会从库里重读并丢弃未提交的赋值，
            # 顺序反了会导致 COMPLETED 任务的 qa_score/qa_feedback 永远是 NULL。
            await session.refresh(task)
            if task.status != "QA_CHECK" or task.cancel_requested_at or task.queue_generation != generation:
                return
            task.qa_score = qa.qa_score
            task.qa_feedback = qa.qa_feedback
            image_check = qa.image_check
            outcome = decide_after_qa(
                0.0 if image_check["status"] == "REJECTED" else qa.qa_score,
                task.retry_count,
                pass_score=settings.qa_pass_score,
                max_retries=settings.qa_max_retries,
            )
            if image_check["status"] == "HOLD":
                outcome = "failed"
            if image_check["status"] == "ASSESSED":
                image_check["status"] = "PASSED" if outcome == "completed" else "REJECTED"
            task.image_check = image_check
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
                        image_check=task.image_check,
                    ),
                )
                await arq_pool.enqueue_job(
                    "execute_render_task",
                    task.id,
                    _job_id=render_job_id(task),
                )
                return
            if outcome == "failed" and (image_check["status"] == "PREVIEW" or (
                image_check.get("identity") == "same" and image_check.get("ratio_matches")
            )):
                task.qa_feedback = failure_feedback(
                    task.qa_feedback,
                    score=qa.qa_score,
                    pass_score=settings.qa_pass_score,
                    has_source_image=bool(reference_img),
                )
            task.status = "COMPLETED" if outcome == "completed" else "FAILED"
            task.finished_at = utc_now()
            await session.commit()

        prev_sku_status = sku.status if sku else None
        incoming = await sync_sku_render_status(session, sku)
        if sku and incoming and prev_sku_status != incoming:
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
                video_check=task.video_check,
                image_check=task.image_check,
            ),
        )


async def recover_stale_render_tasks(ctx: dict[str, Any]) -> None:
    """Requeue jobs whose worker heartbeat disappeared and expire exhausted retries."""
    redis_pubsub: aioredis.Redis = ctx["redis_pubsub"]
    arq_pool = ctx["redis"]
    now = utc_now()
    heartbeat_cutoff = render_heartbeat_cutoff(now, settings.render_stale_heartbeat_seconds)
    pending_cutoff = now - timedelta(
        seconds=max(60, settings.render_stale_pending_seconds)
    )
    serverless = configured_serverless_renderers()
    await asyncio.gather(
        reconcile_comfy_dispatches(ComfyUIClient(), heartbeat_cutoff),
        *(reconcile_comfy_dispatches(executor, heartbeat_cutoff, origin=origin) for origin, executor in serverless.items()),
    )
    requeued: list[RenderTask] = []
    changed: list[tuple[RenderTask, SkuProject | None]] = []

    async with AsyncSessionLocal() as session:
        active = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(
                        RenderTask.status.in_(RUNNING_RENDER_STATUSES),
                        stale_render_heartbeat(heartbeat_cutoff),
                        ~UNRESOLVED_COMFY_DISPATCH,
                    )
                    .order_by(RenderTask.id).limit(200).with_for_update(skip_locked=True)
                )
            ).scalars()
        )
        pending = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(
                        RenderTask.status == "PENDING",
                        RenderTask.queue_generation > 0,
                        RenderTask.updated_at <= pending_cutoff,
                        ~UNRESOLVED_COMFY_DISPATCH,
                    )
                    .order_by(RenderTask.id).limit(200).with_for_update(skip_locked=True)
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

        max_pending_recoveries = max(3, int(settings.qa_max_retries) + 3)
        for task in pending:
            if task.cancel_requested_at:
                task.status = "CANCELLED"
                task.finished_at = now
                changed.append((task, sku_map.get(task.sku_id)))
                continue
            if int(task.queue_generation or 0) >= max_pending_recoveries:
                task.status = "TIMED_OUT"
                task.finished_at = now
                task.qa_feedback = "排队超时，且已达到最大重新入队次数"
                changed.append((task, sku_map.get(task.sku_id)))
                continue
            task.queue_generation = int(task.queue_generation or 0) + 1
            task.updated_at = now
            requeued.append(task)
            changed.append((task, sku_map.get(task.sku_id)))

        for sku in set(value.id for value in sku_map.values()):
            await sync_sku_render_status(session, sku_map[sku])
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
            saved = await service.store.update_job(
                current,
                expected_statuses={"RUNNING"},
                expected_cancel=False,
            )
            if not saved:
                refreshed = await service.store.get_job(job.workspace_id, job_id)
                if refreshed and refreshed.cancel_requested_at:
                    refreshed.status = "CANCELLED"
                    refreshed.error_code = "collection_worker_exception"
                    refreshed.progress = {"percent": 0, "stage": "cancelled_during_error"}
                    await service.store.update_job(
                        refreshed,
                        expected_statuses={"RUNNING"},
                        expected_cancel=True,
                    )
                    current = refreshed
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
    from app.intel.collect import create_report, push_report_digest

    today_start = intel_day_start(utc_now())
    async with AsyncSessionLocal() as session:
        workspace_ids = [row[0] for row in (await session.execute(select(Workspace.id))).all()]
        written = 0
        for workspace_id in workspace_ids:
            try:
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
                result = await push_report_digest(
                    session, report.id, workspace_id=workspace_id, actor_id=None, actor_role="system",
                )
                delivery = (result or {}).get("delivery") or {}
                if delivery.get("status") in {"failed", "unknown"}:
                    logger.warning("intel digest delivery for %s: %s", workspace_id, delivery.get("reason"))
                written += 1
            except Exception:
                await session.rollback()
                logger.exception("daily intel report failed for workspace %s", workspace_id)
    logger.info("daily intel reports written: %s", written)


async def execute_background_workflow(ctx: dict[str, Any], run_id: str) -> None:
    while True:
        async with AsyncSessionLocal() as session:
            dispatch = await claim_background_workflow_node(session, run_id)
            if dispatch is None:
                return
            workspace_id, actor_id, role, node_id, token = dispatch
            context = set_workspace_context(actor_id, workspace_id, role)
            try:
                await execute_workflow_node(session, run_id, node_id, ctx["redis"], dispatch_token=token)
            except WorkbenchError as exc:
                await session.rollback()
                await record_background_node_error(session, run_id, node_id, token, exc.message)
            except TimeoutError:
                await session.rollback()
                await record_background_node_error(session, run_id, node_id, token, "节点执行超时", uncertain=True)
            except Exception:
                logger.exception("Workflow run %s failed at node %s", run_id, node_id)
                await session.rollback()
                await record_background_node_error(
                    session, run_id, node_id, token, "节点执行遇到内部错误", uncertain=True,
                )
            finally:
                reset_workspace_context(context)


async def recover_interrupted_listing_submissions(ctx: dict[str, Any]) -> None:
    async with AsyncSessionLocal() as session:
        workspaces = await PgStore(session).mark_interrupted_submissions()
    for workspace_id in workspaces:
        await publish_workspace_invalidation(ctx["redis_pubsub"], workspace_id, reason="listing_release")


async def recover_background_workflows(ctx: dict[str, Any]) -> None:
    now = utc_now()
    async with AsyncSessionLocal() as session:
        stale = (await session.scalars(
            select(WorkflowRun.id).where(
                WorkflowRun.status == "RUNNING",
                WorkflowRun.execution_json["runner"].as_string() == "worker",
                WorkflowRun.heartbeat_at < now - WORKFLOW_RECOVERY_DELAY,
            ).order_by(WorkflowRun.heartbeat_at).limit(100)
        )).all()
    for run_id in stale:
        await enqueue_background_workflow(ctx["redis"], run_id, recovery_slot=int(now.timestamp()) // 30)


class WorkerSettings:
    functions = [plan_sku_project, execute_render_task, execute_collection_job, execute_background_workflow]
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
            recover_interrupted_listing_submissions,
            second=set(range(8, 60, 10)),
            run_at_startup=True,
            unique=True,
            timeout=20,
            keep_result=0,
        ),
        cron(
            recover_background_workflows,
            second={10, 40},
            run_at_startup=True,
            unique=True,
            timeout=20,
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
