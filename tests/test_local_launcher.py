"""Local orchestration is explicit and never takes ownership of existing servers."""

import argparse
import errno
import json
import os
import signal
import socket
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
    (root / "frontend/package.json").write_text(
        json.dumps({"packageManager": "pnpm@11.15.1", "engines": {"node": ">=22.13.0"}})
    )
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
    assert calls[1][0] == [
        str(root / ".venv/bin/python"),
        "-m",
        "study_abroad.clients.local_render_check",
    ]
    assert calls[2][0] == ["/synthetic/pnpm", "install", "--frozen-lockfile"]
    assert calls[3][0] == ["/synthetic/pnpm", "build"]
    assert calls[4][0][-1] == "study_abroad.clients.local_translation_setup"
    assert all(row[1]["cwd"] in {root, root / "frontend"} for row in calls)


@pytest.mark.parametrize("version", ["v22.0.0", "v22.9.0", "v22.12.0"])
def test_setup_rejects_unsupported_node_before_install(tmp_path, monkeypatch, version):
    root = project(tmp_path)
    monkeypatch.setattr(local, "_executable", lambda name: name)
    checked = []

    def output(command, **_):
        checked.append(command)
        return version

    monkeypatch.setattr(local.subprocess, "check_output", output)
    monkeypatch.setattr(local.subprocess, "run", lambda *_, **__: pytest.fail("Started install"))
    with pytest.raises(ArchiveError, match="Node.js 22.13.0 or newer"):
        local.setup(root)
    assert checked == [["node", "--version"]]


def test_frontend_preflight_accepts_exact_minimum_and_pinned_pnpm(tmp_path, monkeypatch):
    root = project(tmp_path)
    monkeypatch.setattr(local, "_executable", lambda name: name)
    versions = {"node": "v22.13.0", "pnpm": "11.15.1"}
    monkeypatch.setattr(local.subprocess, "check_output", lambda command, **_: versions[command[0]])
    assert local._frontend_tools(root) == "pnpm"


def test_render_preflight_reports_missing_system_pillow(monkeypatch):
    from study_abroad.clients import local_render_check

    def run(directory, *command, **kwargs):
        if "import PIL" in command:
            raise local_render_check.LocalRenderError
        if "pdftotext" in command[0]:
            (directory / "sample.txt").write_text(local_render_check.CHINESE_SAMPLE)

    monkeypatch.setattr(local_render_check, "_run_local", run)
    monkeypatch.setattr(local_render_check, "_pdf_fonts", lambda *_: ("Latin", "CJK"))
    monkeypatch.setattr(local_render_check, "render_revision", lambda *_: b"%PDF-1.4")
    results = dict(local_render_check.render_capabilities())
    assert "python3-pil" in results["Document preview"]
    assert results["Writing PDF export"] is None


def test_loopback_port_rejects_active_listener_and_reuses_time_wait():
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        with pytest.raises(ArchiveError, match="already in use"):
            local._available_port(port)
        with socket.create_connection(("127.0.0.1", port), timeout=2) as client:
            server, _ = listener.accept()
            server.close()  # The server is the active closer and enters TIME_WAIT.
            assert client.recv(1) == b""
    with socket.socket() as original_probe:
        with pytest.raises(OSError) as error:
            original_probe.bind(("127.0.0.1", port))
        assert error.value.errno == errno.EADDRINUSE
    local._available_port(port)


@pytest.mark.parametrize("provider", ["codex-subscription-sol", "codex-subscription-astra"])
@pytest.mark.parametrize("failure", [None, "worker", "backend", "frontend", "exit"])
def test_launcher_passes_explicit_workspace_hosts_ports_and_stops_owned_children(
    tmp_path, monkeypatch, failure, provider
):
    root = project(tmp_path)
    (root / ".venv/bin").mkdir(parents=True)
    (root / ".venv/bin/python").write_text("synthetic executable")
    (root / "frontend/node_modules").mkdir()
    (root / "frontend/.next").mkdir()
    (root / "frontend/.next/BUILD_ID").write_text("synthetic build")
    args = argparse.Namespace(
        workspace=tmp_path / "workspace",
        provider=provider,
        source_host=["www.manchester.ac.uk"],
        fixtures_dir=None,
        api_port=9876,
        web_port=3987,
        dev=False,
    )
    spawned, stopped = [], []

    class Child:
        def poll(self):
            if failure == "exit" and self is spawned[1][2]:
                return 1
            return None

    def spawn(argv, **kwargs):
        child = Child()
        spawned.append((argv, kwargs, child))
        return child

    monkeypatch.setattr(local, "_frontend_tools", lambda _: "/synthetic/pnpm")
    monkeypatch.setattr(local, "_available_port", lambda _: None)

    def check_ready(port, child):
        if failure == ("backend" if port == args.api_port else "frontend"):
            raise ArchiveError("Synthetic startup failure")

    def worker_ready(*args):
        if failure == "worker":
            raise ArchiveError("Synthetic startup failure")

    monkeypatch.setattr(local, "_ready", check_ready)
    monkeypatch.setattr(local, "_worker_ready", worker_ready)
    monkeypatch.setattr(local.subprocess, "Popen", spawn)
    monkeypatch.setattr(local, "_stop", lambda children, **_: stopped.extend(children))
    monkeypatch.setattr(local.time, "sleep", lambda _: (_ for _ in ()).throw(KeyboardInterrupt()))
    if failure:
        message = "child exited" if failure == "exit" else "Synthetic"
        with pytest.raises(ArchiveError, match=message):
            local.run(root, args)
    else:
        local.run(root, args)
    worker = spawned[0][0]
    assert worker[3] == "research-worker"
    assert worker[worker.index("--workspace") + 1] == str(args.workspace)
    assert worker[worker.index("--provider") + 1] == args.provider
    assert worker[worker.index("--source-host") + 1] == args.source_host[0]
    assert spawned[0][1]["pass_fds"] == (int(worker[-1]),)
    assert len(spawned) == {"worker": 1, "backend": 2}.get(failure, 3)
    if len(spawned) > 1:
        backend = spawned[1][0]
        assert backend[0] == str(root / ".venv/bin/python")
        assert backend[backend.index("--workspace") + 1] == str(args.workspace)
        assert backend[backend.index("--provider") + 1] == provider
        assert backend[-2:] == ["--source-host", "www.manchester.ac.uk"]
    if len(spawned) > 2:
        assert spawned[2][0] == ["/synthetic/pnpm", "start", "--port", "3987"]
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


@pytest.mark.parametrize("stop_at_spawn", [0, 1, 2])
def test_startup_signal_registers_real_child_before_shutdown(tmp_path, monkeypatch, stop_at_spawn):
    root = project(tmp_path)
    (root / ".venv/bin").mkdir(parents=True)
    (root / ".venv/bin/python").write_text("synthetic executable")
    (root / "frontend/node_modules").mkdir()
    args = argparse.Namespace(
        workspace=tmp_path / "workspace",
        provider="codex-subscription-sol",
        source_host=["example.edu"],
        fixtures_dir=None,
        api_port=18769,
        web_port=13000,
        dev=True,
    )
    created, pipes = [], []
    original_spawn, original_pipe = subprocess.Popen, os.pipe

    def pipe():
        pair = original_pipe()
        pipes.append(pair)
        return pair

    def spawn(argv, **kwargs):
        # A real process exists before Popen returns to the launcher. Deliver
        # the real signal in precisely that previously unowned startup gap.
        child = original_spawn(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        created.append(child)
        if len(created) - 1 == stop_at_spawn:
            os.kill(os.getpid(), signal.SIGINT)
        return child

    monkeypatch.setattr(local, "_frontend_tools", lambda _: "synthetic-pnpm")
    monkeypatch.setattr(local, "_available_port", lambda _: None)
    monkeypatch.setattr(local, "_worker_ready", lambda *args: None)
    monkeypatch.setattr(local, "_ready", lambda *args: None)
    monkeypatch.setattr(local.os, "pipe", pipe)
    monkeypatch.setattr(local.subprocess, "Popen", spawn)
    try:
        local.run(root, args)
        assert len(created) == stop_at_spawn + 1
        assert all(child.poll() is not None for child in created)
        # The launcher's inherited readiness pipe was the first created pair.
        for fd in pipes[0]:
            with pytest.raises(OSError):
                os.fstat(fd)
    finally:
        for child in created:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=3)
