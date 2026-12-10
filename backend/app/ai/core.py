"""Shared AI memory/skill logic (pure): tokenising, ranking, dedupe, markdown skills.

Both the workbench and the chat hub read the same rows; keeping the ranking here
means "which skill applies" has exactly one answer no matter which UI asks.
"""
from __future__ import annotations

import hashlib
import re
from typing import Any, Iterable

CJK = re.compile(r"[\u4e00-\u9fff]")
WORD = re.compile(r"[a-z0-9_]{2,}")


def tokens(text: str) -> set[str]:
    """Latin words plus CJK bigrams (with single-character CJK fallback)."""
    lowered = (text or "").lower()
    words = set(WORD.findall(lowered))
    cjk = "".join(CJK.findall(lowered))
    if len(cjk) == 1:
        cjk_tokens = {cjk}
    else:
        cjk_tokens = {cjk[i : i + 2] for i in range(len(cjk) - 1)}
    return words | cjk_tokens


def overlap(query_tokens: set[str], text_tokens: set[str]) -> int:
    return len(query_tokens & text_tokens)


def rank(
    query: str,
    items: Iterable[dict[str, Any]],
    *,
    text_of,
    limit: int,
    min_score: int = 1,
) -> list[dict[str, Any]]:
    query_tokens = tokens(query)
    if not query_tokens:
        return []
    single_cjk = {tok for tok in query_tokens if len(tok) == 1 and CJK.fullmatch(tok)}
    scored: list[tuple[int, dict[str, Any]]] = []
    for item in items:
        raw_text = text_of(item) or ""
        score = overlap(query_tokens, tokens(raw_text))
        if single_cjk:
            score += sum(1 for tok in single_cjk if tok in raw_text)
        if score >= min_score:
            scored.append((score, item))
    scored.sort(key=lambda pair: (-pair[0], str(pair[1].get("id") or "")))
    return [item for _, item in scored[:limit]]


def normalize_content(text: str) -> str:
    return " ".join((text or "").split()).strip()


def content_hash(text: str) -> str:
    return hashlib.sha256(normalize_content(text).encode("utf-8")).hexdigest()


def parse_skill_markdown(text: str, fallback_slug: str) -> dict[str, Any]:
    """Parse the hub's skill format (`---` front matter + markdown body)."""
    meta: dict[str, str] = {}
    body = text or ""
    if body.startswith("---"):
        parts = body.split("---", 2)
        if len(parts) >= 3:
            for line in parts[1].strip().splitlines():
                if ":" in line:
                    key, value = line.split(":", 1)
                    meta[key.strip().lower()] = value.strip()
            body = parts[2].strip()
    when = meta.get("when", "")
    triggers = [part.strip() for part in re.split(r"[,，、]", when) if part.strip()]
    return {
        "slug": fallback_slug[:80],
        "name": (meta.get("name") or fallback_slug)[:120],
        "description": meta.get("description", ""),
        "when_to_use": when,
        "body": body,
        "tags": triggers,
    }


def skill_text_of(skill: dict[str, Any]) -> str:
    return " ".join(
        str(skill.get(field) or "")
        for field in ("name", "description", "when_to_use", "body")
    ) + " " + " ".join(str(tag) for tag in (skill.get("tags") or []))


def memory_text_of(memory: dict[str, Any]) -> str:
    return str(memory.get("content") or "")


def pick_skills(query: str, skills: Iterable[dict[str, Any]], limit: int = 2) -> list[dict[str, Any]]:
    return rank(query, [s for s in skills if s.get("enabled", True)],
                text_of=skill_text_of, limit=limit)


def pick_memories(query: str, memories: Iterable[dict[str, Any]], limit: int = 5) -> list[dict[str, Any]]:
    return rank(query, memories, text_of=memory_text_of, limit=limit)
