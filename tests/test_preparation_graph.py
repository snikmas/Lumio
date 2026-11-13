"""Real split orchestration with deterministic public-page/provider doubles."""

import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import select
from test_live_programme_backend import URL, Client, Fetcher

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_graph import PreparationGraph
from study_abroad.application.preparation_stages import STAGES
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.infrastructure.persistence.models import PreparationStageRow
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
REQUEST = {"source_url": URL, "intake": "September 2027"}


def live_runtime(path):
    rt = create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)

    # Keep the conversation model offline; only its research route uses real
    # source/extraction orchestration, with counters surviving OS process death.
    class Pages(Fetcher):
        def fetch(self, url):
            with (path / "fetches.txt").open("a") as f:
                f.write(url + "\n")
            return super().fetch(url)

    class Provider(Client):
        def complete(self, **kwargs):
            with (path / "extractions.txt").open("a") as f:
                f.write("extract\n")
            return super().complete(**kwargs)

    service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=Pages(), client=Provider(), allow_search=False),
        cache_namespace="offline-staged-test",
    )
    rt.preparation_tasks.source_mode = "live"
    rt.preparation_tasks.inspection_service = service
    return rt


def identity(result):
    return {k: result["data"]["workflow"][k] for k in ("workflow_id", "workflow_revision")}


def counts(path):
    return tuple(
        len((path / name).read_text().splitlines()) if (path / name).exists() else 0
        for name in ("fetches.txt", "extractions.txt")
    )


def interrupt_after(monkeypatch, boundary):
    original = PreparationGraph._node

    def node(self, name):
        execute = original(self, name)

        def run(state):
            result = execute(state)
            if name == boundary and not result.get("error_code"):
                raise KeyboardInterrupt
            return result

        return run

    monkeypatch.setattr(PreparationGraph, "_node", node)


def test_happy_path_missing_scope_and_read_actions(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    question = rt.preparation_control(chat, "start", {"source_url": URL})
    assert question["kind"] == "clarification"
    assert counts(tmp_path) == (0, 0)
    result = rt.preparation_control(chat, "start", REQUEST)
    assert result["kind"] == "preview", result
    progress = result["data"]["workflow"]["progress"]
    assert progress["last_committed_stage"] == "present_preview"
    assert len(progress["artifact_refs"]) == 5
    assert progress["execution_state"] == "preview_ready"
    assert "Language requirements remain unestablished." in result["data"]["draft"]["source_gaps"]
    assert counts(tmp_path) == (1, 1)
    assert rt.applications.list() == []
    rt.preparation_control(chat, "list")
    rt.preparation_control(chat, "show")
    restored = rt.preparation_control(
        chat, "activate", {"selector": identity(result)["workflow_id"]}
    )
    assert restored["data"]["draft"] == result["data"]["draft"]
    assert counts(tmp_path) == (1, 1)
    saved = rt.preparation_control(chat, "save", identity(restored), action_id="save-exact")
    assert saved["ok"], saved
    assert rt.preparation_control(chat, "save", identity(restored), action_id="save-exact") == saved
    assert len(rt.applications.list()) == 1


@pytest.mark.parametrize("boundary", STAGES)
def test_fresh_os_process_reconciles_stage_commit_before_checkpoint(tmp_path, boundary):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    child = """
import os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from test_preparation_graph import live_runtime, REQUEST
from study_abroad.application.preparation_graph import PreparationGraph
original = PreparationGraph._node
def node(self, name):
    execute = original(self, name)
    def run(state):
        result = execute(state)
        if name == sys.argv[4]:
            os._exit(73)
        return result
    return run
PreparationGraph._node = node
live_runtime(Path(sys.argv[2])).preparation_control(sys.argv[3], "start", REQUEST)
"""
    process = subprocess.run(
        [sys.executable, "-c", child, str(Path(__file__).parent), str(tmp_path), chat, boundary],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert process.returncode == 73, process.stderr
    rt = live_runtime(tmp_path)
    before = rt.preparation_control(chat, "show")
    assert before["data"]["workflow"]["phase"] == "researching"  # reads do not recover
    assert "continue" in before["data"]["workflow"]["progress"]["allowed_actions"]
    refs = before["data"]["workflow"]["progress"]["artifact_refs"]
    assert list(refs) == list(STAGES[: STAGES.index(boundary) + 1])
    result = rt.preparation_control(chat, "continue", identity(before))
    assert result.get("kind") == "preview", result
    assert counts(tmp_path) == (1, 1)
    for name, ref in refs.items():
        assert result["data"]["workflow"]["progress"]["artifact_refs"][name] == ref
    assert rt.applications.list() == []


def test_unknown_extraction_needs_explicit_retry_using_preserved_sources(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    provider = rt.preparation_tasks.inspection_service.backend.client
    original = provider.complete

    def unknown(**kwargs):
        original(**kwargs)
        raise KeyboardInterrupt

    provider.complete = unknown
    with pytest.raises(KeyboardInterrupt):
        rt.preparation_control(chat, "start", REQUEST, action_id="unknown")
    rt = live_runtime(tmp_path)
    rt.preparation_tasks.recover_interrupted(chat)
    before = rt.preparation_control(chat, "show")
    result = rt.preparation_control(chat, "continue", identity(before))
    assert result["error"]["code"] == "retry_required"
    assert counts(tmp_path) == (1, 1)
    result = rt.preparation_control(chat, "retry", identity(before), action_id="retry-unknown")
    assert result["kind"] == "preview", result
    assert counts(tmp_path) == (1, 2)
    assert result["data"]["workflow"]["retry_count"] == 1
    replay = rt.preparation_control(chat, "retry", identity(before), action_id="retry-unknown")
    assert replay["data"]["draft"] == result["data"]["draft"]
    assert counts(tmp_path) == (1, 2)


def test_stale_sources_and_explicit_refresh_preserve_history(tmp_path, monkeypatch):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    rt.preparation_tasks.recover_interrupted(chat)
    service = rt.preparation_tasks.inspection_service
    now = service.clock()
    service.clock = lambda: now + timedelta(days=2)
    before = rt.preparation_control(chat, "show")
    assert before["data"]["workflow"]["progress"]["stale"]
    blocked = rt.preparation_control(chat, "continue", identity(before))
    assert blocked["error"]["code"] == "refresh_required", blocked
    assert counts(tmp_path) == (1, 0)
    before = rt.preparation_control(chat, "show")
    service.clock = lambda: datetime.now(UTC)
    refreshed = rt.preparation_control(chat, "refresh", identity(before))
    assert refreshed["kind"] == "preview", refreshed
    assert refreshed["data"]["workflow"]["request_revision"] == 2
    assert counts(tmp_path) == (2, 1)
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        assert len(tx.session.scalars(select(PreparationStageRow)).all()) > 5


@pytest.mark.parametrize("damage", ["hash", "owner", "delete", "lineage"])
def test_corrupt_artifacts_never_trigger_research(tmp_path, monkeypatch, damage):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "extract_requirements")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    rt.preparation_tasks.recover_interrupted(chat)
    before = rt.preparation_control(chat, "show")
    with rt.preparation_tasks.repository.transaction() as tx:
        rows = tx.session.scalars(select(PreparationStageRow)).all()
        row = next(r for r in rows if r.stage == "gather_sources")
        payload = json.loads(json.dumps(row.payload))
        if damage == "hash":
            payload["payload"]["manifest"]["pages"][0]["text"] += "fake"
        elif damage == "owner":
            payload["chat_id"] = str(UUID(int=1))
        elif damage == "lineage":
            payload["input_ref"] = str(UUID(int=2))
        else:
            tx.session.delete(row)
        if damage != "delete":
            row.payload = payload
    result = rt.preparation_control(chat, "continue", identity(before))
    assert result["error"]["code"] == "stage_artifact_unavailable", result
    assert counts(tmp_path) == (1, 1)


def test_checkpoint_contains_only_references(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    result = rt.preparation_control(chat, "start", REQUEST)
    with rt._graph(chat) as (_, config):
        from study_abroad.application.preparation_graph import _execution

        saver, _ = _execution.get()
        config = {
            "configurable": {"thread_id": f"preparation:{chat}:{identity(result)['workflow_id']}:1"}
        }
        checkpoint = saver.get(config)
        values = checkpoint["channel_values"]
        assert "Example University" not in json.dumps(values)
        assert "pages" not in values and "draft" not in values


def test_stop_after_sources_and_deliberate_continue(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    fetcher = rt.preparation_tasks.inspection_service.backend.fetcher
    fetch = fetcher.fetch

    def stop_after_fetch(url):
        page = fetch(url)
        rt.store.update(chat, status="stopping", stop_requested=True)
        return page

    fetcher.fetch = stop_after_fetch
    stopped = rt.preparation_control(chat, "start", REQUEST)
    assert stopped["error"]["code"] == "stopped"
    assert counts(tmp_path) == (1, 0)
    assert stopped["data"]["workflow"]["progress"]["last_committed_stage"] == "gather_sources"
    continued = rt.preparation_control(chat, "continue", identity(stopped))
    assert continued["kind"] == "preview", continued
    assert counts(tmp_path) == (1, 1)
    assert continued["data"]["workflow"]["retry_count"] == 0


def test_a_b_a_preserves_execution_identity_and_exact_inputs(tmp_path, monkeypatch):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    a = rt.preparation_control(chat, "show")
    b = rt.preparation_control(chat, "start", {"source_url": "https://example.edu/other"})
    assert b["kind"] == "clarification"
    restored = rt.preparation_control(chat, "activate", {"selector": identity(a)["workflow_id"]})
    assert (
        restored["data"]["workflow"]["progress"]["artifact_refs"]
        == a["data"]["workflow"]["progress"]["artifact_refs"]
    )
    result = rt.preparation_control(chat, "continue", identity(restored))
    assert result["kind"] == "preview", result
    assert counts(tmp_path) == (1, 1)
    b_again = rt.preparation_control(chat, "activate", {"selector": identity(b)["workflow_id"]})
    assert (
        b_again["data"]["workflow"]["pending_clarification"]
        == b["data"]["workflow"]["pending_clarification"]
    )
    assert rt.applications.list() == []


def test_retry_limit_is_shared_across_extraction_attempts(tmp_path):
    from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError

    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    client = rt.preparation_tasks.inspection_service.backend.client
    client.error = SubscriptionError("subscription_timeout", "Synthetic timeout.")
    result = rt.preparation_control(chat, "start", REQUEST)
    assert result["error"]["code"] == "subscription_timeout"
    for attempt in range(2):
        result = rt.preparation_control(chat, "retry", identity(result))
        assert result["data"]["workflow"]["retry_count"] == attempt + 1
    result = rt.preparation_control(chat, "retry", identity(result))
    assert result["error"]["code"] == "retry_limit"
    assert counts(tmp_path) == (1, 3)


def test_failed_refresh_keeps_saved_application_and_historical_preview(tmp_path):
    from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError

    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    result = rt.preparation_control(chat, "start", REQUEST)
    saved = rt.preparation_control(chat, "save", identity(result))
    identifier = UUID(saved["data"]["application_id"])
    previous = rt.applications.get(identifier)
    client = rt.preparation_tasks.inspection_service.backend.client
    client.error = SubscriptionError("subscription_timeout", "Synthetic timeout.")
    failed = rt.preparation_control(
        chat, "start", {"application_id": str(identifier), "refresh": True}
    )
    assert failed["error"]["code"] == "subscription_timeout"
    assert rt.applications.get(identifier) == previous
    assert len(rt.applications.list()) == 1


def test_route_change_requires_explicit_refresh_without_dispatch(tmp_path, monkeypatch):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    rt.preparation_tasks.recover_interrupted(chat)
    before = rt.preparation_control(chat, "show")
    rt.preparation_tasks.inspection_service.cache_namespace = "different-route"
    result = rt.preparation_control(chat, "continue", identity(before))
    assert result["error"]["code"] == "refresh_required"
    assert counts(tmp_path) == (1, 0)


def test_scripted_chat_runs_same_stages_under_nested_graph(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    view = rt.send(chat, f"inspect {URL} --intake 'September 2027'")
    result = json.loads(
        next(m["data"]["content"] for m in reversed(view["messages"]) if m["type"] == "tool")
    )
    assert result["kind"] == "preview", result
    assert result["data"]["workflow"]["progress"]["last_committed_stage"] == "present_preview"
    assert counts(tmp_path) == (1, 1)
    assert rt.applications.list() == []


def test_consent_revoked_after_gather_blocks_next_provider_dispatch(tmp_path):
    rt = live_runtime(tmp_path)
    rt.route = "offline-live-guard"
    chat = rt.create(cloud_consent=True)["session_id"]
    fetcher = rt.preparation_tasks.inspection_service.backend.fetcher
    original = fetcher.fetch

    def revoke(url):
        page = original(url)
        rt.consent(chat, granted=False)
        return page

    fetcher.fetch = revoke
    result = rt.preparation_control(chat, "start", REQUEST)
    assert result["error"]["code"] == "cloud_consent_required"
    assert counts(tmp_path) == (1, 0)
    assert "continue" not in result["data"]["workflow"]["progress"]["allowed_actions"]


def test_busy_observer_does_not_offer_recovery_or_reclassify_live_operation(tmp_path, monkeypatch):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    with rt.store.claim(chat):
        observed = live_runtime(tmp_path).view(chat)["workflow_summary"]
        assert observed["phase"] == "researching"
        assert not {"continue", "retry", "refresh"}.intersection(
            observed["progress"]["allowed_actions"]
        )
    observed = rt.view(chat)["workflow_summary"]
    assert observed["phase"] == "researching"
    assert "continue" in observed["progress"]["allowed_actions"]


def test_stale_abandoned_work_offers_refresh_and_executes_without_revision_conflict(
    tmp_path, monkeypatch
):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    service = rt.preparation_tasks.inspection_service
    now = service.clock()
    service.clock = lambda: now + timedelta(days=2)
    observed = rt.preparation_control(chat, "show")
    assert observed["data"]["workflow"]["progress"]["allowed_actions"] == ["show", "refresh"]
    service.clock = lambda: datetime.now(UTC)
    result = rt.preparation_control(chat, "refresh", identity(observed))
    assert result["kind"] == "preview", result
    assert counts(tmp_path) == (2, 1)


def test_staged_migration_refuses_data_loss(tmp_path):
    from alembic import command
    from alembic.config import Config

    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    rt.preparation_control(chat, "start", REQUEST)
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{tmp_path / 'applications.sqlite3'}")
    with pytest.raises(RuntimeError, match="Preparation stages exist"):
        command.downgrade(config, "0008")


def test_completed_application_with_corrupt_stage_offers_only_supported_actions(tmp_path):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", REQUEST)
    saved = rt.preparation_control(chat, "save", identity(preview))
    with rt.preparation_tasks.repository.transaction() as tx:
        row = tx.session.scalars(select(PreparationStageRow)).first()
        row.payload = {"damaged": True}
    shown = rt.preparation_control(chat, "show")
    assert shown["data"]["application"] == saved["data"]["application"]
    assert shown["data"]["workflow"]["progress"]["allowed_actions"] == ["show"]
    assert shown["data"]["workflow"]["progress"]["error_code"] == "stage_artifact_unavailable"


def test_legacy_preview_upgrade_does_not_invent_intermediate_results(tmp_path):
    from alembic import command
    from alembic.config import Config

    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    target = json.loads((FIXTURES / "manchester.json").read_text())["target"]
    preview = rt.preparation_control(
        chat, "start", {"source_url": target["candidate_url"], "intake": target["intake"]}
    )
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{tmp_path / 'applications.sqlite3'}")
    command.downgrade(config, "0008")
    reopened = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    restored = reopened.preparation_control(chat, "show")
    assert restored["data"]["draft"] == preview["data"]["draft"]
    assert restored["data"]["workflow"]["progress"]["execution_state"] == "legacy"
    assert restored["data"]["workflow"]["progress"]["artifact_refs"] == {}
    assert reopened.applications.list() == []


def test_terminal_and_chat_continue_share_preserved_stage_results(tmp_path, monkeypatch, capsys):
    from study_abroad.clients.terminal.preparation_tasks import run_task_control

    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    assert run_task_control("/continue-workflow", "", runtime=rt, session_id=chat)
    terminal = json.loads(capsys.readouterr().out)
    assert terminal["kind"] == "preview", terminal
    view = rt.send(chat, "continue")
    result = json.loads(
        next(m["data"]["content"] for m in reversed(view["messages"]) if m["type"] == "tool")
    )
    assert result["data"]["draft"] == terminal["data"]["draft"]
    assert counts(tmp_path) == (1, 1)
