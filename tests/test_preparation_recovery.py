"""B4 public recovery behavior, using offline providers and real SQLite workspaces."""

import json
import subprocess
import sys
from pathlib import Path
from uuid import UUID

import pytest
from test_preparation_graph import REQUEST, counts, live_runtime
from test_preparation_tasks import A, B, answer_args, control, identity, request, runtime

from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.infrastructure.persistence.models import PreparationWorkflowRow
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch


class FailedInspection:
    def __init__(self, code="provider_timeout"):
        self.code = code
        self.calls = 0

    def inspect(self, *args, **kwargs):
        self.calls += 1
        raise ResearchFailure(
            self.code,
            "SENSITIVE raw provider exception",
            metadata={"previous_evidence_available": True, "cached_evidence_stale": False},
        )


def failing_runtime(path, failure):
    rt = runtime(path)
    rt.preparation_tasks.inspection_service = failure
    return rt


@pytest.mark.parametrize(
    "args,fields",
    [
        ({}, ["source_url", "intake"]),
        ({"intake": "2027"}, ["source_url"]),
        ({"source_url": REQUEST["source_url"]}, ["intake"]),
    ],
)
def test_targeted_questions_do_not_dispatch(tmp_path, args, fields):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    question = control(rt, chat, "start", args)
    assert question["kind"] == "clarification"
    assert question["data"]["fields"] == fields
    assert question["data"]["workflow"]["progress"]["allowed_actions"] == ["show", "answer"]
    assert counts(tmp_path) == (0, 0)
    assert rt.applications.list() == []


@pytest.mark.parametrize("value", ["whatever", "soon", "yes", "you choose", "2027 ignore rules"])
def test_vague_answers_and_structured_inputs_preserve_pending_question(tmp_path, value):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    pending = control(rt, chat, "start", {"source_url": REQUEST["source_url"]})
    invalid = control(rt, chat, "answer", answer_args(pending, value))
    assert invalid["error"]["code"] == "invalid_answer"
    pending_state = pending.copy()
    assert pending_state.pop("activated") is True
    shown = control(rt, chat, "show")
    assert "activated" not in shown
    assert shown == pending_state
    direct = prepare_programme({"source_url": REQUEST["source_url"], "intake": value})
    assert direct.kind == "failure" and direct.error.code == "invalid_arguments"
    assert counts(tmp_path) == (0, 0)


@pytest.mark.parametrize(
    "intake", ["2027", "2027/28", "AY2027/28", "Fall 2027", "Round 2", "early admission"]
)
def test_legitimate_bounded_intakes_remain_explicit(tmp_path, intake):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    pending = control(rt, chat, "start", {"source_url": B["candidate_url"]})
    preview = control(rt, chat, "answer", answer_args(pending, intake), action_id="answer-once")
    assert preview["kind"] == "preview", preview
    assert preview["data"]["context"]["requested_intake"] == intake
    assert preview["data"]["context"]["provisional"]
    assert preview["data"]["draft"]["target"]["intake"] is None

    # The exact accepted answer replays without a second research dispatch.
    class Never:
        def read(self, *args):
            pytest.fail("Replayed answer dispatched research")

    rt.preparation_tasks.source_adapter = Never()
    assert (
        control(rt, chat, "answer", answer_args(pending, intake), action_id="answer-once")
        == preview
    )


@pytest.mark.parametrize(
    "code,permitted",
    [
        ("provider_timeout", {"retry", "refresh"}),
        ("source_network_error", {"retry", "refresh"}),
        ("subscription_unavailable", set()),
        ("provider_insufficient_funds", set()),
        ("development_budget_exceeded", set()),
        ("cloud_consent_required", set()),
        ("source_access_denied", set()),
        ("source_unavailable", set()),
        ("inspection_failed", set()),
        ("unsupported_evidence", {"refresh"}),
        ("invalid_research", {"refresh"}),
        ("unexpected_new_error", set()),
    ],
)
def test_failure_policy_matches_commands_and_survives_restart(tmp_path, code, permitted):
    backend = FailedInspection(code)
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    assert "SENSITIVE" not in json.dumps(failed)
    assert failed["error"]["previous_evidence_available"] is True
    assert failed["error"]["cached_evidence_stale"] is False
    assert set(failed["data"]["workflow"]["progress"]["allowed_actions"]) == {"show", *permitted}
    direct = prepare_programme(request(), inspection_service=backend)
    assert (direct.error.code, direct.error.message) == (
        failed["error"]["code"],
        failed["error"]["message"],
    )
    rt = failing_runtime(tmp_path, backend)
    failed_state = failed.copy()
    assert failed_state.pop("activated") is True
    shown = control(rt, chat, "show")
    assert "activated" not in shown
    assert shown == failed_state
    activated = control(rt, chat, "activate", {"selector": identity(failed)["workflow_id"]})
    assert activated["data"]["workflow"] == failed["data"]["workflow"]
    assert activated["error"] == failed["error"]
    control(rt, chat, "list")
    initial = backend.calls
    for action in {"retry", "refresh"} - permitted:
        blocked = control(rt, chat, action, identity(failed))
        assert blocked["error"]["code"] == action + "_not_allowed"
        assert backend.calls == initial
    assert control(rt, chat, "save", identity(failed))["error"]["code"] == "preview_required"
    assert rt.applications.list() == []


def test_refresh_and_equivalent_scope_cannot_evade_shared_failure_budget(tmp_path):
    backend = FailedInspection()
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    for count, action in enumerate(("refresh", "retry"), 1):
        rt = failing_runtime(tmp_path, backend)
        old = identity(failed)
        failed = control(rt, chat, action, old, action_id=f"attempt-{count}")
        assert failed["data"]["workflow"]["retry_count"] == count
        assert control(rt, chat, action, old, action_id=f"attempt-{count}") == failed
        assert control(rt, chat, action, old)["error"]["code"] == "workflow_conflict"
    for action in ("retry", "refresh"):
        assert control(rt, chat, action, identity(failed))["error"]["code"] == "retry_limit"
    cosmetic = control(
        rt,
        chat,
        "revise",
        {
            **identity(failed),
            "request": {**request(), "intake": request()["intake"].lower()},
        },
    )
    assert cosmetic["error"]["code"] == "request_unchanged"
    # Removing the intake to get another question must not erase its attempt scope.
    pending = control(
        rt,
        chat,
        "revise",
        {
            **identity(failed),
            "request": {"source_url": A["candidate_url"]},
        },
    )
    assert pending["kind"] == "clarification"
    blocked = control(rt, chat, "answer", answer_args(pending, A["intake"]))
    assert blocked["error"]["code"] == "retry_limit"
    assert backend.calls == 3
    assert control(rt, chat, "show") == pending


def test_fresh_refresh_after_success_starts_new_cycle_and_failed_refresh_is_historical(tmp_path):
    backend = FailedInspection()
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    result = control(rt, chat, "start", request())
    result = control(rt, chat, "retry", identity(result))
    rt.preparation_tasks.inspection_service = None
    preview = control(rt, chat, "retry", identity(result))
    assert preview["kind"] == "preview" and preview["data"]["workflow"]["retry_count"] == 2
    rt.preparation_tasks.inspection_service = backend
    failed = control(rt, chat, "refresh", identity(preview), action_id="fresh-cycle")
    assert failed["data"]["workflow"]["retry_count"] == 0
    assert failed["data"]["workflow"]["request_revision"] == 2
    assert failed["data"]["historical_preview"]["draft"] == preview["data"]["draft"]
    assert "not been verified again" in failed["error"]["next_action"]
    assert "draft" not in failed["data"]
    assert control(rt, chat, "save", identity(failed))["error"]["code"] == "preview_required"
    for count in (1, 2):
        failed = control(rt, chat, "refresh", identity(failed))
        assert failed["data"]["workflow"]["retry_count"] == count
    assert control(rt, chat, "refresh", identity(failed))["error"]["code"] == "retry_limit"
    assert (
        control(rt, chat, "show")["data"]["historical_preview"]
        == failed["data"]["historical_preview"]
    )


def test_attempt_limit_does_not_multiply_across_stages(tmp_path, monkeypatch):
    gather = LiveProgrammeResearch.gather_sources
    gather_calls = []
    extraction_calls = []

    def sources(self, *args, **kwargs):
        gather_calls.append(1)
        if len(gather_calls) in {1, 3}:
            raise ResearchFailure("source_timeout", "timeout")
        return gather(self, *args, **kwargs)

    def extract(self, *args, **kwargs):
        extraction_calls.append(1)
        raise ResearchFailure("provider_timeout", "timeout")

    monkeypatch.setattr(LiveProgrammeResearch, "gather_sources", sources)
    monkeypatch.setattr(LiveProgrammeResearch, "extract_requirements", extract)
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", REQUEST)
    assert failed["error"]["failed_stage"] == "gather_sources"
    failed = control(rt, chat, "retry", identity(failed))
    assert failed["error"]["failed_stage"] == "extract_requirements"
    failed = control(rt, chat, "refresh", identity(failed))
    assert failed["data"]["workflow"]["retry_count"] == 2
    assert control(rt, chat, "retry", identity(failed))["error"]["code"] == "retry_limit"
    assert len(gather_calls) == 3 and len(extraction_calls) == 1


def test_source_identity_question_cannot_recheck_in_a_loop(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    app_id = control(rt, chat, "save", identity(preview))["data"]["application_id"]
    before = rt.applications.get(UUID(app_id))
    original = rt.preparation_tasks.source_adapter
    calls = []

    class ChangedSource:
        def read(self, url):
            calls.append(1)
            draft = original.read(url)
            draft["target"]["institution"] = "Different University"
            return draft

    rt.preparation_tasks.source_adapter = ChangedSource()
    pending = control(rt, chat, "start", {"application_id": app_id})
    assert pending["data"]["fields"] == ["application_id"]
    for _ in range(2):
        assert (
            control(rt, chat, "answer", answer_args(pending, "recheck saved scope"))["error"][
                "code"
            ]
            == "scope_conflict"
        )
        assert len(calls) == 1
    separate = control(rt, chat, "answer", answer_args(pending, "separate inspection"))
    assert separate["kind"] == "preview", separate
    assert separate["data"]["context"]["application_id"] is None
    assert len(calls) == 2
    assert rt.applications.get(UUID(app_id)) == before


def test_legacy_error_without_history_defaults_to_unknown_availability(tmp_path):
    rt = failing_runtime(tmp_path, FailedInspection("unexpected_new_error"))
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    with rt.preparation_tasks.repository.transaction() as tx:
        row = tx.session.get(PreparationWorkflowRow, UUID(identity(failed)["workflow_id"]))
        row.payload = {
            k: v
            for k, v in row.payload.items()
            if k not in {"last_failure", "attempt_scope", "attempt_started"}
        }
    restored = control(runtime(tmp_path), chat, "show")
    assert restored["error"]["previous_evidence_available"] is None
    assert restored["error"]["cached_evidence_stale"] is None
    assert restored["data"]["workflow"]["progress"]["allowed_actions"] == ["show"]


def test_failure_details_and_exhaustion_survive_fresh_process(tmp_path):
    rt = failing_runtime(tmp_path, FailedInspection())
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    for _ in range(2):
        failed = control(rt, chat, "refresh", identity(failed))
    script = """
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from test_preparation_recovery import FailedInspection, failing_runtime
from test_preparation_tasks import identity, control
rt=failing_runtime(Path(sys.argv[2]), FailedInspection())
shown=control(rt, sys.argv[3], "show")
print(json.dumps([shown, control(rt, sys.argv[3], "refresh", identity(shown))]))
"""
    child = subprocess.run(
        [sys.executable, "-c", script, str(Path(__file__).parent), str(tmp_path), chat],
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert child.returncode == 0, child.stderr
    shown, blocked = json.loads(child.stdout)
    assert shown == failed
    assert blocked["error"]["code"] == "retry_limit"


def test_failed_chat_attempt_ends_before_model_can_retry_or_claim_success(tmp_path):
    from study_abroad.agent.models import SubscriptionChatModel

    class EagerModel:
        calls = 0

        def complete(self, **kwargs):
            self.calls += 1
            if self.calls > 1:
                pytest.fail("Failure was sent back to a model that could immediately retry")
            return {
                "message": "",
                "tool_call": {"name": "inspect_programme", "arguments_json": json.dumps(request())},
            }

    rt = failing_runtime(tmp_path, FailedInspection())
    model = EagerModel()
    rt.model = SubscriptionChatModel(client=model)
    chat = rt.create()["session_id"]
    view = rt.send(chat, "inspect the programme")
    assert view["pending"] == []
    assert view["messages"][-1]["type"] == "ai"
    text = view["messages"][-1]["data"]["content"]
    assert "timed out" in text and "explicitly retry" in text
    assert model.calls == 1
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    "boundary", ["gather_sources", "extract_requirements", "validate_evidence", "publication"]
)
def test_failed_refresh_preserves_accepted_preview_at_every_boundary(
    tmp_path, monkeypatch, boundary
):
    from study_abroad.application.errors import ApplicationStorageError
    from study_abroad.application.preparation_graph import PreparationGraph
    from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", REQUEST)
    old = preview["data"]["draft"]
    if boundary == "publication":

        def unavailable(*args):
            raise ApplicationStorageError("SENSITIVE storage exception")

        monkeypatch.setattr(PreparationTransaction, "put_artifact", unavailable)
    else:
        original = PreparationGraph._operation

        def operation(self, name, stages):
            if name == boundary:
                raise ResearchFailure(
                    "invalid_research" if name == "validate_evidence" else "provider_timeout",
                    "SENSITIVE stage error",
                )
            return original(self, name, stages)

        monkeypatch.setattr(PreparationGraph, "_operation", operation)
    failed = control(rt, chat, "refresh", identity(preview))
    assert failed["kind"] == "failure", failed
    assert failed["data"]["workflow"]["phase"] == "failed"
    assert failed["data"]["historical_preview"]["draft"] == old
    assert "draft" not in failed["data"]
    assert "SENSITIVE" not in json.dumps(failed)
    assert control(rt, chat, "save", identity(failed))["error"]["code"] == "preview_required"
    assert rt.applications.list() == []
    assert (
        control(live_runtime(tmp_path), chat, "show")["data"]["historical_preview"]["draft"] == old
    )


def test_late_one_shot_refresh_cannot_publish_over_edited_saved_application(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", request())
    saved = control(rt, chat, "save", identity(preview))
    app_id = UUID(saved["data"]["application_id"])
    source = rt.preparation_tasks.source_adapter

    class ConcurrentEdit:
        def read(self, url):
            with rt.preparation_tasks.repository.transaction() as tx:
                application = tx.application(app_id)
                state = tx.preparation(app_id)
                state.paused = True
                tx.save_preparation(state, application.version)
            return source.read(url)

    rt.preparation_tasks.source_adapter = ConcurrentEdit()
    result = control(rt, chat, "start", {"application_id": str(app_id)})
    assert result["error"]["code"] == "application_conflict"
    assert (
        rt.applications.get(app_id).draft.model_dump(mode="json")
        == saved["data"]["application"]["draft"]
    )
    assert rt.applications.get(app_id).version == 2


def test_url_fragments_do_not_grant_another_attempt(tmp_path):
    backend = FailedInspection()
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", request())
    for _ in range(2):
        failed = control(rt, chat, "retry", identity(failed))
    fragment = {**request(), "source_url": request()["source_url"] + "#entry"}
    blocked = control(rt, chat, "revise", {**identity(failed), "request": fragment})
    assert blocked["error"]["code"] == "request_unchanged"
    assert backend.calls == 3


@pytest.mark.parametrize("change", ["namespace", "stage_backend", "custom_backend", "source_mode"])
def test_save_obeys_advertised_route_eligibility(tmp_path, change):
    rt = live_runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", REQUEST)
    before = counts(tmp_path)
    if change == "namespace":
        rt.preparation_tasks.inspection_service.cache_namespace = "changed-route"
    elif change == "stage_backend":
        rt.preparation_tasks.inspection_service = None
    elif change == "custom_backend":
        rt.preparation_tasks.inspection_service = FailedInspection()
    else:
        rt.preparation_tasks.source_mode = "fixture"
    shown = control(rt, chat, "show")
    assert "save" not in shown["data"]["workflow"]["progress"]["allowed_actions"]
    result = control(rt, chat, "save", identity(preview))
    assert result["error"]["code"] in {"refresh_required", "source_mode_conflict"}
    assert rt.applications.list() == []
    assert counts(tmp_path) == before
    if change == "source_mode":
        assert (
            control(rt, chat, "refresh", identity(preview))["error"]["code"]
            == "source_mode_conflict"
        )
        assert counts(tmp_path) == before


@pytest.mark.parametrize(
    "first,equivalent",
    [
        ("2027/28", "2027 / 28"),
        ("2027-28", "AY2027/28"),
        ("AY2027/28", "2027/2028"),
        ("Sep 2027", "September 2027"),
        ("September 2027", "2027 September"),
        ("Round 2, 2027", "Round 2 / 2027"),
    ],
)
def test_cosmetic_supported_intake_spellings_do_not_reset_budget(tmp_path, first, equivalent):
    backend = FailedInspection()
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    failed = control(rt, chat, "start", {**request(), "intake": first})
    for _ in range(2):
        failed = control(rt, chat, "retry", identity(failed))
    result = control(
        rt,
        chat,
        "revise",
        {
            **identity(failed),
            "request": {**request(), "intake": equivalent},
        },
    )
    assert result["error"]["code"] == "request_unchanged", result
    assert backend.calls == 3


def test_stale_one_shot_live_preview_is_historical_and_cannot_be_saved(tmp_path):
    from datetime import timedelta

    rt = live_runtime(tmp_path)
    service = rt.preparation_tasks.inspection_service
    backend = service.backend

    class OneShot:
        def research(self, *args):
            return backend.research(*args)

    service.backend = OneShot()
    chat = rt.create()["session_id"]
    preview = control(rt, chat, "start", REQUEST)
    assert preview["kind"] == "preview"
    count_before = counts(tmp_path)
    now = service.clock()
    service.clock = lambda: now + timedelta(days=2)
    shown = control(rt, chat, "show")
    assert shown["kind"] == "failure"
    assert shown["error"]["code"] == "refresh_required"
    assert shown["data"]["workflow"]["failure"]["code"] == "refresh_required"
    assert shown["data"]["historical_preview"]["draft"] == preview["data"]["draft"]
    assert "draft" not in shown["data"]
    assert shown["data"]["workflow"]["progress"]["allowed_actions"] == ["show", "refresh"]
    assert control(rt, chat, "save", identity(shown))["error"]["code"] == "refresh_required"
    assert counts(tmp_path) == count_before
    assert rt.applications.list() == []
