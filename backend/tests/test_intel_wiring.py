"""Wiring checks: agent tool -> intel, and role mapping for /api/agent."""
import asyncio


class _FakeSession:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


def test_intel_brief_tool_returns_brief(monkeypatch):
    asyncio.run(_run_intel_brief_tool(monkeypatch))


async def _run_intel_brief_tool(monkeypatch):
    from app import database
    from app.agent import tools as agent_tools
    from app.intel import collect

    async def fake_build_brief(session, *, workspace_id, window_hours=24, now=None):
        return {
            "workspace_id": workspace_id,
            "window_hours": window_hours,
            "throughput": {"completed": 1},
            "quality": {"avg_score": 8.0},
            "queue": {"stalled": 0},
            "release": {},
            "collection": {},
            "suggestions": [{"id": "x"}],
        }

    monkeypatch.setattr(database, "AsyncSessionLocal", lambda: _FakeSession())
    monkeypatch.setattr(collect, "build_brief", fake_build_brief)

    result = await agent_tools._intel_brief({"window_hours": 12})
    assert result["status"] == "ok"
    assert result["window_hours"] == 12
    assert result["suggestions"] == [{"id": "x"}]


def test_intel_brief_tool_reports_not_ready_without_intel(monkeypatch):
    asyncio.run(_run_missing_intel(monkeypatch))


async def _run_missing_intel(monkeypatch):
    import builtins

    from app.agent import tools as agent_tools

    real_import = builtins.__import__

    def blocked(name, *args, **kwargs):
        if name == "app.intel" or name.startswith("app.intel."):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", blocked)
    result = await agent_tools._intel_brief({})
    assert result["status"] == "not_ready"


def test_agent_tool_paths_gate_at_viewer_not_editor():
    from app.workbench.authz import required_write_role

    # 工具自带 required_role，路径层不能先把它抬成 editor
    assert required_write_role("POST", "/api/agent/tools/commerce.unit_economics") == "viewer"
    assert required_write_role("GET", "/api/agent/tools") is None
    # 其他写接口仍然是 editor
    assert required_write_role("POST", "/api/intel/suggestions/x/apply") == "editor"
