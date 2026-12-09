"""Year-only public evidence and narrowly retained validation recovery; no live calls."""

from dataclasses import replace
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from research_job_support import origin, staged_jobs
from test_live_programme_backend import URL
from test_preparation_graph import REQUEST, counts, identity, live_runtime

from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    intake_evidence_relation,
    intake_identity,
)
from study_abroad.application.preparation_stages import content_hash
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.application.runtime import open_workflow
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError


@pytest.mark.parametrize(
    "source,requested,relation",
    [
        ("2027 entry", "September 2027", "unestablished"),
        ("2027", "Sep 2027", "unestablished"),
        ("2027 intake", "2027/28", "unestablished"),
        ("2027 entry", "2027", "established"),
        ("2027", "2027 entry", "established"),
        ("Sep 2027", "September 2027", "established"),
        ("2027 entry", "September 2028", "conflict"),
        ("2028", "September 2027", "conflict"),
        ("October 2027", "September 2027", "conflict"),
        ("September 2028", "September 2027", "conflict"),
        ("2027/28", "September 2027", "conflict"),
        ("academic year 2027 to 2028", "2027/2028 entry", "established"),
        ("academic year 2027 to 2028", "2027", "conflict"),
        ("academic year 2027 to 2028", "September 2027", "conflict"),
        ("academic year 2027 to 2028", "2028/29", "conflict"),
        ("September 2023", "2027/2028 entry", "conflict"),
        (None, "September 2027", "unestablished"),
        ("September 2027", None, "unestablished"),
    ],
)
def test_precision_relation_never_equates_source_year_with_requested_month(
    source, requested, relation
):
    assert intake_evidence_relation(source, requested) == relation


def precision_runtime(path, source_intake="2027 entry"):
    rt = live_runtime(path)
    backend = rt.preparation_tasks.inspection_service.backend
    backend.fetcher.links = (
        (URL + "/language", "English language requirements"),
        (URL + "/entry", "Entry requirements"),
    )
    fetch = backend.fetcher.fetch

    def pages(url):
        page = fetch(url)
        return replace(page, text=page.text.replace("September 2027", source_intake))

    backend.fetcher.fetch = pages
    backend.client.data["target"]["intake"] = source_intake
    for citation in backend.client.data["identity_evidence"]:
        if citation["field"] == "intake":
            citation["excerpt"] = source_intake
    backend.client.data["gaps"] += ["Exact September start month is not established."]
    return rt


def legacy_failure(path, source_intake="2027 entry", retries_used=1, request=REQUEST):
    rt = precision_runtime(path, source_intake)
    service = rt.preparation_tasks.inspection_service
    validate = service._validate

    def strict_identity(result, url, intake, now, *, require_fresh):
        source = result.draft.target.intake
        if source.startswith("academic year ") or (
            intake_identity(source) != intake_identity(intake)
        ):
            raise ResearchFailure("source_intake_mismatch", "Synthetic old strict comparison")
        return validate(result, url, intake, now, require_fresh=require_fresh)

    service._validate = strict_identity
    backend = service.backend
    if retries_used:
        backend.client.error = SubscriptionError("subscription_timeout", "Synthetic timeout")
    chat = rt.create()["session_id"]
    failed = rt.preparation_control(chat, "start", request)
    for attempt in range(retries_used):
        if attempt == retries_used - 1:
            backend.client.error = None
        failed = rt.preparation_control(chat, "retry", identity(failed))
    assert failed["error"]["code"] == "source_intake_mismatch"
    assert failed["error"]["failed_stage"] == "validate_evidence"
    assert failed["data"]["workflow"]["retry_count"] == retries_used
    return rt, chat, failed


def stage_snapshot(rt, chat, workflow):
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        task = tx.load(UUID(chat), UUID(workflow))
        return {name: stage.model_dump(mode="json") for name, stage in tx.stages(task).items()}


def no_dispatch(rt):
    backend = rt.preparation_tasks.inspection_service.backend

    def forbidden(*args, **kwargs):
        pytest.fail("Retained candidate revalidation attempted source/provider dispatch")

    backend.fetcher.fetch = forbidden
    backend.client.complete = forbidden


@pytest.mark.parametrize(
    "label,can_revalidate",
    [
        ("academic year 2027 to 2028", True),
        ("September 2023", False),
    ],
)
def test_job_controls_only_offer_retry_for_a_revalidatable_intake(tmp_path, label, can_revalidate):
    jobs = staged_jobs(tmp_path)
    _, chat = origin(tmp_path)
    rt = precision_runtime(tmp_path, label)
    tasks = rt.preparation_tasks
    jobs.tasks_factory = lambda path, config: tasks
    service = tasks.inspection_service
    validate = service._validate

    def old_validator(*args, **kwargs):
        raise ResearchFailure("source_intake_mismatch", "Previous intake comparison failed.")

    service._validate = old_validator
    queued = jobs.perform(
        "enqueue",
        chat_id=chat,
        action_id="research",
        request={
            "source_url": URL,
            "intake": "2027/2028 entry",
        },
    )
    assert queued["ok"], queued
    job_id = queued["data"]["job_id"]
    failed = jobs.run_once()["data"]
    assert failed["error_code"] == "source_intake_mismatch"
    assert failed["last_committed_stage"] == "extract_requirements"
    service._validate = validate
    no_dispatch(rt)
    detail = jobs.perform("show", chat_id=chat, job_id=job_id)["data"]
    assert ("retry" in detail["allowed_actions"]) == can_revalidate
    retry = jobs.perform(
        "retry", chat_id=chat, job_id=job_id, expected_attempt=1, action_id="review"
    )
    if not can_revalidate:
        assert retry["error"]["code"] == "retry_not_allowed"
        return
    assert retry["ok"], retry
    complete = jobs.run_once()["data"]
    assert complete["job_id"] == job_id
    assert complete["state"] == "completed"
    assert not complete["preview"]["context"]["provisional"]
    assert "save" in complete["allowed_actions"]


def test_explicit_academic_year_revalidates_same_candidate_without_new_dispatch(tmp_path):
    label = "academic year 2027 to 2028"
    request = {"source_url": URL, "intake": "2027/2028 entry"}
    rt, chat, failed = legacy_failure(tmp_path, label, request=request)
    before = stage_snapshot(rt, chat, failed["data"]["workflow"]["workflow_id"])
    rt = precision_runtime(tmp_path, label)
    no_dispatch(rt)
    shown = rt.preparation_control(chat, "show")
    assert "continue" in shown["data"]["workflow"]["progress"]["allowed_actions"]
    done = rt.preparation_control(chat, "continue", identity(shown))
    assert done["kind"] == "preview", done
    assert done["data"]["draft"]["target"]["intake"] == label
    assert done["data"]["context"]["requested_intake"] == request["intake"]
    assert done["data"]["context"]["source_established_intake"] == label
    assert not done["data"]["context"]["provisional"]
    assert done["data"]["workflow"]["retry_count"] == 1
    after = stage_snapshot(rt, chat, failed["data"]["workflow"]["workflow_id"])
    for name in ("resolve_target", "gather_sources", "extract_requirements"):
        assert after[name] == before[name]
    assert counts(tmp_path) == (3, 2)
    saved = rt.preparation_control(chat, "save", identity(done))
    assert saved["ok"]
    reopened = precision_runtime(tmp_path, label)
    record = reopened.applications.get(UUID(saved["data"]["application_id"]))
    assert record.draft.target.intake == label
    refresh = InspectProgrammeRequest(application_id=record.application_id, intake=label)
    assert refresh.intake == label


@pytest.mark.parametrize("selected_intake", ["academic year 2027 to 2028", "September 2023"])
def test_mixed_source_banner_never_relabels_an_extracted_old_intake(tmp_path, selected_intake):
    rt = precision_runtime(tmp_path, selected_intake)
    backend = rt.preparation_tasks.inspection_service.backend
    fetch = backend.fetcher.fetch

    def pages(url):
        page = fetch(url)
        return replace(
            page,
            text=page.text.replace(
                selected_intake,
                "September 2023\nFor entry in academic year 2027 to 2028",
            ),
        )

    backend.fetcher.fetch = pages
    chat = rt.create()["session_id"]
    result = rt.preparation_control(chat, "start", {"source_url": URL, "intake": "2027/2028 entry"})
    if selected_intake == "September 2023":
        assert result["error"]["code"] == "source_intake_mismatch"
        assert "continue" not in result["data"]["workflow"]["progress"]["allowed_actions"]
    else:
        assert result["kind"] == "preview", result
        assert result["data"]["draft"]["target"]["intake"] == selected_intake
        assert not result["data"]["context"]["provisional"]
    assert rt.applications.list() == []


@pytest.mark.parametrize("retries_used", [0, 1, 2])
def test_same_task_explicit_continue_revalidates_without_spending_or_resetting_retry_budget(
    tmp_path, retries_used
):
    rt, chat, failed = legacy_failure(tmp_path, retries_used=retries_used)
    workflow = failed["data"]["workflow"]
    before = stage_snapshot(rt, chat, workflow["workflow_id"])
    assert set(before) == {
        "resolve_target",
        "gather_sources",
        "extract_requirements",
        "validate_evidence",
    }
    rt = precision_runtime(tmp_path)  # same durable case, corrected validator after restart
    no_dispatch(rt)
    shown = rt.preparation_control(chat, "show")
    assert "continue" in shown["data"]["workflow"]["progress"]["allowed_actions"]
    assert (
        stage_snapshot(rt, chat, workflow["workflow_id"]) == before
    )  # showing never repairs state
    done = rt.preparation_control(chat, "continue", identity(failed), action_id="local-revalidate")
    assert done["kind"] == "preview", done
    current = done["data"]["workflow"]
    assert current["workflow_id"] == workflow["workflow_id"]
    assert current["request_revision"] == workflow["request_revision"]
    assert current["retry_count"] == retries_used
    assert current["request"]["allow_provisional"] is False
    assert done["data"]["context"]["provisional"] is True
    assert done["data"]["context"]["requested_intake"] == "September 2027"
    assert done["data"]["context"]["source_established_intake"] == "2027 entry"
    assert done["data"]["draft"]["target"]["intake"] == "2027 entry"
    assert done["data"]["draft"]["preparation_state"] == "needs_target_clarification"
    assert "September 2027" in done["data"]["draft"]["next_action"]["blocker"]
    after = stage_snapshot(rt, chat, workflow["workflow_id"])
    for name in ("resolve_target", "gather_sources", "extract_requirements"):
        assert after[name] == before[name]
    assert (
        rt.preparation_control(chat, "continue", identity(failed), action_id="local-revalidate")
        == done
    )
    assert counts(tmp_path) == (3, retries_used + 1)
    assert rt.applications.list() == []


@pytest.mark.parametrize("source_intake", ["2028 entry", "October 2027"])
def test_genuine_year_or_month_conflict_cannot_be_locally_continued(tmp_path, source_intake):
    rt, chat, failed = legacy_failure(tmp_path, source_intake=source_intake)
    rt = precision_runtime(tmp_path, source_intake)
    no_dispatch(rt)
    before = stage_snapshot(rt, chat, failed["data"]["workflow"]["workflow_id"])
    assert (
        "continue"
        not in rt.preparation_control(chat, "show")["data"]["workflow"]["progress"][
            "allowed_actions"
        ]
    )
    assert not rt.preparation_control(chat, "continue", identity(failed))["ok"]
    assert stage_snapshot(rt, chat, failed["data"]["workflow"]["workflow_id"]) == before
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    "damage",
    [
        "stale",
        "policy",
        "lineage",
        "unsupported_evidence",
        "scope",
        "resolved_intake",
        "resolved_url",
        "resolved_saved_target",
        "manifest_intake",
        "manifest_url",
    ],
)
def test_denied_retained_revalidation_preserves_candidate_and_budget(tmp_path, damage):
    rt, chat, failed = legacy_failure(tmp_path)
    rt = precision_runtime(tmp_path)
    workflow_id = UUID(failed["data"]["workflow"]["workflow_id"])
    if damage == "stale":
        clock = rt.preparation_tasks.inspection_service.clock
        rt.preparation_tasks.inspection_service.clock = lambda: clock() + timedelta(days=2)
    elif damage == "policy":
        rt.preparation_tasks.inspection_service.backend.max_pages = 4
    else:
        with rt.preparation_tasks.repository.transaction() as tx:
            task = tx.load(UUID(chat), workflow_id)
            stages = tx.stages(task)
            if damage == "lineage":
                stages["validate_evidence"].input_ref = uuid4()
                tx.put_stage(stages["validate_evidence"])
            elif damage == "scope":
                task.request.intake = "October 2027"
                tx.put_workflow(task, expected_revision=task.workflow_revision)
            elif damage.startswith("resolved_"):
                stage = stages["resolve_target"]
                field = damage.removeprefix("resolved_")
                stage.payload["resolved"][field] = (
                    "October 2027"
                    if field == "intake"
                    else URL + "/other"
                    if field == "url"
                    else stages["extract_requirements"].payload["candidate"]["result"]["draft"][
                        "target"
                    ]
                )
                if field == "url":
                    stage.payload["resolved"]["source_url"] = stage.payload["resolved"].pop("url")
                stage.digest = content_hash(stage.payload)
                tx.put_stage(stage)
            elif damage.startswith("manifest_"):
                stage = stages["gather_sources"]
                field = "intake" if damage == "manifest_intake" else "source_url"
                stage.payload["manifest"][field] = (
                    "October 2027" if field == "intake" else URL + "/other"
                )
                stage.digest = content_hash(stage.payload)
                tx.put_stage(stage)
            else:
                candidate = stages["extract_requirements"]
                candidate.payload["candidate"]["result"]["draft"]["evidence"][0]["excerpt"] = (
                    "Unsupported synthetic quote"
                )
                candidate.digest = content_hash(candidate.payload)
                tx.put_stage(candidate)
    no_dispatch(rt)
    before = stage_snapshot(rt, chat, str(workflow_id))
    shown = rt.preparation_control(chat, "show")
    assert "continue" not in shown["data"]["workflow"]["progress"]["allowed_actions"]
    denied = rt.preparation_control(chat, "continue", identity(shown))
    assert not denied["ok"]
    assert stage_snapshot(rt, chat, str(workflow_id)) == before
    assert rt.preparation_control(chat, "show")["data"]["workflow"]["retry_count"] == 1


def test_provisional_year_label_saves_reopens_and_composes_with_refresh_contract(tmp_path):
    rt = precision_runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", REQUEST)
    assert preview["kind"] == "preview"
    saved = rt.preparation_control(chat, "save", identity(preview))
    assert saved["ok"]
    app = saved["data"]["application_id"]
    rt = precision_runtime(tmp_path)
    record = rt.applications.get(UUID(app))
    assert record.draft.target.intake == "2027 entry"
    assert record.draft.preparation_state == "needs_target_clarification"
    refresh = InspectProgrammeRequest(application_id=app, intake=record.draft.target.intake)
    assert refresh.intake == "2027 entry"
    assert intake_identity(refresh.intake) == intake_identity("2027")
    assert any("September 2027" in gap for gap in record.draft.source_gaps)
    assert any(
        "September 2027" in blocker for blocker in rt.applications.status(UUID(app)).blockers
    )
    with open_workflow(
        tmp_path, inspection_service=rt.preparation_tasks.inspection_service
    ) as service:
        updated = service.refresh_requirements(UUID(app))
    assert updated.draft.target.intake == "2027 entry"
    assert any("September" in gap for gap in updated.draft.source_gaps)
    assert not rt.preparation_tasks.perform(
        chat,
        "revise",
        {
            **identity(saved),
            "request": {"application_id": app, "intake": "September 2027"},
        },
    )["ok"]  # completed/saved scope is not silently expanded to a verified month


def test_year_suffix_equivalence_cannot_reset_exhausted_research_budget(tmp_path):
    from test_preparation_recovery import FailedInspection, failing_runtime

    backend = FailedInspection()
    rt = failing_runtime(tmp_path, backend)
    chat = rt.create()["session_id"]
    request = {**REQUEST, "intake": "2027"}
    failed = rt.preparation_control(chat, "start", request)
    for _ in range(2):
        failed = rt.preparation_control(chat, "retry", identity(failed))
    result = rt.preparation_control(
        chat,
        "revise",
        {
            **identity(failed),
            "request": {**request, "intake": "2027 entry"},
        },
    )
    assert result["error"]["code"] == "request_unchanged"
    assert backend.calls == 3
    assert rt.preparation_control(chat, "show")["data"]["workflow"]["retry_count"] == 2
