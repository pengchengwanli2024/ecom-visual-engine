"""Security and integrity tests for Inkling Hub."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

HUB_DIR = Path(__file__).resolve().parents[1]
if str(HUB_DIR) not in sys.path:
    sys.path.insert(0, str(HUB_DIR))

import comfy  # noqa: E402
import ecomflow_bridge  # noqa: E402
import mcp_server  # noqa: E402
import plugins  # noqa: E402
import web  # noqa: E402


def test_comfy_resolve_upload_image_confines_to_upload_dir(tmp_path: Path, monkeypatch) -> None:
    upload_dir = tmp_path / "uploads"
    upload_dir.mkdir()
    sample = upload_dir / "abc123.png"
    sample.write_bytes(b"\x89PNG\r\n\x1a\n")
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"secret")

    monkeypatch.setattr(comfy, "UPLOAD_DIR", upload_dir)
    assert comfy.resolve_upload_image("/api/uploads/abc123.png") == sample
    assert comfy.resolve_upload_image("abc123.png") == sample

    for bad in ("/api/uploads/../secret.png", "../secret.png", str(outside), "/etc/passwd", "missing.png"):
        with pytest.raises(comfy.ComfyError):
            comfy.resolve_upload_image(bad)


def test_web_fetch_blocks_redirect_to_loopback(monkeypatch) -> None:
    async def fake_assert_public(url: str) -> str:
        if "127.0.0.1" in url or "localhost" in url:
            raise web.FetchError("blocked internal url")
        return url

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            assert kwargs.get("follow_redirects") is False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def stream(self, method: str, url: str):
            async def _iter():
                if False:
                    yield b""

            resp = SimpleNamespace(
                status_code=302,
                is_redirect=True,
                headers={"location": "http://127.0.0.1:8000/admin"},
                aiter_bytes=lambda: _iter(),
                url=url,
            )

            class _Ctx:
                async def __aenter__(self):
                    return resp

                async def __aexit__(self, *args):
                    return False

            return _Ctx()

    monkeypatch.setattr(web, "assert_public_url", fake_assert_public)
    monkeypatch.setattr(web.httpx, "AsyncClient", FakeAsyncClient)

    with pytest.raises(web.FetchError, match="blocked internal url"):
        asyncio.run(web.fetch("https://public.acme.test/redirect"))


def test_plugins_public_host_blocks_ipv4_mapped_loopback_and_metadata() -> None:
    assert asyncio.run(plugins._public_host("::ffff:127.0.0.1")) is False
    assert asyncio.run(plugins._public_host("169.254.169.254")) is False
    assert asyncio.run(plugins._public_host("localhost")) is False


def test_mcp_skill_delete_requires_exact_stem_or_name(tmp_path: Path, monkeypatch) -> None:
    skills_dir = tmp_path / "skills"
    skills_dir.mkdir()
    monkeypatch.setattr(mcp_server, "BASE", tmp_path)
    skill_a = skills_dir / "alpha-skill.md"
    skill_a.write_text("---\nname: Alpha Skill\n---\nbody\n", encoding="utf-8")
    skill_b = skills_dir / "beta-skill.md"
    skill_b.write_text("---\nname: Beta Skill\n---\nbody\n", encoding="utf-8")

    # Generic frontmatter tokens must never delete a skill.
    assert "未找到" in mcp_server.skill_delete("name")
    assert "未找到" in mcp_server.skill_delete("---")
    assert skill_a.exists()
    assert skill_b.exists()

    # Exact frontmatter name deletes only the matching file.
    msg = mcp_server.skill_delete("Alpha Skill")
    assert "已删除" in msg
    assert not skill_a.exists()
    assert skill_b.exists()


def test_ecomflow_bridge_delete_memory_calls_bridge_endpoint(monkeypatch) -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["token"] = request.headers.get("x-bridge-token")
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(ecomflow_bridge, "BASE", "http://127.0.0.1:8000")
    monkeypatch.setattr(ecomflow_bridge, "TOKEN", "bridge-secret")
    orig_client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: orig_client(transport=httpx.MockTransport(handler), **kwargs),
    )

    ok = asyncio.run(ecomflow_bridge._delete_memory("mem-42"))
    assert ok is True
    assert captured["method"] == "DELETE"
    assert captured["url"] == "http://127.0.0.1:8000/api/ai/bridge/memory/mem-42"
    assert captured["token"] == "bridge-secret"
