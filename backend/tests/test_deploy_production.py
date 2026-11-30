from pathlib import Path

from scripts.deploy_production import compose_command


def test_compose_command_uses_both_files_and_observability_profile():
    command = compose_command(Path("/tmp/example.env"), "config", "--quiet")
    assert command[:2] == ["docker", "compose"]
    assert command.count("-f") == 2
    assert "docker-compose.production.yml" in command[-5]
    assert command[-2:] == ["config", "--quiet"]
    assert "observability" in command
