"""Synthetic recovery, mode and shutdown regressions from the whole-app audit."""

import hashlib
import json
import os
import signal
import sqlite3
import subprocess
import sys
import time
import zipfile
from contextlib import closing
from uuid import UUID, uuid4

import pytest
from research_job_support import origin, staged_jobs
from test_preparation_graph import FIXTURES, counts
from test_research_jobs import FIXTURE_REQUEST, enqueue, fixture_jobs, status

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.research_jobs import ResearchJobs
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.clients import local, local_translation_setup
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.domain.models import ApplicationDraft
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure import chinese_translation
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.models import PreparationWorkflowRow, ResearchJobRow
from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository


def test_terminal_web_backup_restore_preserves_bounded_history_and_original_hashes(tmp_path):
    from study_abroad.application.browser import BrowserWorkspace

    source = tmp_path / "source"
    runtime = create_chat_runtime(workspace=source, provider="fixture", fixtures=FIXTURES)
    chat = runtime.create("Synthetic shared chat")["session_id"]
    runtime.send(chat, "help")
    history = ActivityHistory(runtime)
    for _ in range(205):
        history.append(chat, {"kind": "turn", "phase": "done", "status": "complete"})
    uploaded = BrowserWorkspace(runtime).register_upload(
        str(uuid4()), b"%PDF synthetic original", "synthetic.pdf", "transcript"
    )
    assert uploaded["ok"]
    original = next((source / "originals").iterdir())
    checksum = hashlib.sha256(original.read_bytes()).hexdigest()
    archive = tmp_path / "workspace.zip"
    backup(source, archive, stopped=True)
    restore(archive, tmp_path / "restored")
    reopened = create_chat_runtime(
        workspace=tmp_path / "restored", provider="fixture", fixtures=FIXTURES
    )
    assert len(ActivityHistory(reopened).read(chat)) == 200
    assert reopened.view(chat)["messages"] == runtime.view(chat)["messages"]
    assert BrowserWorkspace(reopened).document_list() == BrowserWorkspace(runtime).document_list()
    assert (
        hashlib.sha256((tmp_path / "restored/originals" / original.name).read_bytes()).hexdigest()
        == checksum
    )
    assert hashlib.sha256(original.read_bytes()).hexdigest() == checksum


def test_zero_byte_application_database_is_refused_in_backup_and_restore(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    (source / "applications.sqlite3").touch()
    with pytest.raises(ArchiveError, match="unsupported schema"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    archive = tmp_path / "crafted.zip"
    with zipfile.ZipFile(archive, "w") as output:
        output.writestr("applications.sqlite3", b"")
        output.writestr(
            "manifest.json",
            json.dumps(
                {
                    "format": "lumio-offline-workspace-v1",
                    "consistency": "offline-user-confirmed",
                    "files": {
                        "applications.sqlite3": {
                            "kind": "sqlite",
                            "size": 0,
                            "sha256": hashlib.sha256(b"").hexdigest(),
                        }
                    },
                }
            ),
        )
    with pytest.raises(ArchiveError):
        restore(archive, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
    assert (source / "applications.sqlite3").stat().st_size == 0


def test_orphan_original_is_reported_and_preserved(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    initialize_database(source / "applications.sqlite3")
    (source / "originals").mkdir()
    orphan = source / "originals" / f"{uuid4()}.pdf"
    orphan.write_bytes(b"synthetic interrupted registration")
    with pytest.raises(ArchiveError, match="Unreferenced originals.*preserved"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    assert orphan.read_bytes() == b"synthetic interrupted registration"
    assert not (tmp_path / "invalid.zip").exists()


def test_preparation_owner_mismatch_rejected_on_write_read_and_archive(tmp_path):
    jobs = fixture_jobs(tmp_path / "workspace")
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    first = jobs.applications.save(draft)
    other = draft.model_copy(deep=True)
    other.draft_id = uuid4()
    other.target.target_id = uuid4()
    other.next_action.action_id = uuid4()
    evidence = {item.evidence_id: uuid4() for item in other.evidence}
    for item in other.evidence:
        item.evidence_id = evidence[item.evidence_id]
    for requirement in other.requirements:
        requirement.requirement_id = uuid4()
        requirement.evidence_ids = [evidence[key] for key in requirement.evidence_ids]
    for fee in other.fees:
        fee.evidence_ids = [evidence[key] for key in fee.evidence_ids]
    for scholarship in other.scholarships:
        scholarship.evidence_ids = [evidence[key] for key in scholarship.evidence_ids]
    second = jobs.applications.save(other)
    with jobs.repository.transaction() as tx:
        with pytest.raises(WorkflowConflict):
            tx.put("preparation", first, PreparationRecord(application_id=second), first)
        tx.put("preparation", first, PreparationRecord(application_id=first), first)
    database = tmp_path / "workspace/applications.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        db.execute(
            "UPDATE workflow_records SET payload=? WHERE kind='preparation'",
            (PreparationRecord(application_id=second).model_dump_json(),),
        )
    before = {app.application_id: app.version for app in jobs.applications.list()}
    with pytest.raises(WorkflowConflict), jobs.repository.transaction() as tx:
        tx.preparation(first)
    assert {app.application_id: app.version for app in jobs.applications.list()} == before
    with pytest.raises(ArchiveError, match="invalid saved records"):
        backup(tmp_path / "workspace", tmp_path / "invalid.zip", stopped=True)


def test_current_schema_read_does_not_reserve_sqlite_writer(tmp_path):
    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    with closing(sqlite3.connect(database)) as writer:
        writer.execute("BEGIN IMMEDIATE")
        start = time.monotonic()
        initialize_database(database, require_existing=True)
        engine = create_sqlite_engine(database)
        try:
            with SQLiteWorkflowRepository(engine).transaction(write=False) as tx:
                assert tx.applications() == []
        finally:
            engine.dispose()
        assert time.monotonic() - start < 1


def test_restored_mixed_queue_holds_live_work_until_deliberate_mode_choice(tmp_path):
    workspace = tmp_path / "workspace"
    live = staged_jobs(workspace)
    _, chat = origin(workspace)
    live_job = enqueue(live, chat)
    fixtures = fixture_jobs(workspace)
    fixture_job = enqueue(fixtures, uuid4(), FIXTURE_REQUEST)
    archive = tmp_path / "queue.zip"
    backup(workspace, archive, stopped=True)
    restored = tmp_path / "restored"
    restore(archive, restored)
    offline = ResearchJobs(restored, worker_configuration=fixtures.configuration)
    assert offline.run_once()["data"]["state"] == "completed"
    assert status(offline, fixture_job)["state"] == "completed"
    assert offline.run_once()["data"]["idle"]
    held = status(offline, live_job)
    assert held["state"] == "queued" and held["error_code"] == "worker_mode_held"
    assert counts(restored) == (0, 0)
    restarted = ResearchJobs(restored, worker_configuration=fixtures.configuration)
    assert restarted.run_once()["data"]["idle"]
    assert counts(restored) == (0, 0)
    deliberate = staged_jobs(restored)
    deliberate.worker_configuration = live.configuration
    assert deliberate.run_once()["data"]["state"] == "completed"
    assert counts(restored) == (1, 1)


@pytest.mark.parametrize("state", ["running", "queued"])
def test_inconsistent_workflow_isolated_across_two_restarts(tmp_path, state):
    jobs = fixture_jobs(tmp_path)
    broken = enqueue(jobs, uuid4(), FIXTURE_REQUEST, action="broken")
    healthy = enqueue(jobs, uuid4(), FIXTURE_REQUEST, action="healthy")
    with jobs.repository.transaction() as tx:
        row = tx.session.get(PreparationWorkflowRow, UUID(broken["workflow_id"]))
        row.revision += 1
        job = tx.session.get(ResearchJobRow, UUID(broken["job_id"]))
        job.state = state
        job.payload = {**job.payload, "state": state}
    first = fixture_jobs(tmp_path)
    assert first.run_once()["data"]["state"] == "completed"
    assert status(first, healthy)["state"] == "completed"
    stopped = status(first, broken)
    assert stopped["state"] == "failed" and stopped["error_code"] == "workflow_corrupt"
    assert stopped["allowed_actions"] == ["show"]
    second = fixture_jobs(tmp_path)
    assert second.run_once()["data"]["idle"]
    assert status(second, broken)["attempts"] == 1


def test_empty_translation_files_do_not_look_installed(tmp_path, monkeypatch):
    monkeypatch.setattr(chinese_translation, "MODEL_DIR", tmp_path)
    for name in (
        "model/model.bin",
        "model/config.json",
        "model/shared_vocabulary.json",
        "sentencepiece.model",
    ):
        target = tmp_path / name
        target.parent.mkdir(exist_ok=True)
        target.touch()
    assert not chinese_translation.installed()


def test_setup_smokes_and_repairs_corrupt_pack_without_network(tmp_path, monkeypatch):
    model = tmp_path / "installed"
    model.mkdir()
    (model / "broken").write_text("retained until replacement verified")
    archive = tmp_path / "pack.zip"
    with zipfile.ZipFile(archive, "w") as output:
        for name in local_translation_setup.FILES:
            output.writestr(f"{model.name}/{name}", b"synthetic usable pack")
    monkeypatch.setattr(local_translation_setup, "MODEL_DIR", model)
    monkeypatch.setattr(
        local_translation_setup, "DIGEST", hashlib.sha256(archive.read_bytes()).hexdigest()
    )
    monkeypatch.setattr(local_translation_setup, "installed", lambda: True)
    verified = []

    def verify(directory):
        verified.append(directory)
        if (directory / "broken").exists():
            raise RuntimeError("synthetic invalid model")
        assert (directory / "model/model.bin").read_bytes() == b"synthetic usable pack"

    monkeypatch.setattr(local_translation_setup, "verify_model", verify)
    local_translation_setup.install(archive)
    assert len(verified) == 2
    assert not (model / "broken").exists()
    assert (model / "model/model.bin").read_bytes() == b"synthetic usable pack"


def test_foreground_shutdown_cancels_and_reaps_detached_provider(tmp_path):
    driver = r"""
import signal, sys, tempfile
from pathlib import Path
import uvicorn
from study_abroad.clients.web.__main__ import LocalServer
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
from study_abroad.infrastructure.providers.errors import ProviderError
server = LocalServer(uvicorn.Config('synthetic:app'))
signal.signal(signal.SIGTERM, server.handle_exit)
workspace = Path(sys.argv[1])
try:
    with tempfile.TemporaryFile() as stdin:
        CodexSubscriptionClient()._run([sys.executable, '-c',
            'import os, signal, time; from pathlib import Path; '
            'signal.signal(signal.SIGTERM, signal.SIG_IGN); '
            'Path("provider.pid").write_text(str(os.getpid())); time.sleep(60)'],
            cwd=workspace, stdin=stdin, timeout=None)
except ProviderError as error:
    (workspace / 'outcome').write_text(error.code)
else:
    raise AssertionError('Provider result must remain unconfirmed')
"""
    service = subprocess.Popen(
        [sys.executable, "-c", driver, str(tmp_path)], start_new_session=True
    )
    provider_pid = None
    try:
        deadline = time.monotonic() + 10
        while not (tmp_path / "provider.pid").exists():
            assert service.poll() is None
            assert time.monotonic() < deadline
            time.sleep(0.02)
        provider_pid = int((tmp_path / "provider.pid").read_text())
        local._stop([service], provider_services=[service], grace=0.01)
        assert service.returncode == 0
        assert (tmp_path / "outcome").read_text() == "stopped"
        with pytest.raises(ProcessLookupError):
            os.kill(provider_pid, 0)
    finally:
        if service.poll() is None:
            service.kill()
            service.wait(timeout=3)
        if provider_pid is not None:
            try:
                os.killpg(provider_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def test_application_listing_batches_children_for_one_ten_and_twenty_five(tmp_path):
    import re

    from sqlalchemy import event

    from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository

    samples = []
    for count in (1, 10, 25):
        database = tmp_path / f"applications-{count}.sqlite3"
        initialize_database(database)
        engine = create_sqlite_engine(database)
        repository = SQLiteApplicationRepository(engine)
        fixture = (FIXTURES / "manchester.json").read_text()
        for _ in range(count):
            replacements = {}

            def replacement(match, replacements=replacements):
                return replacements.setdefault(match[0], str(uuid4()))

            fresh = re.sub(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", replacement, fixture)
            repository.save(ApplicationDraft.model_validate_json(fresh))
        statements = []

        def count_query(
            _connection, _cursor, statement, _parameters, _context, _many, statements=statements
        ):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        event.listen(engine, "before_cursor_execute", count_query)
        try:
            start = time.monotonic()
            assert len(repository.list()) == count
            elapsed = time.monotonic() - start
            samples.append(len(statements))
            print(
                f"application-list count={count} SELECTs={len(statements)} elapsed={elapsed:.6f}s"
            )
        finally:
            engine.dispose()
    assert len(set(samples)) == 1
    assert max(samples) <= 8


def test_shipped_backup_restore_commands_select_installed_environment(tmp_path):
    import shutil
    from pathlib import Path

    source = tmp_path / "source"
    source.mkdir()
    initialize_database(source / "applications.sqlite3")
    script = Path(__file__).resolve().parents[1] / "scripts/lumio.py"
    system_python = shutil.which("python3")
    assert system_python is not None
    archive = tmp_path / "workspace.zip"
    saved = subprocess.run(
        [
            system_python,
            "-I",
            str(script),
            "backup",
            "--workspace",
            str(source),
            "--archive",
            str(archive),
            "--stopped",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert json.loads(saved.stdout)["files"] == 1
    restored = tmp_path / "restored"
    recovered = subprocess.run(
        [
            system_python,
            "-I",
            str(script),
            "restore",
            "--archive",
            str(archive),
            "--destination",
            str(restored),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert json.loads(recovered.stdout)["files"] == 1
    assert (restored / "applications.sqlite3").is_file()


def test_fixture_api_does_not_start_saved_gmail_monitoring(tmp_path, monkeypatch):
    import asyncio

    from fastapi import FastAPI

    from study_abroad.api.gmail import gmail_lifespan
    from study_abroad.application.browser import BrowserWorkspace

    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    app = FastAPI()
    app.state.workspace = BrowserWorkspace(runtime)

    async def boot():
        # No pilot is installed: fixture startup must not even access a connected account.
        async with gmail_lifespan(app):
            await asyncio.sleep(0)

    asyncio.run(boot())


def test_standalone_worker_defaults_to_offline_for_queued_live_work(tmp_path):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    queued = enqueue(jobs, chat)
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "research-worker",
            "--workspace",
            str(tmp_path),
            "--once",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert json.loads(result.stdout)["data"]["idle"]
    held = status(jobs, queued)
    assert held["state"] == "queued" and held["error_code"] == "worker_mode_held"
    assert counts(tmp_path) == (0, 0)
