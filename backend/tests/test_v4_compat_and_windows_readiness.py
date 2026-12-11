"""Regression tests for v4 API compatibility, offline translation quality, and Windows install readiness."""

from __future__ import annotations

import asyncio
from pathlib import Path

from app.services.translator import offline_translate_with_meta
from app.workbench.service import translate_copy

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_requirements_lock_marks_uvloop_non_windows() -> None:
    lock_text = (REPO_ROOT / "backend" / "requirements.lock").read_text(encoding="utf-8")
    uvloop_lines = [
        line.strip()
        for line in lock_text.splitlines()
        if line.strip().startswith("uvloop==")
    ]
    assert uvloop_lines, "uvloop entry missing from requirements.lock"
    for line in uvloop_lines:
        assert 'sys_platform != "win32"' in line or "sys_platform != 'win32'" in line


def test_docker_compose_local_forwards_hybrid_local_and_cloud_engines() -> None:
    compose_local = (REPO_ROOT / "docker-compose.local.yml").read_text(encoding="utf-8")
    for required_var in (
        "LOCAL_VLM_BASE_URL:",
        "COMFYUI_BASE_URL:",
        "COMPUTE_ROUTING_POLICY:",
        "NANO_BANANA_MODEL:",
        "GEMINI_VIDEO_MODEL:",
        "KLING_API_KEY:",
        "SEEDANCE_API_KEY:",
    ):
        assert required_var in compose_local, f"{required_var} missing in docker-compose.local.yml"


def test_windows_doctor_script_guards_optional_pg_isready() -> None:
    doctor_ps1 = (REPO_ROOT / "scripts" / "doctor-local.ps1").read_text(encoding="utf-8")
    assert "Test-Path -LiteralPath $PgIsReady" in doctor_ps1
    assert "[switch]$Docker" in doctor_ps1


def test_offline_translate_precision_grinder_zero_leftover_cjk() -> None:
    for lang in ("de", "en", "ru", "fr"):
        text, translated = offline_translate_with_meta("36档精准研磨", lang)  # type: ignore[arg-type]
        assert translated is True
        assert not any("\u4e00" <= ch <= "\u9fff" for ch in text), f"{lang} leaked CJK: {text}"

        name, name_tr = offline_translate_with_meta("便携不锈钢手冲磨豆机", lang)  # type: ignore[arg-type]
        assert name_tr is True
        assert not any("\u4e00" <= ch <= "\u9fff" for ch in name), f"{lang} leaked CJK: {name}"


def test_translate_copy_accepts_snake_case_target_lang() -> None:
    res = asyncio.run(
        translate_copy(
            {
                "target_lang": "de",
                "title": "便携咖啡磨豆机",
                "sub": "36档精准研磨",
            }
        )
    )
    assert res["lang"] == "de"
    assert res["translated"] is True
    assert "Stufen" in res["sub"]
    assert not any("\u4e00" <= ch <= "\u9fff" for ch in res["sub"])


def test_nginx_api_timeout_supports_local_ai_renders() -> None:
    nginx_conf = (REPO_ROOT / "frontend" / "nginx.conf").read_text(encoding="utf-8")
    assert "proxy_read_timeout 300s;" in nginx_conf


def test_windows_scripts_support_lan_and_utf8_env() -> None:
    quickstart = (REPO_ROOT / "scripts" / "quickstart.ps1").read_text(encoding="utf-8")
    start_local = (REPO_ROOT / "scripts" / "start-local.ps1").read_text(encoding="utf-8")
    doctor_local = (REPO_ROOT / "scripts" / "doctor-local.ps1").read_text(encoding="utf-8")
    assert "-Encoding UTF8" in quickstart
    assert "TrimStart([char]0xFEFF)" in quickstart
    assert "New-NetFirewallRule" in quickstart
    assert "[switch]$Lan" in start_local
    assert "alembic upgrade head" in start_local
    assert "RedirectStandardError" in start_local
    assert "TrimStart([char]0xFEFF)" in start_local
    assert "arq_worker" in doctor_local
    assert "docker info" in doctor_local


def test_windows_ocr_closes_winrt_handles_before_unlink() -> None:
    ocr_src = (REPO_ROOT / "backend" / "app" / "services" / "ocr_service.py").read_text(
        encoding="utf-8"
    )
    assert "for handle in (bitmap, stream):" in ocr_src
    assert "handle.close()" in ocr_src
    assert "except OSError:" in ocr_src


def test_vite_lan_allowed_hosts_and_optional_pip_index() -> None:
    vite_cfg = (REPO_ROOT / "frontend" / "vite.config.ts").read_text(encoding="utf-8")
    dockerfile = (REPO_ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    assert "allowedHosts" in vite_cfg
    assert "ARG PIP_INDEX_URL" in dockerfile
