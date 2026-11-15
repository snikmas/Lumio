"""Durable task journeys and crash boundaries, using synthetic offline sources."""

import json
import stat
import subprocess
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from study_abroad.agent.chat import ChatError
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_workflows import PreparationWorkflow, transition
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.infrastructure.persistence.models import PreparationArtifactRow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
A = json.loads((FIXTURES / "manchester.json").read_text())["target"]
B = json.loads((FIXTURES / "melbourne.json").read_text())["target"]
B_INTAKE = "February 2027"


def runtime(path):
    return create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)


def request(target=A):
    return {"source_url": target["candidate_url"], "intake": target["intake"] or B_INTAKE}


def identity(result):
    workflow = result["data"]["workflow"]
    return {key: workflow[key] for key in ("workflow_id", "workflow_revision")}


def answer_args(result, answer):
    return {
        **identity(result),
        "answer": answer,
        "question_revision": result["data"]["workflow"]["pending_clarification"][
            "question_revision"
        ],
    }


def outcome(view):
    return json.loads(
        next(m["data"]["content"] for m in reversed(view["messages"]) if m["type"] == "tool")
    )


def control(rt, chat, action, args=None, **kwargs):
    return rt.preparation_control(chat, action, args, **kwargs)


def forbid_source(rt):
    class Never:
        def fetch_programme(self, *args, **kwargs):
            pytest.fail("A read, switch, save or replay attempted research")

    # FixtureProgrammeSource protocol method is inspect; a broad callable object
    # catches accidental use regardless of protocol spelling.
    class Forbidden:
        def __getattr__(self, name):
            pytest.fail("A read, switch, save or replay attempted source access")

    rt.preparation_tasks.source_adapter = Forbidden()


def test_switch_restart_save_and_unanswered_question_are_exact(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    original = first["data"]["draft"]
    question = control(rt, chat, "start", {"source_url": B["candidate_url"]})
    assert question["kind"] == "clarification"
    assert question["data"]["workflow"]["request"]["intake"] is None
    assert rt.applications.list() == []
    rt = runtime(tmp_path)
    forbid_source(rt)
    listed = control(rt, chat, "list")["data"]["workflows"]
    assert len(listed) == 2
    assert sum(w["active"] for w in listed) == 1
    restored = control(rt, chat, "activate", {"selector": identity(first)["workflow_id"]})
    assert restored["data"]["draft"] == original
    assert restored["data"]["provenance"] == first["data"]["provenance"]
    assert rt.view(chat)["selected_application_id"] is None
    saved = control(rt, chat, "save", identity(restored), action_id="save-original")
    replay = control(rt, chat, "save", identity(restored), action_id="save-original")
    assert saved == replay
    assert len(rt.applications.list()) == 1
    assert saved["data"]["application"]["draft"] == original
    back = control(rt, chat, "activate", {"selector": identity(question)["workflow_id"]})
    assert (
        back["data"]["workflow"]["pending_clarification"]
        == question["data"]["workflow"]["pending_clarification"]
    )
    assert back["data"]["workflow"]["request"]["application_id"] is None
    assert rt.view(chat)["selected_application_id"] == saved["data"]["application_id"]


def test_scripted_conversation_switches_and_continues_without_history_draft(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = outcome(rt.send(chat, f"inspect {A['candidate_url']} --intake '{A['intake']}'"))
    second = outcome(rt.send(chat, f"look at another Melbourne programme {B['candidate_url']}"))
    rt = runtime(tmp_path)
    restored = outcome(rt.send(chat, "return to Manchester"))
    assert restored["data"]["draft"] == first["data"]["draft"]
    saved = outcome(rt.send(chat, "save"))
    assert saved["data"]["saved"] is True
    back = outcome(rt.send(chat, "continue Melbourne"))
    assert identity(back) == identity(second)
    assert back["kind"] == "clarification"
    preview = outcome(rt.send(chat, B_INTAKE))
    assert preview["kind"] == "preview"
    assert preview["data"]["context"]["requested_intake"] == B_INTAKE


def test_late_answer_wrong_task_or_question_cannot_change_either_task(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", {"source_url": A["candidate_url"]})
    second = control(rt, chat, "start", {"source_url": B["candidate_url"]})
    late = control(rt, chat, "answer", answer_args(first, A["intake"]))
    assert late["error"]["code"] == "workflow_conflict"
    stale = answer_args(second, B_INTAKE)
    stale["question_revision"] += 1
    assert control(rt, chat, "answer", stale)["error"]["code"] == "question_conflict"
    assert control(rt, chat, "show")["data"]["workflow"] == second["data"]["workflow"]


def test_ambiguous_labels_and_cross_chat_lookup_never_select_first_match(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    second = control(
        rt, chat, "start", {"source_url": A["candidate_url"], "allow_provisional": True}
    )
    ambiguous = control(rt, chat, "activate", {"selector": "Manchester"})
    assert ambiguous["error"]["code"] == "ambiguous_workflow"
    assert rt.view(chat)["active_workflow_id"] == identity(second)["workflow_id"]
    other = rt.create()["session_id"]
    assert rt.view(other)["active_workflow_id"] is None
    assert (
        control(rt, other, "show", {"selector": identity(first)["workflow_id"]})["error"]["code"]
        == "workflow_not_found"
    )
    assert (
        control(rt, other, "activate", {"selector": identity(first)["workflow_id"]})["error"][
            "code"
        ]
        == "workflow_not_found"
    )
    assert not rt.store.get(other)["cloud_consent"]


def test_pending_turn_and_session_lock_protect_switching(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    rt.interrupt_after = ["model"]
    rt.send(chat, "save")
    with pytest.raises(ChatError, match="Continue or stop"):
        control(rt, chat, "start", request(B))
    with rt.store.claim(chat), pytest.raises(ChatError) as error:
        control(rt, chat, "activate", {"selector": identity(first)["workflow_id"]})
    assert error.value.code == "session_busy"
    # Reads remain possible without executing a checkpointed save.
    assert control(rt, chat, "show")["data"]["saved"] is False
    assert rt.applications.list() == []
    rt.stop(chat)
    assert control(rt, chat, "start", request(B))["ok"]


def test_failed_changed_request_retains_historical_artifact_and_cannot_save(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    revised = control(
        rt,
        chat,
        "revise",
        {
            **identity(preview),
            "request": {
                "source_url": "https://example.edu/unknown",
                "intake": "September 2028",
            },
        },
    )
    assert revised["kind"] == "failure"
    assert revised["data"]["historical_preview"]["draft"] == preview["data"]["draft"]
    assert "draft" not in revised["data"]
    assert revised["data"]["workflow"]["artifact_is_historical"]
    saved = control(rt, chat, "save", identity(revised))
    assert saved["error"]["code"] == "preview_required"
    assert rt.applications.list() == []
    assert control(rt, chat, "retry", identity(revised))["error"]["code"] == "retry_not_allowed"


def test_retries_survive_restart_replay_and_refresh_flag_cannot_reset_budget(tmp_path):
    calls = []

    class Fail:
        def inspect(self, *args, **kwargs):
            calls.append(1)
            raise ResearchFailure("provider_timeout", "Synthetic provider timeout.")

    rt = runtime(tmp_path)
    rt.preparation_tasks.inspection_service = Fail()
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    assert failed["data"]["workflow"]["retry_count"] == 0
    for count in (1, 2):
        rt = runtime(tmp_path)
        rt.preparation_tasks.inspection_service = Fail()
        same = {**request(), "refresh": True}
        bypass = control(rt, chat, "revise", {**identity(failed), "request": same})
        assert bypass["error"]["code"] == "request_unchanged"
        args = identity(failed)
        failed = control(rt, chat, "retry", args, action_id=f"retry-{count}")
        assert failed["data"]["workflow"]["retry_count"] == count
        replay = control(rt, chat, "retry", args, action_id=f"retry-{count}")
        assert replay == failed
        control(rt, chat, "activate", {"selector": identity(failed)["workflow_id"]})
    assert control(rt, chat, "retry", identity(failed))["error"]["code"] == "retry_limit"
    for changes in ({"refresh": True}, {"allow_provisional": True}):
        bypass = control(
            rt,
            chat,
            "revise",
            {
                **identity(failed),
                "request": {**request(), **changes},
            },
        )
        assert bypass["error"]["code"] == "request_unchanged"
    assert len(calls) == 3
    assert rt.applications.list() == []


def test_existing_application_version_conflict_and_atomic_save(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    saved = control(rt, chat, "save", identity(first))
    app_id = saved["data"]["application_id"]
    recheck = control(rt, chat, "start", {"application_id": app_id})
    assert recheck["data"]["workflow"]["expected_application_version"] == 1
    with rt.preparation_tasks.repository.transaction() as tx:
        application = tx.application(UUID(app_id))
        state = tx.preparation(application.application_id)
        state.paused = True
        tx.save_preparation(state, application.version)
    before = rt.applications.get(UUID(app_id))
    conflict = control(rt, chat, "save", identity(recheck))
    assert conflict["error"]["code"] == "application_conflict"
    assert rt.applications.get(UUID(app_id)) == before
    assert control(rt, chat, "show")["data"]["workflow"]["phase"] == "preview_ready"
    with rt.preparation_tasks.repository.transaction() as tx:
        state = tx.preparation(UUID(app_id))
        state.paused = False
        tx.save_preparation(state, before.version)
    new = control(rt, chat, "start", {"application_id": app_id})
    updated = control(rt, chat, "save", identity(new))
    assert updated["ok"]
    assert updated["data"]["application"]["version"] == 4
    assert len(rt.applications.list()) == 1
    # Completed tasks report current authoritative application, not their old preview.
    completed = control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})
    assert completed["data"]["application"]["version"] == 4


def test_missing_corrupt_and_foreign_artifact_references_are_errors(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    second = control(rt, chat, "start", request(B))
    with rt.preparation_tasks.repository.transaction() as tx:
        workflow = tx.load(UUID(chat), UUID(identity(second)["workflow_id"]))
        row = tx.session.get(PreparationArtifactRow, workflow.artifact_ref)
        payload = dict(row.payload)
        payload["chat_id"] = str(uuid4())
        row.payload = payload
    assert control(rt, chat, "show")["error"]["code"] == "artifact_unavailable"
    with rt.preparation_tasks.repository.transaction() as tx:
        workflow = tx.load(UUID(chat), UUID(identity(first)["workflow_id"]))
        row = tx.session.get(PreparationArtifactRow, workflow.artifact_ref)
        payload = dict(row.payload)
        payload["preview"] = {"draft": {"bad": "data"}}
        row.payload = payload
    assert (
        control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})["error"]["code"]
        == "artifact_unavailable"
    )
    assert rt.applications.list() == []


def test_replayed_start_and_activation_do_not_override_newer_binding(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request(), action_id="original-start")
    second = control(rt, chat, "start", request(B))
    forbid_source(rt)
    replay = control(rt, chat, "start", request(), action_id="original-start")
    assert identity(replay) == identity(first)
    assert not replay["data"]["workflow"]["active"]
    selector = {"selector": identity(first)["workflow_id"]}
    control(rt, chat, "activate", selector, action_id="original-switch")
    control(rt, chat, "activate", {"selector": identity(second)["workflow_id"]})
    control(rt, chat, "activate", selector, action_id="original-switch")
    assert rt.view(chat)["active_workflow_id"] == identity(second)["workflow_id"]
    assert (
        control(rt, chat, "start", request(B), action_id="original-start")["error"]["code"]
        == "action_conflict"
    )
    assert len(control(rt, chat, "list")["data"]["workflows"]) == 2


@pytest.mark.parametrize("operation", ["start", "activate", "save"])
def test_process_death_after_domain_commit_before_checkpoint_replays_once(tmp_path, operation):
    script = r"""
import json, os, sys
from pathlib import Path
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_tasks import PreparationTasks
rt=create_chat_runtime(workspace=Path(sys.argv[1]),provider='fixture',fixtures=Path(sys.argv[2]))
chat=rt.create()['session_id']
target=json.loads((Path(sys.argv[2])/'manchester.json').read_text())['target']
message=f"inspect {target['candidate_url']} --intake '{target['intake']}'"
operation=sys.argv[3]
if operation != 'start':
    rt.send(chat,message)
    if operation == 'activate':
        other=json.loads((Path(sys.argv[2])/'melbourne.json').read_text())['target']
        rt.send(chat,f"inspect {other['candidate_url']}")
    message='return to Manchester' if operation == 'activate' else 'save'
print(chat,flush=True)
original=PreparationTasks.perform
def after_commit(self, chat_id, action, *args, **kwargs):
    result=original(self,chat_id,action,*args,**kwargs)
    if action == operation:
        os._exit(23)
    return result
PreparationTasks.perform=after_commit
rt.send(chat,message)
"""
    child = subprocess.run(
        [sys.executable, "-c", script, str(tmp_path), str(FIXTURES), operation],
        text=True,
        capture_output=True,
        timeout=40,
    )
    assert child.returncode == 23, child.stderr
    rt = runtime(tmp_path)
    chat = child.stdout.strip()
    committed = control(rt, chat, "show")
    assert rt.view(chat)["pending"] == ["tools"]
    forbid_source(rt)
    done = rt.continue_pending(chat)
    assert done["pending"] == []
    replay = outcome(done)
    assert "activated" not in committed
    replay_state = replay.copy()
    if operation in {"start", "activate"}:
        assert replay_state.pop("activated") is True
    else:
        assert "activated" not in replay_state
    assert replay_state == committed
    workflows = control(rt, chat, "list")["data"]["workflows"]
    assert len(workflows) == (2 if operation == "activate" else 1)
    assert len(rt.applications.list()) == (1 if operation == "save" else 0)


def test_death_during_research_reports_interruption_and_requires_deliberate_retry(tmp_path):
    script = r"""
import os, sys
from pathlib import Path
from study_abroad.application.chat_runtime import create_chat_runtime
rt=create_chat_runtime(workspace=Path(sys.argv[1]),provider='fixture',fixtures=Path(sys.argv[2]))
chat=rt.create()['session_id']
print(chat,flush=True)
class Die:
    def inspect(self,*args,**kwargs): os._exit(29)
rt.preparation_tasks.inspection_service=Die()
rt.send(chat,'inspect https://example.edu/programme --intake "September 2027"')
"""
    child = subprocess.run(
        [sys.executable, "-c", script, str(tmp_path), str(FIXTURES)],
        text=True,
        capture_output=True,
        timeout=40,
    )
    assert child.returncode == 29, child.stderr
    rt = runtime(tmp_path)
    chat = child.stdout.strip()
    forbid_source(rt)
    resumed = rt.continue_pending(chat)
    failed = outcome(resumed)
    assert failed["error"]["code"] == "interrupted"
    assert failed["data"]["workflow"]["phase"] == "interrupted"
    assert failed["data"]["workflow"]["retry_count"] == 0
    # Merely continuing the graph never dispatches the unknown research again.
    assert rt.applications.list() == []


def test_old_checkpoints_load_and_old_pending_save_requires_explicit_recovery(tmp_path):
    from study_abroad.application.tool_runtime import fixture_tools

    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    tasks = rt.preparation_tasks
    rt.preparation_tasks = None
    rt.tools = fixture_tools(database=tmp_path / "applications.sqlite3", fixtures=FIXTURES)
    rt.send(chat, f"inspect {A['candidate_url']} --intake '{A['intake']}'")
    rt.interrupt_after = ["model"]
    rt.send(chat, "save")
    rt = runtime(tmp_path)
    assert rt.view(chat)["active_workflow_id"] is None
    result = outcome(rt.continue_pending(chat))
    assert result["error"]["code"] == "legacy_pending_action"
    assert not tasks.repository.exists


def test_strict_workflow_schema_and_transition_validation(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    result = control(rt, chat, "start", request())
    workflow = PreparationWorkflow.model_validate(result["data"]["workflow"], extra="ignore")
    with pytest.raises(ValueError):
        transition(workflow, "started")
    payload = workflow.model_dump()
    payload["retry_count"] = True
    with pytest.raises(ValueError):
        PreparationWorkflow.model_validate(payload)
    assert (
        control(rt, chat, "save", {**identity(result), "workflow_revision": True})["error"]["code"]
        == "invalid_arguments"
    )
    for path in (tmp_path / "applications.sqlite3",):
        assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_stale_binding_from_checkpoint_cannot_retarget_save(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    binding = rt.preparation_tasks.context(chat)["workflow_binding_revision"]
    control(rt, chat, "start", request(B))
    result = rt.preparation_tasks.perform(
        chat, "save", identity(first), expected_binding_revision=binding
    )
    assert result["error"]["code"] == "active_workflow_conflict"
    assert rt.applications.list() == []


def test_pending_question_does_not_swallow_request_to_start_another_programme(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = outcome(rt.send(chat, f"inspect {A['candidate_url']}"))
    second = outcome(rt.send(chat, f"look at another Melbourne programme {B['candidate_url']}"))
    assert second["kind"] == "clarification"
    assert identity(second)["workflow_id"] != identity(first)["workflow_id"]
    retained = control(rt, chat, "show", {"selector": identity(first)["workflow_id"]})
    assert (
        retained["data"]["workflow"]["pending_clarification"]
        == first["data"]["workflow"]["pending_clarification"]
    )


def test_missing_url_and_intake_can_be_answered_across_two_questions(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", {})
    assert first["data"]["fields"] == ["source_url", "intake"]
    second = control(rt, chat, "answer", answer_args(first, A["candidate_url"]))
    assert second["data"]["fields"] == ["intake"]
    preview = control(rt, chat, "answer", answer_args(second, A["intake"]))
    assert preview["kind"] == "preview"
    assert identity(preview)["workflow_id"] == identity(first)["workflow_id"]


def test_corrupt_preview_can_be_researched_again_using_persisted_retry_budget(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    with rt.preparation_tasks.repository.transaction() as tx:
        workflow = tx.load(UUID(chat), UUID(identity(preview)["workflow_id"]))
        row = tx.session.get(PreparationArtifactRow, workflow.artifact_ref)
        row.payload = {"invalid": "synthetic corruption"}
    rt = runtime(tmp_path)
    failed = control(rt, chat, "show")
    assert failed["error"]["code"] == "artifact_unavailable"
    assert failed["data"]["workflow"]["phase"] == "failed"
    assert failed["data"]["historical_artifact_unavailable"] is True
    retried = control(rt, chat, "refresh", identity(failed))
    assert retried["ok"]
    assert retried["data"]["workflow"]["retry_count"] == 1
    assert retried["data"]["draft"] == preview["data"]["draft"]
    assert rt.applications.list() == []


def test_workflow_lists_are_bounded_but_label_resolution_checks_all_candidates(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    base = {
        key: value
        for key, value in preview["data"]["workflow"].items()
        if key in PreparationWorkflow.model_fields
    }
    with rt.preparation_tasks.repository.transaction() as tx:
        # No provider calls: these are synthetic pending tasks used to exercise
        # list pagination and duplicate labels beyond the first page.
        for index in range(52):
            task = PreparationWorkflow.model_validate(
                {
                    **base,
                    "workflow_id": UUID(int=index + 1),
                    "phase": "started",
                    "artifact_ref": None,
                    "label": "Same programme" if index in {0, 51} else f"Task {index}",
                }
            )
            tx.put_workflow(task, expected_revision=None)
    listed = control(rt, chat, "list")["data"]
    assert len(listed["workflows"]) == 50
    assert listed["has_more"]
    assert all("draft" not in item for item in listed["workflows"])
    ambiguous = control(rt, chat, "activate", {"selector": "Same programme"})
    assert ambiguous["error"]["code"] == "ambiguous_workflow"
    assert rt.view(chat)["active_workflow_id"] == identity(preview)["workflow_id"]


def test_old_artifact_in_same_workflow_cannot_be_saved_for_a_new_request(tmp_path):
    from study_abroad.infrastructure.persistence.models import PreparationWorkflowRow

    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    second = control(rt, chat, "revise", {**identity(first), "request": request(B)})
    assert second["data"]["workflow"]["request_revision"] == 2
    assert second["data"]["context"]["source_url"] == B["candidate_url"]
    with rt.preparation_tasks.repository.transaction() as tx:
        row = tx.session.get(PreparationWorkflowRow, UUID(identity(second)["workflow_id"]))
        row.payload = {**row.payload, "artifact_ref": first["data"]["workflow"]["artifact_ref"]}
    bad = control(rt, chat, "show")
    assert bad["error"]["code"] == "artifact_unavailable"
    assert bad["data"]["workflow"]["phase"] == "failed"
    assert control(rt, chat, "save", identity(bad))["error"]["code"] == "preview_required"
    assert rt.applications.list() == []
    repaired = control(rt, chat, "refresh", identity(bad))
    assert repaired["ok"]
    assert repaired["data"]["context"]["source_url"] == B["candidate_url"]
    saved = control(rt, chat, "save", identity(repaired))
    assert saved["data"]["application"]["draft"]["target"]["candidate_url"] == B["candidate_url"]


def test_redundant_saved_scope_fields_cannot_reset_research_budget(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    app_id = control(rt, chat, "save", identity(preview))["data"]["application_id"]
    calls = []

    class Fail:
        def inspect(self, *args, **kwargs):
            calls.append(1)
            raise ResearchFailure("provider_timeout", "Synthetic failure.")

    rt.preparation_tasks.inspection_service = Fail()
    failed = control(rt, chat, "start", {"application_id": app_id})
    for _ in range(2):
        failed = control(rt, chat, "retry", identity(failed))
    bypass = control(
        rt,
        chat,
        "revise",
        {
            **identity(failed),
            "request": {"application_id": app_id, **request()},
        },
    )
    assert bypass["error"]["code"] == "request_unchanged"
    assert len(calls) == 3
    assert len(rt.applications.list()) == 1


def test_downgrade_refuses_to_discard_unsaved_workflows(tmp_path):
    from alembic import command
    from alembic.config import Config

    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    question = control(rt, chat, "start", {"source_url": A["candidate_url"]})
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{tmp_path / 'applications.sqlite3'}")
    with pytest.raises(RuntimeError, match="discard.*refused"):
        command.downgrade(config, "0007")
    question_state = question.copy()
    assert question_state.pop("activated") is True
    shown = control(rt, chat, "show")
    assert "activated" not in shown
    assert shown == question_state
