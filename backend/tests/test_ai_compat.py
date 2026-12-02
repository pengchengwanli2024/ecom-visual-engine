"""Compatibility mapping: old payload shape <-> shared store."""
from app.ai.compat import memory_content, memory_view, skill_payload, skill_view

SKILL = {
    "id": "s1", "slug": "ozon-image-set", "name": "Ozon 主图套图",
    "description": "3:4 白底", "when_to_use": "ozon, 主图", "body": "步骤",
    "tags": ["ozon", "主图"], "source": "hub-backfill", "enabled": True,
    "updated_at": "2026-12-02T00:00:00+00:00",
}


def test_skill_view_keeps_the_old_frontend_shape():
    view = skill_view(SKILL)
    assert view["instructions"] == "步骤"
    assert view["trigger_keywords"] == ["ozon", "主图"]
    assert view["isBuiltin"] is True  # hub-backfill 视为内置
    assert set(view) >= {"id", "slug", "name", "category", "version", "enabled", "usage_count"}


def test_skill_payload_reads_old_field_names():
    payload = skill_payload({"name": "新技能", "instructions": "正文", "trigger_keywords": ["a"]})
    assert payload["body"] == "正文"
    assert payload["tags"] == ["a"]
    assert payload["source"] == "workbench"
    assert payload["slug"] is None


def test_skill_payload_defaults():
    payload = skill_payload({})
    assert payload["name"] == "未命名技能"
    assert payload["body"] == ""
    assert payload["enabled"] is True


def test_memory_view_derives_a_title():
    view = memory_view({"id": "m1", "content": "客户偏好：纯白底", "source": "hub:manual",
                        "created_at": "2026-12-02T00:00:00+00:00"})
    assert view["title"] == "客户偏好：纯白底"
    assert view["content"] == "客户偏好：纯白底"
    assert view["pinned"] is False


def test_memory_content_falls_back_to_title():
    assert memory_content({"title": "只有标题"}) == "只有标题"
    assert memory_content({"content": " 正文 ", "title": "标题"}) == "正文"
    assert memory_content({}) == ""
