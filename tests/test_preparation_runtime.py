import json
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest

from study_abroad.application.preparation_runtime import open_preparation_workflow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
ENTRY = "from study_abroad.clients.terminal.cli import main; main()"


@pytest.mark.parametrize("kind", ["empty", "unrelated"])
def test_reads_never_initialize_unrecognized_database_files(tmp_path, kind):
    from study_abroad.application.errors import ApplicationStorageError
    from study_abroad.application.tool_runtime import WorkspaceApplications

    database = tmp_path / "applications.sqlite3"
    database.touch()
    if kind == "unrelated":
        db = sqlite3.connect(database)
        db.execute("CREATE TABLE unrelated (value TEXT)")
        db.close()
    before = database.read_bytes()
    with pytest.raises(ApplicationStorageError):
        WorkspaceApplications(database).list()
    child = subprocess.run(
        [sys.executable, "-c", ENTRY, "list", "--database", str(database), "--json"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert child.returncode != 0
    assert database.read_bytes() == before


@pytest.mark.parametrize("revision", ["0006", "head"])
@pytest.mark.parametrize("mode", ["threads", "processes"])
def test_concurrent_workspace_reads_upgrade_once(tmp_path, revision, mode):
    from alembic import command
    from alembic.config import Config

    from study_abroad.application.tool_runtime import WorkspaceApplications

    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme(
            "https://www.comp.nus.edu.sg/programmes/ug/cs/", intake="AY2027/28"
        ).data.draft
        identifier = service.save_application(draft)
    database = tmp_path / "applications.sqlite3"
    if revision != "head":
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
        command.downgrade(config, revision)
    barrier = Barrier(2)

    def read(_):
        barrier.wait(timeout=10)
        if mode == "threads":
            return str(WorkspaceApplications(database).get(identifier).application_id)
        child = subprocess.run(
            [
                sys.executable,
                "-c",
                ENTRY,
                "get",
                str(identifier),
                "--database",
                str(database),
                "--json",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert child.returncode == 0, child.stderr
        return json.loads(child.stdout)["application_id"]

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert list(workers.map(read, range(2))) == [str(identifier), str(identifier)]
    assert WorkspaceApplications(database).get(identifier).draft == draft


@pytest.mark.parametrize("entry", ["get", "list", "status", "chat", "terminal"])
def test_existing_workspace_reads_upgrade_legacy_schema(tmp_path, entry):
    from alembic import command
    from alembic.config import Config

    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.tool_runtime import WorkspaceApplications

    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme(
            "https://www.comp.nus.edu.sg/programmes/ug/cs/", intake="AY2027/28"
        ).data.draft
        identifier = service.save_application(draft)
    database = tmp_path / "applications.sqlite3"
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    command.downgrade(config, "0006")
    repository = WorkspaceApplications(database)
    if entry == "get":
        assert repository.get(identifier).draft == draft
    elif entry == "list":
        assert [app.application_id for app in repository.list()] == [identifier]
    elif entry == "status":
        assert repository.status(identifier).application_id == identifier
    elif entry == "chat":
        runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
        session_id = runtime.create()["session_id"]
        runtime.select(session_id, str(identifier))
        assert runtime.view(session_id)["selected_application_id"] == str(identifier)
    else:
        child = subprocess.run(
            [
                sys.executable,
                "-c",
                ENTRY,
                "get",
                str(identifier),
                "--database",
                str(database),
                "--json",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert child.returncode == 0, child.stderr
        assert json.loads(child.stdout)["application_id"] == str(identifier)
    assert repository.get(identifier).draft.source_gaps == []


def test_chat_preparation_controls_survive_process_restart(tmp_path):
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme(
            "https://www.comp.nus.edu.sg/programmes/ug/cs/", intake="AY2027/28"
        ).data.draft
        identifier = str(service.save_application(draft))
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(FIXTURES),
        ],
        input=f"/select {identifier}\n/clarify\n/pause\n/application-status\n/quit\n",
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert '"paused":true' in result.stdout
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        assert service.get_application_status(identifier).paused
        assert service.get_application(identifier).draft == draft
    # A separate workflow command reads the same stored application, without a model.
    arguments = tmp_path / "input.json"
    arguments.write_text(json.dumps({"application_id": identifier}))
    reopened = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "workflow",
            "get_application_status",
            "--workspace",
            str(tmp_path),
            "--fixtures",
            str(FIXTURES),
            "--input-file",
            str(arguments),
        ],
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert reopened.returncode == 0, reopened.stderr
    assert json.loads(reopened.stdout)["paused"] is True


@pytest.mark.parametrize(
    "provider,fixtures,hosts",
    [
        ("fixture", None, None),
        ("fixture", FIXTURES, ["example.edu"]),
        ("deepseek", FIXTURES, ["example.edu"]),
        ("deepseek", None, None),
        ("unselected", None, None),
    ],
)
def test_preparation_rejects_ambiguous_source_mode_before_storage(
    tmp_path, provider, fixtures, hosts
):
    with (
        pytest.raises(ValueError),
        open_preparation_workflow(
            tmp_path, provider=provider, fixtures=fixtures, source_hosts=hosts
        ),
    ):
        pytest.fail("An invalid source policy opened a workflow")
    assert not (tmp_path / "applications.sqlite3").exists()


def test_deepseek_routes_share_budget_and_disable_unconfigured_search(tmp_path):
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.tool_runtime import (
        DEFAULT_DEVELOPMENT_LEDGER,
        live_inspection_service,
    )

    chats = [
        create_chat_runtime(
            workspace=tmp_path / name, provider="deepseek", source_hosts=["example.edu"]
        )
        for name in ("first", "second")
    ]
    inspection = live_inspection_service(
        provider="deepseek", cache=tmp_path / "cache", source_hosts=["example.edu"]
    )
    assert all(chat.route == "deepseek:deepseek-flash:high" for chat in chats)
    assert all(chat.model.client.budget.path == DEFAULT_DEVELOPMENT_LEDGER for chat in chats)
    assert inspection.backend.client.budget.path == DEFAULT_DEVELOPMENT_LEDGER
    assert inspection.backend.allow_search is False
    assert not (tmp_path / "cache").exists()


def test_deepseek_requires_consent_and_retains_sanitized_provider_error(tmp_path, monkeypatch):
    from study_abroad.agent.chat import ChatError
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
    from study_abroad.infrastructure.providers.errors import ProviderError

    calls = []

    def fail(self, **kwargs):
        calls.append(kwargs)
        raise ProviderError("provider_timeout", "Synthetic timeout.")

    monkeypatch.setattr(DeepSeekClient, "complete", fail)
    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        budget_ledger=tmp_path / "test-costs.sqlite3",
    )
    identifier = runtime.create()["session_id"]
    with pytest.raises(ChatError, match="deepseek:deepseek-flash:high"):
        runtime.send(identifier, "Synthetic message")
    assert not calls
    runtime.consent(identifier, granted=True)
    with pytest.raises(ChatError, match="Synthetic timeout"):
        runtime.send(identifier, "Synthetic message")
    assert len(calls) == 1
    reopened = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        budget_ledger=tmp_path / "test-costs.sqlite3",
    ).view(identifier)
    assert reopened["error_code"] == "provider_timeout"
    assert reopened["pending"] == ["model"]
    assert reopened["messages"][0]["data"]["content"] == "Synthetic message"


def test_chat_explicit_target_choice_resumes_without_duplicate(tmp_path):
    from uuid import uuid4

    from study_abroad.application.tool_runtime import fixture_tools

    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme(
            "https://www.comp.nus.edu.sg/programmes/ug/cs/", intake="AY2027/28"
        ).data.draft
        identifier = str(service.save_application(draft))
    fresh_inspection = draft.model_copy(deep=True, update={"draft_id": uuid4()})
    tools = {
        t.name: t
        for t in fixture_tools(database=tmp_path / "applications.sqlite3", fixtures=FIXTURES)
    }
    result = tools["save_application"].invoke({"draft": fresh_inspection.model_dump(mode="json")})
    assert result["ok"] is False and result["data"]["saved"] is False
    assert result["error"]["code"] == "target_choice_required"
    resolution = result["error"]["resolution_id"]
    chosen = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(FIXTURES),
        ],
        input=f"/choose {resolution} resume {identifier}\n/application-status\n/quit\n",
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert chosen.returncode == 0, chosen.stderr
    assert '"state":"resolved"' in chosen.stdout
    assert '"paused":false' in chosen.stdout
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        assert [str(app.application_id) for app in service.list_applications()] == [identifier]
        assert service.list_target_choices()[0].state == "resolved"


def test_invalid_pause_preserves_pending_chat_work(tmp_path):
    from types import SimpleNamespace
    from uuid import uuid4

    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.errors import ApplicationNotFound
    from study_abroad.clients.terminal.preparation_controls import run_preparation_control

    runtime = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    runtime.interrupt_after = ["model"]
    session_id = runtime.create()["session_id"]
    before = runtime.send(session_id, "inspect https://www.comp.nus.edu.sg/programmes/ug/cs/")
    assert before["pending"] == ["tools"]
    args = SimpleNamespace(
        workspace=tmp_path, provider="fixture", fixtures_dir=FIXTURES, source_host=None
    )
    with pytest.raises(ApplicationNotFound):
        run_preparation_control(
            "/pause", str(uuid4()), args=args, runtime=runtime, session_id=session_id
        )
    assert runtime.view(session_id) == before


def test_upgrade_keeps_writer_reservation_between_migration_steps(tmp_path, monkeypatch):
    from contextlib import contextmanager

    from alembic import command
    from alembic.config import Config
    from alembic.runtime.migration import MigrationContext

    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme(
            "https://www.comp.nus.edu.sg/programmes/ug/cs/", intake="AY2027/28"
        ).data.draft
        identifier = service.save_application(draft)
    database = tmp_path / "applications.sqlite3"
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    command.downgrade(config, "0006")
    begin = MigrationContext.begin_transaction
    checked = []

    @contextmanager
    def transaction(context, _per_migration=False):
        with begin(context, _per_migration=_per_migration):
            yield
        if _per_migration:
            # A competitor must remain excluded after each revision, until the
            # entire planned upgrade chain commits. A per-step commit is unsafe.
            child = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    """
import sqlite3, sys
connection = sqlite3.connect(sys.argv[1], timeout=0)
try:
    connection.execute("BEGIN IMMEDIATE")
except sqlite3.OperationalError as error:
    assert "locked" in str(error)
else:
    raise SystemExit("writer reservation released between migration steps")
""",
                    str(database),
                ],
                capture_output=True,
                text=True,
                timeout=10,
            )
            assert child.returncode == 0, child.stderr
            checked.append(True)

    monkeypatch.setattr(MigrationContext, "begin_transaction", transaction)
    command.upgrade(config, "head")
    assert len(checked) >= 3
    from study_abroad.application.tool_runtime import WorkspaceApplications

    assert WorkspaceApplications(database).get(identifier).draft == draft
