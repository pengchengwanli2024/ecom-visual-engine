from pathlib import Path
from subprocess import CompletedProcess
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from scripts import check_video_workflow, check_worker_render_readiness, deploy_production
from scripts.deploy_production import compose_command


def test_compose_command_uses_both_files_and_observability_profile():
    command = compose_command(Path("/tmp/example.env"), "config", "--quiet")
    assert command[:2] == ["docker", "compose"]
    assert command.count("-f") == 2
    assert "docker-compose.production.yml" in command[-5]
    assert command[-2:] == ["config", "--quiet"]
    assert "observability" in command


def test_compose_uses_selected_env_file_even_with_shell_overrides(tmp_path, monkeypatch):
    env_file = tmp_path / "custom production.env"
    env_file.write_text("APP_DOMAIN=studio.example.org\nENV_FILE=.env\n", encoding="utf-8")
    monkeypatch.setenv("ENV_FILE", "development.env")
    monkeypatch.setenv("APP_DOMAIN", "shell.example.org")

    environment = deploy_production.compose_environment(env_file)

    assert environment["ENV_FILE"] == str(env_file)
    assert "APP_DOMAIN" not in environment


@pytest.mark.parametrize("ready_body", [{"ready": False}, {"ready": True, "checks": {}}])
def test_public_probe_rejects_success_status_without_dependency_readiness(monkeypatch, ready_body):
    def respond(request):
        if request.url.path == "/api/ready":
            return httpx.Response(200, json=ready_body)
        return httpx.Response(200, text="<html></html>", headers={"Content-Type": "text/html"})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(deploy_production.httpx, "Client", lambda **kwargs: client)
    times = iter([0, 0, 1])
    monkeypatch.setattr(deploy_production.time, "monotonic", lambda: next(times))
    monkeypatch.setattr(deploy_production.time, "sleep", lambda _: None)

    with pytest.raises(RuntimeError, match="did not become ready"):
        deploy_production.wait_for_public_url("https://studio.acme.test", 1)


def test_remote_metrics_probe_requires_sample_and_api_scrape(monkeypatch, tmp_path):
    endpoint = "https://metrics.acme.test/api/v1/write"
    commands = []
    results = iter([
        '{"status":"success","data":{"result":[]}}',
        '{"status":"success","data":{"result":[{"value":[1700000000,"1700000000"]}]}}',
    ])

    def run(command, **kwargs):
        commands.append(command)
        return CompletedProcess(command, 0, stdout=next(results))

    monkeypatch.setattr(deploy_production.subprocess, "run", run)
    monkeypatch.setattr(deploy_production.time, "sleep", lambda _: None)
    deploy_production.wait_for_remote_metrics(tmp_path / "production.env", {}, endpoint, 10)

    assert len(commands) == 2
    assert commands[0][-5:-1] == ["-T", "prometheus", "wget", "-qO-"]
    query = parse_qs(urlparse(commands[0][-1]).query)["query"][0]
    assert f'url="{endpoint}"' in query
    assert 'and increase(prometheus_remote_storage_samples_failed_total' in query
    assert 'and increase(prometheus_remote_storage_samples_retried_total' in query
    assert 'up{job="ecomflow-api"} == 1' in query


def test_comfy_probe_reports_missing_nodes_inputs_and_weights_without_posting(monkeypatch):
    requests = []

    def respond(request):
        requests.append((request.method, request.url.path))
        if request.url.path.endswith("/MissingNode"):
            return httpx.Response(404)
        return httpx.Response(200, json={"Loader": {"input": {"required": {
            "ckpt_name": [["installed.safetensors"]], "seed": ["INT"],
        }}}})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(check_video_workflow.httpx, "Client", lambda **kwargs: client)
    errors = []
    result = check_video_workflow.inspect_comfy_nodes("http://comfy.internal", [
        {"class_type": "Loader", "inputs": {"ckpt_name": "required.safetensors"}},
        {"class_type": "MissingNode", "inputs": {}},
    ], errors)

    assert requests == [("GET", "/object_info/Loader"), ("GET", "/object_info/MissingNode")]
    assert result["missing_nodes"] == ["MissingNode"]
    assert result["missing_inputs"] == ["Loader.seed"]
    assert result["missing_weights"] == ["required.safetensors"]
    assert not errors


@pytest.mark.parametrize("provider,key,ready", [("deepseek", "", False), ("openai", "configured-key", True)])
def test_worker_reports_unavailable_local_qa_and_respects_cloud_fallback(monkeypatch, provider, key, ready):
    monkeypatch.setattr(check_worker_render_readiness.shutil, "which", lambda name: "/bin/ffprobe")

    def rejected(url, **kwargs):
        assert url == "https://qa.internal/v1/models"
        return httpx.Response(401, request=httpx.Request("GET", url))

    monkeypatch.setattr(check_video_workflow.httpx, "get", rejected)
    settings = SimpleNamespace(
        comfyui_mode="serverless", comfyui_video_mode="serverless", local_vlm_qa_enabled=True,
        local_vlm_base_url="https://qa.internal/v1", local_vlm_qa_model="qa-model", local_vlm_api_key="qa-token",
        vlm_provider=provider, openai_api_key=key, gemini_api_key="",
    )
    result = check_worker_render_readiness.render_readiness(settings)

    assert result["ready"] is ready
    assert result["scene_vision"] == {"model": "qa-model", "listed": False}
    assert any("HTTP 401" in message for message in result["warnings" if ready else "errors"])


def test_deploy_fails_at_the_worker_gate_before_public_success(monkeypatch, tmp_path, capsys):
    env_file = tmp_path / "prod.env"
    env_file.write_text("APP_PUBLIC_URL=https://studio.acme.test\n", encoding="utf-8")
    monkeypatch.setattr("sys.argv", ["deploy_production.py", "--env-file", str(env_file)])
    commands = []
    monkeypatch.setattr(deploy_production, "run_checked", lambda command, **kwargs: commands.append(command))
    monkeypatch.setattr(deploy_production, "wait_for_public_url", lambda *args: pytest.fail("unexpected public probe"))

    def probe(command, **kwargs):
        assert command[-5:] == ["-T", "arq_worker", "python", "-m", "scripts.check_worker_render_readiness"]
        return CompletedProcess(command, 1, stdout='{"ready":false,"ffprobe":true,"errors":["missing model"]}')

    monkeypatch.setattr(deploy_production.subprocess, "run", probe)
    assert deploy_production.main() == 1
    assert len(commands) == 3
    captured = capsys.readouterr()
    assert "missing model" in captured.err
    assert "production infrastructure ready" not in captured.out


def test_deploy_checks_stored_oauth_credentials_before_reporting_ready(monkeypatch, tmp_path, capsys):
    env_file = tmp_path / "prod.env"
    env_file.write_text("APP_PUBLIC_URL=https://studio.acme.test\n", encoding="utf-8")
    monkeypatch.setattr("sys.argv", ["deploy_production.py", "--env-file", str(env_file)])
    commands = []
    monkeypatch.setattr(deploy_production, "run_checked", lambda command, **kwargs: commands.append(command))
    monkeypatch.setattr(deploy_production, "check_worker_render_readiness", lambda *args: None)
    monkeypatch.setattr(deploy_production, "wait_for_public_url", lambda *args: pytest.fail("unexpected public probe"))

    def probe(command, **kwargs):
        commands.append(command)
        return CompletedProcess(command, 1, stdout='{"ready":false,"unreadable":1}')

    monkeypatch.setattr(deploy_production.subprocess, "run", probe)

    assert deploy_production.main() == 1
    assert commands[-1][-5:] == ["-T", "api", "python", "-m", "scripts.rotate_oauth_credentials"]
    captured = capsys.readouterr()
    assert "OAuth" in captured.err
    assert "production infrastructure ready" not in captured.out
