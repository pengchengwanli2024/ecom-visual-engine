from pathlib import Path

import httpx
import pytest

from scripts import deploy_production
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
