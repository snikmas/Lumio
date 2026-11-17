"""Local orchestration is explicit and never takes ownership of existing servers."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

import pytest

from study_abroad.application.workspace_archive import ArchiveError
from study_abroad.clients import local


def project(tmp_path):
    root = tmp_path / "checkout"
    (root / "frontend").mkdir(parents=True)
    (root / "pyproject.toml").write_text("synthetic")
    (root / "frontend/package.json").write_text(json.dumps({"packageManager": "pnpm@11.15.1"}))
    return root


def test_shipped_entrypoint_help_needs_no_installed_application_dependencies():
    script = Path(__file__).resolve().parents[1] / "scripts/lumio.py"
    child = subprocess.run(
        [sys.executable, "-I", str(script), "backup", "--help"],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "ALL Lumio clients" in child.stdout
    assert "--stopped" in child.stdout


@pytest.mark.parametrize("relative", [".venv", "frontend/node_modules"])
def test_cross_checkout_dependencies_are_refused(tmp_path, relative):
    root = project(tmp_path)
    outside = tmp_path / "another-checkout"
    outside.mkdir()
    (root / relative).symlink_to(outside, target_is_directory=True)
    with pytest.raises(ArchiveError, match="linked dependencies"):
        local._project(root)


def test_setup_uses_only_local_frozen_dependencies_and_build(tmp_path, monkeypatch):
    root = project(tmp_path)
    calls = []
    monkeypatch.setattr(local, "_frontend_tools", lambda _: "/synthetic/pnpm")
    monkeypatch.setattr(local, "_executable", lambda name: f"/synthetic/{name}")
    monkeypatch.setattr(
        local.subprocess, "run", lambda argv, **kwargs: calls.append((argv, kwargs))
    )
    local.setup(root)
    assert calls[0][0] == ["/synthetic/uv", "sync", "--frozen", "--project", str(root)]
    assert calls[0][1]["env"]["UV_PROJECT_ENVIRONMENT"] == str(root / ".venv")
    assert calls[1][0] == ["/synthetic/pnpm", "install", "--frozen-lockfile"]
    assert calls[2][0] == ["/synthetic/pnpm", "build"]
    assert all(row[1]["cwd"] in {root, root / "frontend"} for row in calls)


def test_launcher_passes_explicit_workspace_hosts_ports_and_stops_owned_children(
    tmp_path, monkeypatch
):
    root = project(tmp_path)
    (root / ".venv/bin").mkdir(parents=True)
    (root / ".venv/bin/python").write_text("synthetic executable")
    (root / "frontend/node_modules").mkdir()
    (root / "frontend/.next").mkdir()
    (root / "frontend/.next/BUILD_ID").write_text("synthetic build")
    args = argparse.Namespace(
        workspace=tmp_path / "workspace",
        provider="codex-subscription-sol",
        source_host=["www.manchester.ac.uk"],
        fixtures_dir=None,
        api_port=9876,
        web_port=3987,
        dev=False,
    )
    spawned, stopped = [], []

    class Child:
        def poll(self):
            return None

    def spawn(argv, **kwargs):
        child = Child()
        spawned.append((argv, kwargs, child))
        return child

    monkeypatch.setattr(local, "_frontend_tools", lambda _: "/synthetic/pnpm")
    monkeypatch.setattr(local, "_available_port", lambda _: None)
    monkeypatch.setattr(local, "_ready", lambda *args: None)
    monkeypatch.setattr(local.subprocess, "Popen", spawn)
    monkeypatch.setattr(local, "_stop", lambda children: stopped.extend(children))
    monkeypatch.setattr(local.time, "sleep", lambda _: (_ for _ in ()).throw(KeyboardInterrupt()))
    local.run(root, args)
    backend = spawned[0][0]
    assert backend[0] == str(root / ".venv/bin/python")
    assert backend[backend.index("--workspace") + 1] == str(args.workspace)
    assert backend[backend.index("--provider") + 1] == "codex-subscription-sol"
    assert backend[-2:] == ["--source-host", "www.manchester.ac.uk"]
    assert spawned[1][0] == ["/synthetic/pnpm", "start", "--port", "3987"]
    assert all(row[1]["start_new_session"] for row in spawned)
    assert all(row[1]["env"]["JINGDONG_BACKEND_PORT"] == "9876" for row in spawned)
    assert stopped == [row[2] for row in spawned]


def test_shutdown_does_not_stop_an_unowned_process():
    children = [
        subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True
        )
        for _ in range(3)
    ]
    try:
        local._stop(children[:2])
        assert all(child.poll() is not None for child in children[:2])
        assert children[2].poll() is None
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=5)
