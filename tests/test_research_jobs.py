"""Durable local queue, real process exclusion, cancellation and crash recovery."""

import json
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from research_job_support import origin, staged_jobs
from test_preparation_graph import FIXTURES, REQUEST, counts, identity

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_workflows import PreparationWorkflow
from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.infrastructure.persistence.models import ResearchJobRow
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError

SUPPORT = Path(__file__).with_name("research_job_support.py")
FIXTURE_REQUEST = {
    k: v
    for k, v in json.loads((FIXTURES / "manchester.json").read_text())["target"].items()
    if k in {"intake"}
}
FIXTURE_REQUEST["source_url"] = json.loads((FIXTURES / "manchester.json").read_text())["target"][
    "candidate_url"
]


def enqueue(jobs, chat, request=REQUEST, action="start", **kwargs):
    result = jobs.perform("enqueue", chat_id=chat, action_id=action, request=request, **kwargs)
    assert result["ok"], result
    return result["data"]


def status(jobs, job):
    result = jobs.perform("show", job_id=job["job_id"])
    assert result["ok"], result
    return result["data"]


def process(path, mode="normal"):
    return subprocess.Popen(
        [sys.executable, str(SUPPORT), str(path), mode],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def boundary(path, proc):
    deadline = time.monotonic() + 12
    while not (path / "boundary").exists():
        if proc.poll() is not None:
            out, err = proc.communicate()
            pytest.fail(f"Worker exited early: {out} {err}")
        if time.monotonic() >= deadline:
            proc.kill()
            out, err = proc.communicate()
            pytest.fail(f"Worker did not reach boundary: {out} {err}")
        time.sleep(0.02)


def finish(proc):
    out, err = proc.communicate(timeout=15)
    assert proc.returncode == 0, (out, err)
    return json.loads(out)


def fixture_jobs(path):
    config = ResearchConfiguration.capture(path, fixtures=FIXTURES)
    return ResearchJobs(path, config)


@pytest.mark.parametrize("modified", [False, True])
def test_archived_fixture_job_relocates_only_with_the_recorded_fingerprint(tmp_path, modified):
    checkout_a = tmp_path / "checkout-a"
    fixtures_a = checkout_a / "tests/fixtures/programmes"
    fixtures_b = tmp_path / "checkout-b/tests/fixtures/programmes"
    shutil.copytree(FIXTURES, fixtures_a)
    shutil.copytree(FIXTURES, fixtures_b)
    workspace_a = tmp_path / "workspace-a"
    workspace_b = tmp_path / "workspace-b"
    configuration = ResearchConfiguration.capture(workspace_a, fixtures=fixtures_a)
    original = ResearchJobs(workspace_a, configuration)
    queued = enqueue(original, str(uuid4()), FIXTURE_REQUEST)
    archive = tmp_path / "backup.zip"
    backup(workspace_a, archive, stopped=True)
    checkout_a.rename(tmp_path / "checkout-a-offline")
    assert not fixtures_a.exists()
    restore(archive, workspace_b)

    fixture_file = fixtures_b / "manchester.json"
    expected_bytes = fixture_file.read_bytes()
    if modified:
        fixture_file.write_bytes(expected_bytes + b"\n")
    worker = ResearchJobs(workspace_b, fixtures_dir=fixtures_b)
    outcome = worker.run_once()["data"]
    assert outcome["job_id"] == queued["job_id"]
    assert outcome["workflow_id"] == queued["workflow_id"]
    assert outcome["configuration"] == queued["configuration"]
    assert outcome["attempts"] == queued["attempts"] == 1
    if modified:
        assert outcome["state"] == "failed" and outcome["result_ref"] is None
        assert outcome["failure"]["code"] == "fixture_snapshot_unavailable"
        assert "matching shipped fixtures" in outcome["failure"]["next_action"]
        retry = worker.perform("retry", job_id=queued["job_id"], action_id="retry-moved")
        assert retry["error"]["code"] == "fixture_snapshot_unavailable"
        fixture_file.write_bytes(expected_bytes)
        assert worker.perform("retry", job_id=queued["job_id"], action_id="retry-moved")["ok"]
        outcome = worker.run_once()["data"]
        assert outcome["attempts"] == 2
    assert outcome["state"] == "completed" and outcome["result_ref"]
    assert outcome["preview"]["draft"]["target"]["programme"] == (
        "BSc Computer Science and Mathematics"
    )
    saved = worker.save_preview(queued["job_id"], action_id="relocated-explicit-save")
    assert saved["ok"], saved
    shown = status(ResearchJobs(workspace_b, fixtures_dir=fixtures_b), queued)
    assert shown["result_ref"] == outcome["result_ref"]
    assert shown["result_application_id"]


def test_enqueue_has_no_dispatch_durable_preview_explicit_save_reopen(tmp_path, monkeypatch):
    jobs = fixture_jobs(tmp_path)

    def forbidden(*args, **kwargs):
        raise AssertionError("Enqueue dispatched research")

    monkeypatch.setattr("study_abroad.application.research_jobs.prepare_programme", forbidden)
    job = enqueue(jobs, str(uuid4()), FIXTURE_REQUEST)
    assert job["state"] == "queued" and jobs.applications.list() == []
    command = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "research-worker",
        "--workspace",
        str(tmp_path),
        "--once",
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=True)
    assert json.loads(result.stdout)["data"]["state"] == "completed", result.stdout
    fresh = ResearchJobs(tmp_path)
    shown = status(fresh, job)
    assert shown["preview"]["draft"]["target"]["programme"]
    assert fresh.applications.list() == []
    saved = fresh.save_preview(job["job_id"], action_id="explicit-save")
    assert saved["ok"], saved
    replay = fresh.save_preview(job["job_id"], action_id="explicit-save")
    assert replay["data"]["application_id"] == saved["data"]["application_id"]
    reopened = fresh.applications.get(UUID(saved["data"]["application_id"]))
    assert reopened.draft.model_dump(mode="json") == shown["preview"]["draft"]
    assert status(fresh, job)["preview"] == shown["preview"]
    assert (tmp_path / "applications.sqlite3").stat().st_mode & 0o777 == 0o600


def test_action_replay_conflict_and_simultaneous_enqueue(tmp_path):
    jobs = fixture_jobs(tmp_path)
    chat = str(uuid4())
    # Initialize once; race the action transactions, not first-install migrations.
    with jobs.repository.transaction():
        pass

    def deliver(_):
        return jobs.perform("enqueue", chat_id=chat, action_id="delivery", request=FIXTURE_REQUEST)

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(deliver, range(4)))
    assert all(r["ok"] for r in results), results
    assert len({r["data"]["job_id"] for r in results}) == 1
    conflict = jobs.perform(
        "enqueue", chat_id=chat, action_id="delivery", request={"source_url": "https://other.edu/"}
    )
    assert conflict["error"]["code"] == "action_conflict"
    jobs.run_once()
    assert deliver(1)["data"]["state"] == "completed"


def test_different_actions_same_workflow_deduplicate_and_block_sync_controls(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    with jobs.repository.transaction() as tx:
        workflow = PreparationWorkflow(
            workflow_id=uuid4(), chat_id=UUID(chat), request=FIXTURE_REQUEST, source_mode="fixture"
        )
        tx.put_workflow(workflow, expected_revision=None)
        tx.activate(UUID(chat), workflow.workflow_id, 0)

    def deliver(action):
        return jobs.perform(
            "enqueue",
            chat_id=chat,
            action_id=action,
            workflow_id=str(workflow.workflow_id),
            workflow_revision=1,
        )

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(deliver, ["a", "b", "c"]))
    assert all(r["ok"] for r in results), results
    assert len({r["data"]["job_id"] for r in results}) == 1
    denied = rt.preparation_control(
        chat, "retry", {"workflow_id": str(workflow.workflow_id), "workflow_revision": 1}
    )
    assert denied["error"]["code"] == "research_job_busy"
    rt.preparation_tasks.recover_interrupted(chat)
    assert status(jobs, results[0]["data"])["state"] == "queued"


def test_real_two_worker_exclusion_kill_restart_and_explicit_retry(tmp_path):
    jobs = staged_jobs(tmp_path)
    rt, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    first = process(tmp_path, "gather")
    try:
        boundary(tmp_path, first)
        assert status(jobs, job)["last_committed_stage"] == "gather_sources"
        second = finish(process(tmp_path))
        assert second["error"]["code"] == "worker_busy", second
        # Chat recovery cannot steal a live background workflow.
        rt.preparation_tasks.recover_interrupted(chat)
        assert status(jobs, job)["state"] == "running"
        first.kill()
        first.communicate(timeout=5)
    finally:
        if first.poll() is None:
            first.kill()
            first.communicate()
    recovered = finish(process(tmp_path))
    assert recovered["data"]["idle"]
    assert status(jobs, job)["state"] == "interrupted"
    assert counts(tmp_path) == (1, 0)
    retried = jobs.perform("retry", job_id=job["job_id"], action_id="retry-unknown")
    assert retried["ok"], retried
    assert retried["data"]["state"] == "queued"
    assert (
        jobs.perform("retry", job_id=job["job_id"], action_id="retry-unknown")["data"]["attempts"]
        == 2
    )
    completed = finish(process(tmp_path))
    assert completed["data"]["state"] == "completed", completed
    assert counts(tmp_path) == (1, 1)


def test_new_chat_and_switch_do_not_retarget_running_job(tmp_path):
    jobs = staged_jobs(tmp_path)
    rt, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "gather")
    try:
        boundary(tmp_path, proc)
        other_chat = rt.create(cloud_consent=True)["session_id"]
        assert rt.view(other_chat)["active_workflow_id"] is None
        b = rt.preparation_control(chat, "start", {"source_url": "https://example.edu/other"})
        assert b["kind"] == "clarification", b
        before_b = b["data"]["workflow"]
        (tmp_path / "release").write_text("go")
        completed = finish(proc)
        assert completed["data"]["state"] == "completed", completed
        assert completed["data"]["workflow_id"] == job["workflow_id"]
        after_b = rt.preparation_control(chat, "show")
        assert after_b["data"]["workflow"] == before_b
        assert rt.view(other_chat)["active_workflow_id"] is None
        assert counts(tmp_path) == (1, 1)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()


@pytest.mark.parametrize("mode,expected_counts", [("gather", (1, 0)), ("in-flight", (1, 1))])
def test_running_cancel_fences_following_dispatch_and_late_result(tmp_path, mode, expected_counts):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, mode)
    try:
        boundary(tmp_path, proc)
        cancelled = jobs.perform("cancel", job_id=job["job_id"], action_id="cancel")
        assert cancelled["data"]["state"] == "cancelled"
        assert cancelled["data"]["dispatched_work_may_finish"]
        (tmp_path / "release").write_text("go")
        late = finish(proc)
        assert late["data"]["state"] == "cancelled", late
        assert counts(tmp_path) == expected_counts
        assert jobs.applications.list() == []
        with jobs.repository.transaction(write=False) as tx:
            workflow = tx.load(UUID(chat), UUID(job["workflow_id"]))
            assert workflow.artifact_ref is None
            if mode == "in-flight":
                assert tx.stages(workflow)["extract_requirements"].status == "running"
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()


def test_queued_cancel_replay_and_stop_revocation_remain_cancelled_after_reset(tmp_path):
    jobs = staged_jobs(tmp_path)
    rt, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    cancelled = jobs.perform("cancel", job_id=job["job_id"], action_id="cancel")
    assert cancelled["data"]["state"] == "cancelled"
    assert not cancelled["data"]["dispatched_work_may_finish"]
    assert jobs.perform("cancel", job_id=job["job_id"], action_id="cancel")["ok"]
    assert jobs.run_once()["data"]["idle"]
    second = enqueue(jobs, chat, action="second")
    rt.consent(chat, granted=False)
    rt.consent(chat, granted=True)
    assert status(jobs, second)["state"] == "cancelled"
    third = enqueue(jobs, chat, action="third")
    rt.stop(chat)
    rt.store.update(chat, status="idle", stop_requested=False)
    assert status(jobs, third)["state"] == "cancelled"
    assert counts(tmp_path) == (0, 0)


def test_crash_after_durable_preview_reconciles_without_research(tmp_path):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "finish")
    try:
        boundary(tmp_path, proc)
        assert status(jobs, job)["state"] == "running"
        proc.kill()
        proc.communicate(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    assert finish(process(tmp_path))["data"]["idle"]
    recovered = status(jobs, job)
    assert recovered["state"] == "completed" and recovered["result_ref"]
    assert counts(tmp_path) == (1, 1)


def test_policy_change_blocks_dispatch_and_failure_text_is_safe(tmp_path):
    jobs = fixture_jobs(tmp_path)
    enqueue(jobs, str(uuid4()), FIXTURE_REQUEST)
    jobs.configuration.policy = "changed"
    # Job holds its original validated capture; factory drift is independently checked.
    original_factory = jobs.tasks_factory

    def changed(path, config):
        tasks = original_factory(path, config)
        tasks.source_mode = "live"
        return tasks

    jobs.tasks_factory = changed
    failed = jobs.run_once()
    assert failed["data"]["state"] == "failed"
    assert failed["data"]["error_code"] == "workflow_conflict"
    assert "credentials" not in json.dumps(failed)
    assert jobs.applications.list() == []


def test_clarification_is_preserved_after_answer_and_not_technical_retry(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    job = enqueue(jobs, chat, {"source_url": FIXTURE_REQUEST["source_url"]})
    waiting = jobs.run_once()
    assert waiting["data"]["state"] == "awaiting_clarification"
    assert "retry" not in waiting["data"]["allowed_actions"]
    original = waiting["data"]["clarification"]
    answered = jobs.answer(
        chat,
        job["job_id"],
        action_id="answer",
        expected_attempt=waiting["data"]["attempts"],
        workflow_revision=waiting["data"]["workflow_revision"],
        question_revision=original["question_revision"],
        answer=FIXTURE_REQUEST["intake"],
    )
    assert answered["data"]["state"] == "queued", answered
    assert answered["data"]["job_id"] != job["job_id"]
    assert jobs.run_once()["data"]["state"] == "completed"
    assert status(jobs, job)["clarification"] == original
    assert status(jobs, job)["allowed_actions"] == ["show"]


def test_cli_answer_queues_same_workflow_and_replays_without_dispatch(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    job = enqueue(jobs, chat, {"source_url": FIXTURE_REQUEST["source_url"]})
    waiting = jobs.run_once()["data"]
    argv = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "research-job",
        "answer",
        job["job_id"],
        "--workspace",
        str(tmp_path),
        "--chat-id",
        chat,
        "--action-id",
        "cli-answer",
        "--expected-attempt",
        str(waiting["attempts"]),
        "--workflow-revision",
        str(waiting["workflow_revision"]),
        "--question-revision",
        str(waiting["clarification"]["question_revision"]),
        "--answer",
        FIXTURE_REQUEST["intake"],
    ]
    first = subprocess.run(argv, capture_output=True, text=True, timeout=15)
    assert first.returncode == 0, first.stderr
    continuation = json.loads(first.stdout)["data"]
    assert continuation["state"] == "queued" and continuation["workflow_id"] == job["workflow_id"]
    second = subprocess.run(argv, capture_output=True, text=True, timeout=15)
    assert second.returncode == 0 and json.loads(second.stdout)["data"] == continuation
    assert not jobs.applications.list()
    assert status(jobs, job)["clarification"] == waiting["clarification"]
    assert jobs.run_once()["data"]["state"] == "completed"


def test_bounded_retry_reuses_sources_and_failed_refresh_preserves_saved_draft(tmp_path):
    jobs = staged_jobs(tmp_path)
    rt, chat = origin(tmp_path)

    def failing(path, config):
        tasks = jobs_base(path, config)
        tasks.inspection_service.backend.client.error = SubscriptionError(
            "subscription_timeout", "secret raw stderr"
        )
        return tasks

    jobs_base = jobs.tasks_factory
    jobs.tasks_factory = failing
    job = enqueue(jobs, chat)
    first = jobs.run_once()
    assert first["data"]["error_code"] == "subscription_timeout"
    assert "secret raw stderr" not in json.dumps(first)
    for n in range(2):
        queued = jobs.perform("retry", job_id=job["job_id"], action_id=f"retry-{n}")
        assert queued["ok"], queued
        assert jobs.run_once()["data"]["state"] == "failed"
    denied = jobs.perform("retry", job_id=job["job_id"], action_id="too-many")
    assert denied["error"]["code"] == "retry_limit"
    assert counts(tmp_path) == (1, 3)
    jobs.tasks_factory = jobs_base
    # Explicit new task has its own deliberate refresh scope, never overwrites saved truth.
    successful = enqueue(jobs, chat, action="new-target")
    assert jobs.run_once()["data"]["state"] == "completed"
    saved = jobs.save_preview(successful["job_id"], action_id="save")
    assert saved["ok"], saved
    app_id = UUID(saved["data"]["application_id"])
    previous = jobs.applications.get(app_id)
    jobs.tasks_factory = failing
    refresh = enqueue(
        jobs, chat, {"application_id": str(app_id), "refresh": True}, action="refresh"
    )
    assert jobs.run_once()["data"]["state"] == "failed"
    assert jobs.applications.get(app_id) == previous
    assert status(jobs, successful)["preview"]["draft"] == previous.draft.model_dump(mode="json")
    assert status(jobs, refresh)["request"]["refresh"]


def test_changed_application_or_paused_scope_blocks_before_dispatch(tmp_path):
    jobs = fixture_jobs(tmp_path)
    chat = str(uuid4())
    initial = enqueue(jobs, chat, FIXTURE_REQUEST)
    jobs.run_once()
    saved = jobs.save_preview(initial["job_id"], action_id="save")
    app_id = UUID(saved["data"]["application_id"])
    # Pause changes the workflow state/version through the existing domain service.
    job = enqueue(jobs, chat, {"application_id": str(app_id)}, action="recheck")
    tasks = jobs.tasks_factory(tmp_path, jobs.configuration)
    with jobs.repository.transaction() as tx:
        tasks.saves._editable(tx, app_id, None)
        state = tx.preparation(app_id)
        state.paused = True
        tx.save_preparation(state, tx.application(app_id).version)
    failed = jobs.run_once()
    assert failed["data"]["error_code"] == "application_conflict", failed
    assert status(jobs, job)["state"] == "failed"


def test_retries_cannot_steal_a_reenqueued_cancelled_workflow(tmp_path):
    jobs = fixture_jobs(tmp_path)
    chat = str(uuid4())
    old = enqueue(jobs, chat, FIXTURE_REQUEST)
    jobs.perform("cancel", job_id=old["job_id"], action_id="cancel-old")
    new = jobs.perform(
        "enqueue",
        chat_id=chat,
        action_id="new-owner",
        workflow_id=old["workflow_id"],
        workflow_revision=1,
    )
    assert new["ok"], new
    assert status(jobs, old)["allowed_actions"] == ["show"]
    denied = jobs.perform("retry", job_id=old["job_id"], action_id="stale-retry")
    assert denied["error"]["code"] == "research_job_busy"
    assert jobs.run_once()["data"]["job_id"] == new["data"]["job_id"]
    assert status(jobs, old)["state"] == "cancelled"


def test_shared_progress_exposes_queued_owner_without_sync_retry(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    job = enqueue(jobs, chat, FIXTURE_REQUEST)
    shown = rt.preparation_control(chat, "show")
    progress = shown["data"]["workflow"]["progress"]
    assert progress["execution_state"] == "queued"
    assert progress["research_job_id"] == job["job_id"]
    assert progress["allowed_actions"] == ["show"]


def test_completed_job_rejects_legacy_refresh_and_preserves_its_exact_preview(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    job = enqueue(jobs, chat, FIXTURE_REQUEST)
    original = jobs.run_once()["data"]["preview"]
    shown = rt.preparation_control(chat, "show")
    refreshed = rt.preparation_control(chat, "refresh", identity(shown))
    assert refreshed["error"]["code"] == "research_job_required", refreshed
    after = status(jobs, job)
    assert after["preview"] == original
    assert after["allowed_actions"] == ["show", "save"]


def test_policy_bounds_invalid_config_and_corrupt_queue_do_not_wedge_next_job(tmp_path):
    hosts = ["a" * 55 + str(i) + ".example.edu" for i in range(12)]
    with pytest.raises(ValueError, match="preserved-stage limit"):
        ResearchConfiguration.capture(tmp_path, provider="deepseek", source_hosts=hosts)
    jobs = fixture_jobs(tmp_path)
    invalid = jobs.configuration.model_copy(update={"policy": "x" * 1000})
    jobs.configuration = invalid
    rejected = jobs.perform(
        "enqueue", chat_id=str(uuid4()), action_id="invalid", request=FIXTURE_REQUEST
    )
    assert rejected["error"]["code"] == "invalid_arguments"
    assert jobs.perform("list")["data"]["jobs"] == []
    jobs = fixture_jobs(tmp_path)
    broken = enqueue(jobs, str(uuid4()), FIXTURE_REQUEST)
    valid = enqueue(jobs, str(uuid4()), FIXTURE_REQUEST, action="valid")
    with jobs.repository.transaction() as tx:
        row = tx.session.get(ResearchJobRow, UUID(broken["job_id"]))
        row.payload = {**row.payload, "configuration": {"bad": "private backend error"}}
    stopped = jobs.run_once()
    assert stopped["error"]["code"] == "job_corrupt"
    assert "private backend error" not in json.dumps(stopped)
    assert jobs.run_once()["data"]["job_id"] == valid["job_id"]


def test_unknown_inflight_crash_never_repeats_without_deliberate_retry(tmp_path):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "in-flight")
    try:
        boundary(tmp_path, proc)
        proc.kill()
        proc.communicate(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    assert finish(process(tmp_path))["data"]["idle"]
    assert status(jobs, job)["state"] == "interrupted"
    assert counts(tmp_path) == (1, 1)
    assert jobs.perform("retry", job_id=job["job_id"], action_id="accept-unknown-retry")["ok"]
    assert finish(process(tmp_path))["data"]["state"] == "completed"
    assert counts(tmp_path) == (1, 2)


def test_revocation_during_running_process_blocks_next_dispatch(tmp_path):
    jobs = staged_jobs(tmp_path)
    rt, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "gather")
    try:
        boundary(tmp_path, proc)
        rt.consent(chat, granted=False)
        rt.consent(chat, granted=True)
        (tmp_path / "release").write_text("go")
        assert finish(proc)["data"]["state"] == "cancelled"
        assert status(jobs, job)["error_code"] == "cloud_consent_revoked"
        assert counts(tmp_path) == (1, 0)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()


def test_stale_sources_and_provider_policy_block_retry_without_dispatch(tmp_path):
    from datetime import timedelta

    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "gather")
    try:
        boundary(tmp_path, proc)
        proc.kill()
        proc.communicate(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    jobs.run_once()
    base = jobs.tasks_factory

    def stale(path, config):
        tasks = base(path, config)
        actual_now = tasks.inspection_service.clock()
        tasks.inspection_service.clock = lambda: actual_now + timedelta(days=2)
        return tasks

    jobs.tasks_factory = stale
    denied = jobs.perform("retry", job_id=job["job_id"], action_id="stale")
    assert denied["error"]["code"] == "refresh_required"

    def changed(path, config):
        tasks = base(path, config)
        tasks.inspection_service.cache_namespace = "new-provider-policy"
        return tasks

    jobs.tasks_factory = changed
    denied = jobs.perform("retry", job_id=job["job_id"], action_id="changed")
    assert denied["error"]["code"] == "refresh_required"
    assert counts(tmp_path) == (1, 0)


def test_jobs_migration_preserves_existing_preview_and_refuses_destructive_downgrade(tmp_path):
    from alembic import command
    from alembic.config import Config

    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", FIXTURE_REQUEST)
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{tmp_path / 'applications.sqlite3'}")
    command.downgrade(config, "0010")
    jobs = fixture_jobs(tmp_path)
    enqueue(jobs, chat, FIXTURE_REQUEST, action="after-upgrade")
    original = rt.preparation_control(chat, "show", {"selector": identity(preview)["workflow_id"]})
    assert original["data"]["draft"] == preview["data"]["draft"]
    with pytest.raises(RuntimeError, match="Research jobs exist"):
        command.downgrade(config, "0010")


def test_cancelled_job_rejects_legacy_revision_and_preserves_retry_scope(tmp_path):
    jobs = fixture_jobs(tmp_path)
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    chat = rt.create()["session_id"]
    job = enqueue(jobs, chat, FIXTURE_REQUEST)
    jobs.perform("cancel", job_id=job["job_id"], action_id="cancel")
    target = json.loads((FIXTURES / "melbourne.json").read_text())["target"]
    revised = rt.preparation_control(
        chat,
        "revise",
        {
            "workflow_id": job["workflow_id"],
            "workflow_revision": 1,
            "request": {
                "source_url": target["candidate_url"],
                "intake": target["intake"] or "February 2027",
            },
        },
    )
    assert revised["error"]["code"] == "research_job_required", revised
    retained = status(jobs, job)
    assert retained["state"] == "cancelled"
    assert retained["request"] == job["request"]
    assert "retry" in retained["allowed_actions"]


def test_committed_preview_wins_over_cancel_before_job_finalization(tmp_path):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    job = enqueue(jobs, chat)
    proc = process(tmp_path, "finish")
    try:
        boundary(tmp_path, proc)
        cancelled = jobs.perform("cancel", job_id=job["job_id"], action_id="late-cancel")
        assert cancelled["data"]["state"] == "completed", cancelled
        assert cancelled["data"]["preview"]
        (tmp_path / "release").write_text("go")
        assert finish(proc)["data"]["state"] == "completed"
        assert counts(tmp_path) == (1, 1)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()


def test_continuous_cli_keeps_exclusive_lock_and_stops_cleanly(tmp_path):
    import select

    jobs = fixture_jobs(tmp_path)
    job = enqueue(jobs, str(uuid4()), FIXTURE_REQUEST)
    command = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "research-worker",
        "--workspace",
        str(tmp_path),
        "--poll-seconds",
        "0.1",
    ]
    proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        ready, _, _ = select.select([proc.stdout], [], [], 12)
        assert ready, "Continuous worker did not report progress"
        assert json.loads(proc.stdout.readline())["data"]["state"] == "completed"
        assert status(jobs, job)["state"] == "completed"
        other = subprocess.run(command + ["--once"], capture_output=True, text=True, timeout=12)
        assert other.returncode == 1
        assert json.loads(other.stdout)["error"]["code"] == "worker_busy"
        proc.terminate()
        _, err = proc.communicate(timeout=5)
        assert proc.returncode == 0, err
        assert jobs.run_once()["data"]["idle"]
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
