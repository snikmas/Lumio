"""Real HTTP/queue/checkpoint acceptance with public fixtures and controlled dispatch."""

import sqlite3
from uuid import UUID, uuid4

import pytest
from langgraph.checkpoint.sqlite import SqliteSaver
from test_browser_workspace import FIXTURES, TARGET, client, create, grant_consent, runtime

from study_abroad.api.browser import create_browser_app
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.preparation_tasks import PreparationTasks
from study_abroad.application.research_jobs import ResearchJobs

REQUEST = {"source_url": TARGET["candidate_url"], "intake": TARGET["intake"]}


def context(c, chat):
    return c.get(f"/api/chats/{chat}").json()["data"]["context_revision"]


def enqueue(c, chat, request=None, **fields):
    body = {
        "action_id": str(uuid4()),
        "expected_context": context(c, chat),
        "request": request or REQUEST,
        **fields,
    }
    response = c.post(f"/api/chats/{chat}/research-jobs", json=body)
    assert response.status_code == 200, response.text
    return body, response.json()["data"]


def control(c, chat, job, action, **fields):
    body = {"action_id": str(uuid4()), "expected_attempt": job["attempts"], **fields}
    if action != "cancel":
        body["expected_context"] = context(c, chat)
    response = c.post(f"/api/chats/{chat}/research-jobs/{job['job_id']}/{action}", json=body)
    return body, response


def shown(c, chat, job):
    response = c.get(f"/api/chats/{chat}/research-jobs/{job['job_id']}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def no_dispatch(*args, **kwargs):
    pytest.fail("An HTTP queue control dispatched research synchronously")


def test_stop_between_preview_check_and_save_keeps_application_unsaved(tmp_path, monkeypatch):
    from study_abroad.application.preparation_tasks import PreparationTasks

    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        ResearchJobs(tmp_path).run_once()
        detail = shown(c, chat, job)
        original = PreparationTasks.perform

        def stop_after_activate(self, identifier, operation, *args, **kwargs):
            result = original(self, identifier, operation, *args, **kwargs)
            if operation == "activate":
                rt.stop(chat)
            return result

        monkeypatch.setattr(PreparationTasks, "perform", stop_after_activate)
        _, saved = control(
            c,
            chat,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=detail["result_ref"],
        )
        assert saved.json()["error"]["code"] == "stopped"
        assert not rt.applications.list()
        retained = shown(c, chat, job)
        assert retained["state"] == "completed" and retained["preview"]
        assert retained["result_application_id"] is None


def test_job_clarification_cannot_dispatch_through_legacy_controls(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat, {"source_url": REQUEST["source_url"]})
        ResearchJobs(tmp_path).run_once()
        waiting = shown(c, chat, job)
        monkeypatch.setattr(
            "study_abroad.application.preparation_tasks.prepare_programme", no_dispatch
        )
        rejected = c.post(
            f"/api/chats/{chat}/actions",
            json={
                "action_id": str(uuid4()),
                "expected_context": context(c, chat),
                "operation": "preparation",
                "preparation_operation": "answer",
                "arguments": {
                    "workflow_id": waiting["workflow_id"],
                    "workflow_revision": waiting["workflow_revision"],
                    "question_revision": waiting["clarification"]["question_revision"],
                    "answer": REQUEST["intake"],
                },
            },
        ).json()
        assert rejected["data"]["result"]["error"]["code"] == "research_job_required"
        assert shown(c, chat, job)["state"] == "awaiting_clarification"
        assert not rt.applications.list()


def test_completed_job_cannot_bypass_scoped_save_through_legacy_controls(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        ResearchJobs(tmp_path).run_once()
        detail = shown(c, chat, job)
        rejected = rt.preparation_control(
            chat,
            "save",
            {
                "workflow_id": detail["workflow_id"],
                "workflow_revision": detail["workflow_revision"],
            },
        )
        assert rejected["error"]["code"] == "research_job_required"
        assert not rt.applications.list()
        _, saved = control(
            c,
            chat,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=detail["result_ref"],
        )
        assert saved.status_code == 200 and saved.json()["data"]["application_id"]


def test_enqueue_no_dispatch_preview_explicit_scoped_save_replay_and_restart(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        with monkeypatch.context() as guard:
            guard.setattr("study_abroad.application.research_jobs.prepare_programme", no_dispatch)
            body, job = enqueue(c, chat)
            assert job["state"] == "queued"
            assert "configuration" not in job and "owner_token" not in job
            assert str(FIXTURES) not in str(job)
            assert c.post(f"/api/chats/{chat}/research-jobs", json=body).json()["data"] == job
        assert not rt.applications.list()
        completed = ResearchJobs(tmp_path).run_once()
        assert completed["data"]["state"] == "completed", completed
        detail = shown(c, chat, job)
        assert detail["preview"]["draft"]["target"]["programme"] == TARGET["programme"]
        assert not rt.applications.list()
        wrongchat = create(c)
        denied = c.get(f"/api/chats/{wrongchat}/research-jobs/{job['job_id']}")
        assert denied.status_code == 404 and denied.json()["error"]["code"] == "job_not_found"
        _, stale = control(
            c,
            chat,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=str(uuid4()),
        )
        assert stale.json()["error"]["code"] == "artifact_unavailable"
        for fields, error in [
            ({"expected_attempt": 2}, "job_attempt_conflict"),
            ({"workflow_revision": detail["workflow_revision"] + 1}, "workflow_conflict"),
        ]:
            options = {
                "workflow_revision": detail["workflow_revision"],
                "result_ref": detail["result_ref"],
                **fields,
            }
            _, rejected = control(c, chat, detail, "save", **options)
            assert rejected.json()["error"]["code"] == error
        body, saved = control(
            c,
            chat,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=detail["result_ref"],
        )
        assert saved.status_code == 200, saved.text
        data = saved.json()["data"]
        assert data["job_id"] == job["job_id"] and data["application_id"]
        assert data["state"] == "completed" and data["preview"] == detail["preview"]
        assert "job_details_refresh_required" not in data
        assert (
            c.post(f"/api/chats/{chat}/research-jobs/{job['job_id']}/save", json=body).json()
            == saved.json()
        )
        assert len(rt.applications.list()) == 1
        assert (
            c.get(f"/api/chats/{chat}").json()["data"]["selected_application_id"]
            == data["application_id"]
        )
    with client(runtime(tmp_path)) as c:
        retained = shown(c, chat, job)
        assert retained["preview"] == detail["preview"]
        assert retained["result_application_id"] == data["application_id"]
        assert "preview" not in c.get(f"/api/chats/{chat}/research-jobs").json()["data"]["jobs"][0]


def test_committed_save_receipt_survives_failed_job_read_and_http_replay(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        detail = shown(c, chat, job)
        fields = {
            "workflow_revision": detail["workflow_revision"],
            "result_ref": detail["result_ref"],
        }
        bad_body, rejected = control(
            c, chat, detail, "save", **{**fields, "result_ref": str(uuid4())}
        )
        assert rejected.json()["error"]["code"] == "artifact_unavailable"
        save_path = f"/api/chats/{chat}/research-jobs/{job['job_id']}/save"
        assert c.post(save_path, json=bad_body).json() == rejected.json()
        stale_context = c.post(
            save_path,
            json={
                "action_id": str(uuid4()),
                "expected_context": "0" * 64,
                "expected_attempt": detail["attempts"],
                **fields,
            },
        )
        assert stale_context.status_code == 409, stale_context.text
        assert not rt.applications.list()

        # Installed after the worker completes and the preview is read. Save uses
        # the durable preview directly; only its job readback uses this projection.
        calls = []

        def unavailable(self, tx, record):
            calls.append(record.job_id)
            raise ApplicationStorageError("synthetic post-commit read failure")

        with monkeypatch.context() as failed_read:
            failed_read.setattr(ResearchJobs, "_status", unavailable)
            body, response = control(c, chat, detail, "save", **fields)
            assert response.status_code == 200, response.text
            receipt = response.json()["data"]
            assert receipt["job_id"] == job["job_id"]
            assert receipt["job_details_refresh_required"] is True
            assert receipt["preparation"]["application_id"] == receipt["application_id"]
            assert calls == [UUID(job["job_id"])]
            assert c.post(save_path, json=body).json() == response.json()
            changed = c.post(save_path, json={**body, "result_ref": str(uuid4())})
            assert changed.json()["error"]["code"] == "action_conflict"
            assert calls == [UUID(job["job_id"])], "HTTP replay must reuse the saved receipt"

        assert [str(app.application_id) for app in rt.applications.list()] == [
            receipt["application_id"]
        ]
        restored = shown(c, chat, job)
        assert restored["result_application_id"] == receipt["application_id"]
        assert "save" not in restored["allowed_actions"]

    with client(runtime(tmp_path)) as c:
        assert c.post(save_path, json=body).json() == response.json()


@pytest.mark.parametrize("failed_projection", ["context", "checkpoint"])
def test_committed_save_receipt_survives_failed_chat_projection(
    tmp_path, monkeypatch, failed_projection
):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        detail = shown(c, chat, job)
        faults = []
        original_context = PreparationTasks.context
        original_put = SqliteSaver.put

        def read_context(self, *args, **kwargs):
            apps = rt.applications.list()
            if apps:
                faults.append(str(apps[0].application_id))
                raise ApplicationStorageError("synthetic post-commit context failure")
            return original_context(self, *args, **kwargs)

        def write_checkpoint(self, *args, **kwargs):
            apps = rt.applications.list()
            if apps:
                faults.append(str(apps[0].application_id))
                raise sqlite3.OperationalError("synthetic post-commit checkpoint failure")
            return original_put(self, *args, **kwargs)

        with monkeypatch.context() as fault:
            if failed_projection == "context":
                fault.setattr(PreparationTasks, "context", read_context)
            else:
                fault.setattr(SqliteSaver, "put", write_checkpoint)
            assert not rt.applications.list()
            body, response = control(
                c,
                chat,
                detail,
                "save",
                workflow_revision=detail["workflow_revision"],
                result_ref=detail["result_ref"],
            )
            assert response.status_code == 200, response.text
            receipt = response.json()["data"]
            assert receipt["job_id"] == job["job_id"]
            assert receipt["job_details_refresh_required"] is True
            application_id = receipt["application_id"]
            assert receipt["preparation"]["application_id"] == application_id
            assert faults == [application_id]
            path = f"/api/chats/{chat}/research-jobs/{job['job_id']}/save"
            assert c.post(path, json=body).json() == response.json()
            assert faults == [application_id]

        assert [str(app.application_id) for app in rt.applications.list()] == [application_id]
        assert shown(c, chat, job)["result_application_id"] == application_id

    with client(runtime(tmp_path)) as c:
        assert c.post(path, json=body).json() == response.json()


def test_clarification_answer_enqueues_same_workflow_without_dispatch(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat, {"source_url": REQUEST["source_url"]})
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "awaiting_clarification"
        waiting = shown(c, chat, job)
        assert "answer" in waiting["allowed_actions"]
        original = waiting["clarification"]
        with monkeypatch.context() as guard:
            guard.setattr("study_abroad.application.research_jobs.prepare_programme", no_dispatch)
            _, bad = control(
                c,
                chat,
                waiting,
                "answer",
                workflow_revision=waiting["workflow_revision"],
                question_revision=original["question_revision"] + 1,
                answer=REQUEST["intake"],
            )
            assert bad.json()["error"]["code"] == "question_conflict"
            body, answered = control(
                c,
                chat,
                waiting,
                "answer",
                workflow_revision=waiting["workflow_revision"],
                question_revision=original["question_revision"],
                answer=REQUEST["intake"],
            )
            assert answered.status_code == 200, answered.text
            nextjob = answered.json()["data"]
            assert nextjob["state"] == "queued" and nextjob["job_id"] != job["job_id"]
            assert (
                nextjob["workflow_id"] == job["workflow_id"]
                and nextjob["request_revision"] > waiting["request_revision"]
            )
            assert (
                c.post(f"/api/chats/{chat}/research-jobs/{job['job_id']}/answer", json=body).json()
                == answered.json()
            )
        assert not rt.applications.list()
        assert shown(c, chat, job)["clarification"] == original
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        complete = shown(c, chat, nextjob)
        assert complete["preview"]["draft"]["target"]["intake"] == REQUEST["intake"]
        assert "save" in complete["allowed_actions"]


def test_attempt_fence_and_cancel_does_not_wait_for_foreground_chat_lock(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        with rt.store.claim(chat):
            _, cancelled = control(c, chat, job, "cancel")
            assert cancelled.status_code == 200, cancelled.text
            assert cancelled.json()["data"]["state"] == "cancelled"
        _, retried = control(c, chat, job, "retry")
        assert retried.status_code == 200, retried.text
        second = retried.json()["data"]
        assert second["attempts"] == 2
        _, stale = control(c, chat, job, "cancel")
        assert stale.json()["error"]["code"] == "job_attempt_conflict"
        assert shown(c, chat, job)["state"] == "queued"
        _, done = control(c, chat, second, "cancel")
        assert done.json()["data"]["state"] == "cancelled"


def test_saved_application_version_and_foreign_save_are_fenced(tmp_path):
    rt = runtime(tmp_path)
    from study_abroad.domain.models import ApplicationDraft

    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    application = rt.applications.save(draft)
    version = rt.applications.get(application).version
    with client(rt) as c:
        chat = create(c)
        failed = c.post(
            f"/api/chats/{chat}/research-jobs",
            json={
                "action_id": str(uuid4()),
                "expected_context": context(c, chat),
                "request": {"application_id": str(application), "refresh": True},
                "expected_application_version": version + 1,
            },
        )
        assert failed.json()["error"]["code"] == "application_conflict"
        assert not c.get(f"/api/chats/{chat}/research-jobs").json()["data"]["jobs"]
        _, job = enqueue(c, chat)
        ResearchJobs(tmp_path).run_once()
        job = shown(c, chat, job)
        other = create(c)
        _, denied = control(
            c,
            other,
            job,
            "save",
            workflow_revision=job["workflow_revision"],
            result_ref=job["result_ref"],
        )
        assert denied.status_code == 404 and denied.json()["error"]["code"] == "job_not_found"
        assert len(rt.applications.list()) == 1


def test_settings_default_never_changes_origin_job_route_or_policy(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setattr(
        "study_abroad.application.ai_settings.shutil.which", lambda _: "/fake/codex"
    )
    rt = create_chat_runtime(
        workspace=tmp_path, provider="codex-subscription-sol", source_hosts=["example.edu"]
    )
    app = create_browser_app(rt, origins={"http://127.0.0.1:3000"})
    with TestClient(app, base_url="http://127.0.0.1:8769") as c:
        c.headers.update(
            {
                "Origin": "http://127.0.0.1:3000",
                "X-CSRF-Token": c.get("/api/bootstrap").json()["data"]["csrf"],
            }
        )
        first = create(c)
        grant_consent(c, first)
        _, a = enqueue(c, first, {"source_url": "https://example.edu/first", "intake": "Fall 2027"})
        c.put(
            "/api/settings/ai",
            json={
                "action_id": str(uuid4()),
                "expected_version": 0,
                "route": "codex-subscription:gpt-6-luna:high",
            },
        )
        second = create(c)
        grant_consent(c, second)
        _, b = enqueue(
            c, second, {"source_url": "https://example.edu/second", "intake": "Fall 2027"}
        )
        assert a["session_route"] == "codex-subscription:gpt-6.1-sol:high"
        assert b["session_route"] == "codex-subscription:gpt-6-luna:high"
        with ResearchJobs(tmp_path).repository.transaction(write=False) as tx:
            saved_a = ResearchJobs(tmp_path)._load(tx, a["job_id"], UUID(first))
            saved_b = ResearchJobs(tmp_path)._load(tx, b["job_id"], UUID(second))
            assert saved_a.configuration.provider == "codex-subscription-sol"
            assert saved_b.configuration.provider == "codex-subscription"
            assert saved_a.session_policy == saved_b.session_policy == rt.policy
        assert shown(c, first, a)["session_route"] == a["session_route"]
        c.put(f"/api/chats/{first}/consent", json={"granted": False})
        assert shown(c, first, a)["state"] == "cancelled"
        assert shown(c, second, b)["state"] == "queued"


def test_prepared_continuation_crash_stays_interrupted_until_explicit_retry(tmp_path):
    rt = runtime(tmp_path)
    jobs = ResearchJobs(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat, {"source_url": REQUEST["source_url"]})
        jobs.run_once()
        waiting = shown(c, chat, job)
        _, answer = control(
            c,
            chat,
            waiting,
            "answer",
            workflow_revision=waiting["workflow_revision"],
            question_revision=waiting["clarification"]["question_revision"],
            answer=REQUEST["intake"],
        )
        continuation = answer.json()["data"]
        with jobs.repository.transaction() as tx:
            stored = jobs._load(tx, continuation["job_id"])
            assert stored.dispatch_prepared
            stored.state, stored.owner_token = "running", uuid4()
            jobs._put(tx, stored)
        assert jobs.run_once()["data"]["idle"]
        interrupted = shown(c, chat, continuation)
        assert interrupted["state"] == "interrupted"
        assert not rt.applications.list()
        _, retried = control(c, chat, interrupted, "retry")
        assert retried.status_code == 200, retried.text
        assert jobs.run_once()["data"]["state"] == "completed"
        assert (
            shown(c, chat, continuation)["preview"]["draft"]["target"]["intake"]
            == REQUEST["intake"]
        )


def test_stale_answer_after_task_switch_and_malformed_controls_do_not_enqueue(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat, {"source_url": REQUEST["source_url"]})
        ResearchJobs(tmp_path).run_once()
        waiting = shown(c, chat, job)
        _, other = enqueue(c, chat)
        _, rejected = control(
            c,
            chat,
            waiting,
            "answer",
            workflow_revision=waiting["workflow_revision"],
            question_revision=waiting["clarification"]["question_revision"],
            answer=REQUEST["intake"],
        )
        assert rejected.json()["error"]["code"] == "active_workflow_conflict"
        bad = c.post(
            f"/api/chats/{chat}/research-jobs/{other['job_id']}/cancel",
            json={
                "action_id": str(uuid4()),
                "expected_attempt": True,
            },
        )
        assert bad.status_code == 422
        jobs = c.get(f"/api/chats/{chat}/research-jobs").json()["data"]["jobs"]
        assert len(jobs) == 2 and sum(item["state"] == "queued" for item in jobs) == 1


def test_agent_enqueue_checkpoint_replay_uses_one_job_without_source_dispatch(
    tmp_path, monkeypatch
):
    from test_catalogue_memory_tools import Decisions

    from study_abroad.agent.chat import ChatError
    from study_abroad.application.browser_research_jobs import BrowserResearchJobs
    from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

    rt = runtime(tmp_path)
    rt.model = Decisions(
        decision=lambda _: ("research_job", {"action": "enqueue", "request": REQUEST})
    )
    chat = rt.create()["session_id"]
    original = BrowserResearchJobs.perform
    crashed = False

    def after_commit(self, chat_id, arguments, **kwargs):
        nonlocal crashed
        result = original(self, chat_id, arguments, **kwargs)
        if arguments["action"] == "enqueue" and not crashed:
            crashed = True
            raise RuntimeError("Synthetic crash after enqueue commit before graph checkpoint")
        return result

    monkeypatch.setattr(FixtureProgrammeSource, "read", no_dispatch)
    monkeypatch.setattr(BrowserResearchJobs, "perform", after_commit)
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Please research this programme")
    assert error.value.code == "turn_failed"
    queued = ResearchJobs(tmp_path).perform("list", chat_id=chat)["data"]["jobs"]
    assert len(queued) == 1 and queued[0]["state"] == "queued"
    restarted = runtime(tmp_path)
    restarted.model = rt.model
    resumed = restarted.continue_pending(chat)
    assert not resumed["pending"]
    assert "queued" in resumed["messages"][-1]["data"]["content"]
    assert len(ResearchJobs(tmp_path).perform("list", chat_id=chat)["data"]["jobs"]) == 1
    assert not rt.applications.list()


def test_distinct_browser_clicks_share_only_identical_active_research(tmp_path):
    with client(runtime(tmp_path)) as c:
        chat = create(c)
        _, first = enqueue(c, chat)
        _, repeat = enqueue(c, chat)
        assert first["state"] == "queued"
        assert first["job_id"] == repeat["job_id"]
        _, other = enqueue(c, chat, {**REQUEST, "intake": "September 2031"})
        assert other["job_id"] != first["job_id"]
        listing = c.get(f"/api/chats/{chat}/research-jobs").json()["data"]
        assert len(listing["jobs"]) == 2


def test_recent_job_listing_retains_newest_beyond_fifty_records(tmp_path, monkeypatch):
    from datetime import UTC, datetime

    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, seed = enqueue(c, chat)
        jobs = ResearchJobs(tmp_path)
        with jobs.repository.transaction() as tx:
            original = jobs._load(tx, seed["job_id"])
            original.state = "cancelled"
            original.created_at = datetime(2020, 1, 1, tzinfo=UTC)
            jobs._put(tx, original)
            for index in range(1, 50):
                older = original.model_copy(update={"job_id": UUID(int=index)})
                jobs._put(tx, older)
        newest_id = UUID("ffffffff-ffff-4fff-bfff-ffffffffffff")
        monkeypatch.setattr("study_abroad.application.research_jobs.uuid4", lambda: newest_id)
        _, newest = enqueue(c, chat)
        assert newest["job_id"] == str(newest_id)
        listing = c.get(f"/api/chats/{chat}/research-jobs").json()["data"]
        assert listing["has_more"] and listing["limit"] == 50
        listed_ids = [item["job_id"] for item in listing["jobs"]]
        assert len(listed_ids) == 50 and listed_ids[0] == str(newest_id)
        assert listed_ids[1:] == sorted(listed_ids[1:], reverse=True)
        assert all("preview" not in item for item in listing["jobs"])
        assert c.get(f"/api/chats/{chat}/research-jobs").json()["data"] == listing
        assert shown(c, chat, newest)["state"] == "queued"
