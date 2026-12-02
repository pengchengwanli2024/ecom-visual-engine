"""Shared AI store: pure ranking/parsing and bridge auth."""
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.ai import core
from app.ai.routes import bridge_router, require_bridge_token


def test_tokens_mix_latin_words_and_cjk_bigrams():
    result = core.tokens("Ozon 主图 white background")
    assert "ozon" in result
    assert "主图" in result
    assert "图 " not in result


def test_rank_orders_by_overlap_and_is_stable():
    items = [
        {"id": "b", "text": "ozon 主图 白底"},
        {"id": "a", "text": "ozon 主图 白底 合规"},
        {"id": "c", "text": "完全无关"},
    ]
    picked = core.rank("ozon 主图 白底", items, text_of=lambda item: item["text"], limit=2)
    assert [item["id"] for item in picked] == ["a", "b"]


def test_rank_returns_nothing_without_overlap():
    items = [{"id": "x", "text": "无关内容"}]
    assert core.rank("tiktok 视频", items, text_of=lambda item: item["text"], limit=2) == []


def test_parse_skill_markdown_reads_front_matter():
    text = "---\nname: 选品检查\ndescription: 五步\nwhen: 选品, 品类、评估\n---\n\n# 正文\n内容"
    skill = core.parse_skill_markdown(text, "xuanpin")
    assert skill["name"] == "选品检查"
    assert skill["when_to_use"].startswith("选品")
    assert skill["tags"] == ["选品", "品类", "评估"]
    assert skill["body"].startswith("# 正文")


def test_parse_skill_markdown_without_front_matter():
    skill = core.parse_skill_markdown("# 只有正文", "plain")
    assert skill["name"] == "plain"
    assert skill["tags"] == []


def test_content_hash_ignores_whitespace():
    assert core.content_hash("  a   b ") == core.content_hash("a b")


# --------------------------------------------------------------------- bridge
class _Settings:
    ai_bridge_token = ""


@pytest.fixture
def client(monkeypatch):
    from app.ai import routes as ai_routes

    monkeypatch.setattr(ai_routes, "get_settings", lambda: _Settings())
    app = FastAPI()
    app.dependency_overrides[ai_routes.get_db_session] = lambda: object()
    app.include_router(bridge_router)
    return app


def test_bridge_is_503_when_token_not_configured(client):
    app = TestClient(client)
    response = app.get("/api/ai/bridge/context?query=x")
    assert response.status_code == 503
    assert response.json()["detail"] == "ai_bridge_not_configured"


def test_bridge_rejects_wrong_token(monkeypatch):
    from app.ai import routes as ai_routes

    class WithToken:
        ai_bridge_token = "secret"

    monkeypatch.setattr(ai_routes, "get_settings", lambda: WithToken())
    app = FastAPI()
    app.dependency_overrides[ai_routes.get_db_session] = lambda: object()
    app.include_router(bridge_router)
    response = TestClient(app).get("/api/ai/bridge/context?query=x",
                                   headers={"X-Bridge-Token": "wrong"})
    assert response.status_code == 401


def test_bridge_token_check_is_constant_time_compatible():
    class Request:
        headers = {"x-bridge-token": "abc"}

    class Settings:
        ai_bridge_token = "abc"

    from app.ai import routes as ai_routes

    original = ai_routes.get_settings
    ai_routes.get_settings = lambda: Settings()
    try:
        require_bridge_token(Request())  # no raise
    finally:
        ai_routes.get_settings = original

def test_bridge_skill_push_requires_the_token(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.ai import routes as ai_routes

    class NoToken:
        ai_bridge_token = ""

    monkeypatch.setattr(ai_routes, "get_settings", lambda: NoToken())
    app = FastAPI()
    app.dependency_overrides[ai_routes.get_db_session] = lambda: object()
    app.include_router(bridge_router)
    response = TestClient(app).post(
        "/api/ai/bridge/skills",
        json={"slug": "x", "name": "X"},
    )
    assert response.status_code == 503


def test_bridge_delete_memory_requires_the_token(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.ai import routes as ai_routes

    class WithToken:
        ai_bridge_token = "secret"

    monkeypatch.setattr(ai_routes, "get_settings", lambda: WithToken())
    app = FastAPI()
    app.dependency_overrides[ai_routes.get_db_session] = lambda: object()
    app.include_router(bridge_router)
    response = TestClient(app).delete(
        "/api/ai/bridge/memory/m1", headers={"X-Bridge-Token": "wrong"})
    assert response.status_code == 401
