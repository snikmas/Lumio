"""Real POSIX lifecycle checks, using offline jobs and a synthetic provider CLI."""

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
from research_job_support import origin, staged_jobs
from test_preparation_graph import FIXTURES, REQUEST, counts
from test_research_jobs import FIXTURE_REQUEST

from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs
from study_abroad.application.workspace_archive import ArchiveError
from study_abroad.clients import local

ROOT = Path(__file__).resolve().parents[1]
CLI = "from study_abroad.clients.terminal.cli import main; main()"
IN_FLIGHT = """
import argparse, sys, tempfile
from pathlib import Path
from research_job_support import staged_jobs
from study_abroad.clients.terminal import research_jobs as cli
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
workspace = Path(sys.argv[1])
jobs = staged_jobs(workspace)
original = jobs.tasks_factory
def factory(path, config):
    tasks = original(path, config)
    def complete(**kwargs):
        with tempfile.TemporaryFile() as stdin:
            CodexSubscriptionClient()._run(
                [sys.executable, '-c',
                 'import os,signal,time; from pathlib import Path; '
                 'signal.signal(signal.SIGTERM, signal.SIG_IGN); '
                 'Path("provider.pid").write_text(str(os.getpid())); time.sleep(60)'],
                cwd=workspace, stdin=stdin, timeout=.6)
        raise AssertionError('Synthetic provider unexpectedly returned')
    tasks.inspection_service.backend.client.complete = complete
    return tasks
jobs.tasks_factory = factory
cli.ResearchJobs = lambda _: jobs
cli.ResearchConfiguration.capture = lambda *args, **kwargs: jobs.configuration
cli.run_research_jobs(argparse.Namespace(command='research-worker', workspace=workspace,
    once=False, poll_seconds=.1, provider='deepseek', source_host=['example.edu'],
    supervised_ready_fd=int(sys.argv[2])))
"""


def worker(workspace, *, in_flight=False, fixtures=None):
    read_fd, write_fd = os.pipe()
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join((str(ROOT / "src"), str(ROOT / "tests")))
    argv = (
        [sys.executable, "-c", IN_FLIGHT, str(workspace), str(write_fd)]
        if in_flight
        else [
            sys.executable,
            "-c",
            CLI,
            "research-worker",
            "--workspace",
            str(workspace),
            "--poll-seconds",
            "0.1",
            "--supervised-ready-fd",
            str(write_fd),
        ]
    )
    if fixtures is not None:
        argv += ["--fixtures", str(fixtures)]
    try:
        child = subprocess.Popen(
            argv,
            env=env,
            start_new_session=True,
            pass_fds=(write_fd,),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    finally:
        os.close(write_fd)
    return child, read_fd


def ready(read_fd, child):
    try:
        local._worker_ready(read_fd, child, timeout=15)
    finally:
        os.close(read_fd)


def test_existing_worker_owner_is_reported_without_stopping_it(tmp_path):
    owner, fd = worker(tmp_path)
    contender = None
    try:
        ready(fd, owner)
        contender, fd = worker(tmp_path)
        with pytest.raises(ArchiveError, match="existing owner was left running"):
            ready(fd, contender)
        local._stop([contender], worker=contender, grace=0.1)
        assert owner.poll() is None
    finally:
        owned = [p for p in (contender, owner) if p is not None]
        for child in owned:
            local._stop([child], worker=child, grace=0.1)
            child.communicate(timeout=3)


def test_startup_failure_and_missing_acknowledgement_are_rejected(tmp_path):
    read_fd, write_fd = os.pipe()
    child = subprocess.Popen([sys.executable, "-c", "raise SystemExit(3)"], start_new_session=True)
    os.close(write_fd)
    try:
        with pytest.raises(ArchiveError, match="did not become ready"):
            ready(read_fd, child)
    finally:
        child.wait(timeout=3)
    read_fd, write_fd = os.pipe()
    try:
        with pytest.raises(ArchiveError, match="did not become ready"):
            local._worker_ready(read_fd, child, timeout=0.01)
    finally:
        os.close(read_fd)
        os.close(write_fd)


def test_supervised_poll_reports_states_and_keeps_details_in_explicit_show(tmp_path):
    workspace = tmp_path / "workspace"
    fixtures = tmp_path / "fixtures"
    shutil.copytree(FIXTURES, fixtures)
    preview_marker = "fixture-preview-privacy-marker"
    fixture_file = fixtures / "manchester.json"
    fixture = json.loads(fixture_file.read_text())
    fixture["evidence"][0]["excerpt"] += f" {preview_marker}"
    fixture_file.write_text(json.dumps(fixture))
    jobs = ResearchJobs(workspace, ResearchConfiguration.capture(workspace, fixtures=fixtures))
    request_marker = "fixture-request-privacy-marker"
    chat_id = "00000000-0000-4000-8000-000000000157"
    request = FIXTURE_REQUEST
    queued = jobs.perform("enqueue", chat_id=chat_id, action_id="private-preview", request=request)[
        "data"
    ]
    failing = jobs.perform(
        "enqueue",
        chat_id=chat_id,
        action_id="unsupported-fixture",
        request={**request, "source_url": request["source_url"] + request_marker},
    )["data"]
    child, fd = worker(workspace, fixtures=fixtures)
    try:
        ready(fd, child)
        deadline = time.monotonic() + 10
        while jobs.perform("show", job_id=failing["job_id"])["data"]["state"] != "failed":
            assert child.poll() is None, child.communicate(timeout=2)
            assert time.monotonic() < deadline, "Worker did not finish"
            time.sleep(0.025)
        # Have the process poll an empty queue after both transitions.
        time.sleep(0.2)
    finally:
        local._stop([child], worker=child, grace=2)
        output, stderr = child.communicate(timeout=2)
    assert child.returncode == 0, (output, stderr)
    assert request_marker not in output + stderr
    assert preview_marker not in output + stderr
    assert request["intake"] not in output + stderr
    assert "BSc Computer Science and Mathematics" not in output + stderr
    events = [json.loads(line) for line in output.splitlines()]
    assert events == [
        {"research_worker": "running"},
        {"research_worker": "completed"},
        {"research_worker": "running"},
        {"research_worker": "failed", "error_code": "source_not_found"},
    ]
    detail = subprocess.run(
        [
            sys.executable,
            "-c",
            CLI,
            "research-job",
            "show",
            queued["job_id"],
            "--workspace",
            str(workspace),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    shown = json.loads(detail.stdout)["data"]
    assert shown["request"]["intake"] == request["intake"]
    assert shown["preview"]["draft"]["target"]["programme"] == (
        "BSc Computer Science and Mathematics"
    )
    assert preview_marker in shown["preview"]["draft"]["evidence"][0]["excerpt"]


def test_in_flight_shutdown_reaps_separate_provider_session_and_retains_recovery(
    tmp_path, monkeypatch, capsys
):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    queued = jobs.perform("enqueue", chat_id=chat, action_id="enqueue", request=REQUEST)
    assert queued["ok"], queued
    job_id = queued["data"]["job_id"]
    child, fd = worker(tmp_path, in_flight=True)
    provider_pid = None
    unrelated = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True
    )
    service = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)",
        ],
        start_new_session=True,
    )
    group_signals = []
    killpg = os.killpg

    def record_signal(pid, signum):
        group_signals.append((pid, signum))
        return killpg(pid, signum)

    monkeypatch.setattr(os, "killpg", record_signal)
    try:
        ready(fd, child)
        deadline = time.monotonic() + 15
        while not (tmp_path / "provider.pid").exists():
            assert child.poll() is None, child.communicate(timeout=3)
            assert time.monotonic() < deadline, "Synthetic provider did not start"
            time.sleep(0.02)
        provider_pid = int((tmp_path / "provider.pid").read_text())
        assert os.getpgid(provider_pid) == provider_pid != child.pid
        assert jobs.perform("show", job_id=job_id)["data"]["state"] == "running"
        assert counts(tmp_path) == (1, 0)

        local._stop([child, service], worker=child, grace=0.15)
        assert "Waiting for this launcher's research worker" in capsys.readouterr().out
        assert (child.pid, signal.SIGKILL) not in group_signals
        assert (service.pid, signal.SIGKILL) in group_signals
        assert service.returncode == -signal.SIGKILL
        assert child.returncode == 0, child.communicate(timeout=3)
        with pytest.raises(ProcessLookupError):
            os.kill(provider_pid, 0)
        assert unrelated.poll() is None

        # Graceful shutdown preserves the committed gather stage and requires
        # explicit retry instead of redispatching when a new owner starts.
        fresh = staged_jobs(tmp_path)
        result = fresh.run_once()
        assert result["data"]["idle"]
        retained = fresh.perform("show", job_id=job_id)["data"]
        assert retained["state"] == "failed", retained
        assert retained["error_code"] == "stopped", retained
        assert retained["attempts"] == 1
        assert counts(tmp_path) == (1, 0)
        assert ResearchJobs(tmp_path).applications.list() == []
    finally:
        local._stop([child], worker=child, grace=0.1)
        child.communicate(timeout=3)
        unrelated.terminate()
        unrelated.wait(timeout=3)
        local._stop([service], grace=0.1)
        if provider_pid is not None:
            try:
                os.killpg(provider_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def test_foreground_launcher_repeated_signals_wait_for_provider_cleanup(tmp_path):
    jobs = staged_jobs(tmp_path / "workspace")
    _, chat = origin(jobs.workspace)
    queued = jobs.perform("enqueue", chat_id=chat, action_id="enqueue", request=REQUEST)
    assert queued["ok"], queued
    checkout = tmp_path / "checkout"
    (checkout / ".venv/bin").mkdir(parents=True)
    (checkout / ".venv/bin/python").symlink_to(sys.executable)
    (checkout / "frontend/node_modules").mkdir(parents=True)
    (checkout / "frontend/.next").mkdir()
    (checkout / "frontend/.next/BUILD_ID").write_text("synthetic")
    (checkout / "frontend/package.json").write_text("{}")
    (checkout / "pyproject.toml").write_text("synthetic")
    driver = """
import argparse, subprocess, sys
from pathlib import Path
from study_abroad.clients import local
checkout, workspace = map(Path, sys.argv[1:3])
provider_harness = sys.argv[3]
original = subprocess.Popen
def spawn(argv, **kwargs):
    if 'research-worker' in argv:
        argv = [sys.executable, '-c', provider_harness, str(workspace), argv[-1]]
    else:
        argv = [sys.executable, '-c', 'import time; time.sleep(30)']
    # The fake checkout has no application source; inherit the test PYTHONPATH.
    kwargs.pop('env', None)
    child = original(argv, **kwargs)
    with (workspace / 'children.pids').open('a') as file:
        file.write(str(child.pid) + '\\n')
    return child
local.subprocess.Popen = spawn
local._frontend_tools = lambda _: 'synthetic-pnpm'
local._available_port = lambda _: None
local._ready = lambda *args: None
local.run(checkout, argparse.Namespace(workspace=workspace,
    provider='codex-subscription-sol', source_host=['example.edu'], fixtures_dir=None,
    api_port=18769, web_port=13000, dev=False))
"""
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join((str(ROOT / "src"), str(ROOT / "tests")))
    launcher = subprocess.Popen(
        [sys.executable, "-c", driver, str(checkout), str(jobs.workspace), IN_FLIGHT],
        env=env,
        start_new_session=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        deadline = time.monotonic() + 15
        while not (jobs.workspace / "provider.pid").exists():
            assert launcher.poll() is None, launcher.communicate(timeout=3)
            assert time.monotonic() < deadline
            time.sleep(0.02)
        launcher.send_signal(signal.SIGINT)
        time.sleep(0.05)
        launcher.send_signal(signal.SIGTERM)
        output, error = launcher.communicate(timeout=15)
        assert launcher.returncode == 0, (output, error)
        assert "Stopping this launcher's Lumio processes" in output
        pids = (jobs.workspace / "children.pids").read_text().splitlines()
        pids.append((jobs.workspace / "provider.pid").read_text())
        for pid in pids:
            with pytest.raises(ProcessLookupError):
                os.kill(int(pid), 0)
        retained = jobs.perform("show", job_id=queued["data"]["job_id"])["data"]
        assert (retained["state"], retained["error_code"]) == ("failed", "stopped")
        assert counts(jobs.workspace) == (1, 0)
    finally:
        if launcher.poll() is None:
            launcher.terminate()
        launcher.communicate(timeout=15)


def test_supervised_readiness_waits_for_transient_startup_contention(tmp_path):
    import select
    import sqlite3
    from contextlib import closing

    from study_abroad.infrastructure.persistence.database import initialize_database

    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    with closing(sqlite3.connect(database)) as lock:
        lock.execute("BEGIN EXCLUSIVE")
        child, fd = worker(tmp_path)
        try:
            # Keep the lock until the worker has actually encountered contention.
            readable, _, _ = select.select([child.stdout], [], [], 15)
            assert readable, "Worker did not report its first storage retry"
            event = json.loads(child.stdout.readline())
            assert event["error_code"] == "storage_busy"
            assert event["retry"] == 1
            lock.rollback()
            local._worker_ready(fd, child, timeout=15)
            assert child.poll() is None
        finally:
            os.close(fd)
            local._stop([child], worker=child, grace=2)
            output, stderr = child.communicate(timeout=3)
    assert child.returncode == 0, (output, stderr)
