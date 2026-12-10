"""Tests for live engine runtime diagnostics and research search query normalization."""

from __future__ import annotations

from app.workbench.authz import required_write_role
from app.workbench.research_search import _clean_search_query
from app.workbench.routes import _build_engine_runtime_status


def test_runtime_status_exposes_readiness_without_leaking_secrets(monkeypatch) -> None:
    from app import config

    config.get_settings.cache_clear()
    monkeypatch.setenv("VLM_PROVIDER", "deepseek")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-live-secret-should-not-leak-9999")
    monkeypatch.setenv("COMFYUI_MODE", "offline")
    config.get_settings.cache_clear()
    try:
        status = _build_engine_runtime_status()
        assert status["vlm"]["provider"] == "deepseek"
        assert status["vlm"]["configured"] is True
        assert status["image_renderer"]["mode"] == "offline"
        assert status["preview_only"] is True
        assert "sk-live-secret" not in str(status)
    finally:
        config.get_settings.cache_clear()


def test_vlm_test_requires_admin_role() -> None:
    assert required_write_role("POST", "/api/engine/vlm/test") == "admin"


def test_clean_search_query_strips_ui_dropdown_noise() -> None:
    query = _clean_search_query(
        "手摇咖啡磨豆机",
        "北美 / Amazon US & Shopify",
        "Amazon + 1688 源头货源",
    )
    assert query == "手摇咖啡磨豆机 Amazon"
    assert "/" not in query
    assert "+" not in query
