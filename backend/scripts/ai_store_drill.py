"""Shared AI store drill: skills, memory dedupe, retrieval, bridge auth.

    DATABASE_URL=postgresql+asyncpg://... python scripts/ai_store_drill.py
"""
from __future__ import annotations

import asyncio
import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_ai_drill_{RUN}"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from sqlalchemy import delete

    from app.ai import core, service
    from app.database import AsyncSessionLocal
    from app.models import AiMemory, AiSkill, Workspace, utc_now
    from app.workbench.workspaces import reset_workspace_context, set_workspace_context

    tokens = set_workspace_context("drill", WORKSPACE, "admin")
    try:
        async with AsyncSessionLocal() as session:
            await session.execute(delete(AiMemory).where(AiMemory.workspace_id == WORKSPACE))
            await session.execute(delete(AiSkill).where(AiSkill.workspace_id == WORKSPACE))
            await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
            await session.commit()
            session.add(Workspace(id=WORKSPACE, name="ai drill", slug=f"ai-drill-{RUN}",
                                  created_at=utc_now()))
            await session.commit()

            skill = await service.upsert_skill(session, WORKSPACE, {
                "slug": "ozon-image-set",
                "name": "Ozon 主图套图",
                "description": "主图 3:4 白底、卖点不入图",
                "when_to_use": "ozon, 主图, 白底, 套图",
                "body": "1. 白底 2. 单主体 3. 留白",
                "tags": ["ozon", "主图"],
                "source": "backfill",
            }, actor_id="drill")
            check("skill saved", skill.slug == "ozon-image-set")

            again = await service.upsert_skill(session, WORKSPACE, {
                "slug": "ozon-image-set", "name": "Ozon 主图套图（改）", "body": "更新后的正文",
            })
            check("upsert is idempotent by slug", again.id == skill.id, again.id)
            check("partial update keeps fields", again.description.startswith("主图 3:4"))

            memory, created = await service.add_memory(
                session, WORKSPACE, "客户偏好：Ozon 主图必须纯白底  ", kind="preference", source="drill")
            check("memory created", created is True)
            duplicate, created_again = await service.add_memory(
                session, WORKSPACE, "客户偏好：Ozon 主图必须纯白底", kind="preference")
            check("duplicate memory is deduped", created_again is False and duplicate.id == memory.id)
            check("normalised content", duplicate.content == "客户偏好：Ozon 主图必须纯白底",
                  duplicate.content)

            context = await service.build_context(session, WORKSPACE, "帮我做 ozon 主图")
            check("context returns the matching skill",
                  [item["slug"] for item in context["skills"]] == ["ozon-image-set"],
                  str([item["slug"] for item in context["skills"]]))
            check("context returns the matching memory",
                  len(context["memories"]) == 1 and "白底" in context["memories"][0]["content"])
            check("retrieval bumps use_count",
                  context["memories"][0]["use_count"] == 1,
                  str(context["memories"][0]["use_count"]))

            unrelated = await service.build_context(session, WORKSPACE, "tiktok 视频脚本")
            check("unrelated query gets no skills", unrelated["skills"] == [],
                  str(unrelated["skills"]))

            check("delete memory", await service.delete_memory(session, WORKSPACE, memory.id))
            check("delete skill", await service.delete_skill(session, WORKSPACE, skill.id))

            parsed = core.parse_skill_markdown(
                "---\nname: 选品\nwhen: 选品, 评估\n---\n正文", "xuanpin")
            check("markdown skill parses", parsed["tags"] == ["选品", "评估"])

            await session.execute(delete(AiMemory).where(AiMemory.workspace_id == WORKSPACE))
            await session.execute(delete(AiSkill).where(AiSkill.workspace_id == WORKSPACE))
            await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
            await session.commit()
            print("CLEANUP done")
    finally:
        reset_workspace_context(tokens)
    print("AI STORE DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
