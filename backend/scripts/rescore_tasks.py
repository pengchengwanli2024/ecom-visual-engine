"""补跑历史任务的质检分数。

场景：早期版本因 refresh 顺序错误，通过质检的任务分数没有落库。
本脚本对"有产物但没分数"的任务重新调用视觉质检，写入分数与反馈，
并按当前阈值重新判定状态（COMPLETED / FAILED）。

用法：
    python scripts/rescore_tasks.py
    python scripts/rescore_tasks.py --limit 3 --apply
    python scripts/rescore_tasks.py --include-video --apply
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.database import AsyncSessionLocal  # noqa: E402
from app.models import RenderTask, SkuProject  # noqa: E402
from app.services.ozon_product_image import profile_to_meta  # noqa: E402
from app.services.qa_policy import decide_after_qa  # noqa: E402
from app.services.vlm_planner import evaluate_render_qa  # noqa: E402
from app.workbench.workspaces import (  # noqa: E402
    reset_workspace_context,
    set_workspace_context,
)

TERMINAL = ("COMPLETED", "FAILED")


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="写入质检结果；默认只读")
    parser.add_argument("--dry-run", action="store_true", help="兼容旧参数，保持只读")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--include-video", action="store_true")
    args = parser.parse_args()

    settings = get_settings()
    async with AsyncSessionLocal() as session:
        stmt = (
            select(RenderTask)
            .where(
                RenderTask.status.in_(TERMINAL),
                RenderTask.qa_score.is_(None),
                RenderTask.output_url.is_not(None),
                RenderTask.output_url != "",
            )
            .order_by(RenderTask.updated_at.desc())
        )
        if not args.include_video:
            stmt = stmt.where(RenderTask.task_type.in_(("main", "scene", "detail")))
        if args.limit:
            stmt = stmt.limit(args.limit)
        tasks = list((await session.execute(stmt)).scalars())
        print(f"待补分任务：{len(tasks)}")
        apply = args.apply and not args.dry_run
        if not apply or not tasks:
            for t in tasks:
                print(f"  {t.id[:8]} {t.task_type:6s} {t.status:10s} {t.output_url}")
            if tasks:
                print("只读模式：确认后加 --apply 才会写入质检结果。")
            return 0

        done = 0
        for task in tasks:
            sku = await session.get(SkuProject, task.sku_id)
            tokens = None
            try:
                if sku is not None:
                    tokens = set_workspace_context("rescore", sku.workspace_id, "editor")
                source = (sku.source_images or [None])[0] if sku else None
                qa = await evaluate_render_qa(
                    source_image_url=source,
                    generated_image_url=task.output_url,
                    safe_area=(task.prompt_payload or {}).get("safe_area", "none"),
                    marketplace_profile=profile_to_meta(
                        (task.prompt_payload or {}).get("marketplace_profile")
                    ),
                    aspect_ratio=str((task.prompt_payload or {}).get("aspect_ratio") or ""),
                )
            except Exception as exc:
                print(f"  {task.id[:8]} 质检失败：{type(exc).__name__}: {exc}")
                continue
            finally:
                if tokens:
                    reset_workspace_context(tokens)

            before = task.status
            task.qa_score = qa.qa_score
            task.qa_feedback = qa.qa_feedback
            outcome = decide_after_qa(
                qa.qa_score,
                task.retry_count,
                pass_score=settings.qa_pass_score,
                max_retries=settings.qa_max_retries,
            )
            # 补分阶段不重新渲染：分数达标即修正为 COMPLETED，否则保持终态但记录分数
            if outcome == "completed":
                task.status = "COMPLETED"
            elif qa.qa_score is not None:
                task.status = "FAILED"
            await session.commit()
            done += 1
            print(f"  {task.id[:8]} {before} -> {task.status} score={qa.qa_score}")

        print(f"完成：{done}/{len(tasks)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
