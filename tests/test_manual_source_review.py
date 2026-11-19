"""Offline acceptance for additive, replay-safe operator source reviews."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from research_job_support import origin, staged_jobs
from test_browser_workspace import client

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.manual_source_review import (
    ManualReviewInput,
    ManualReviewSave,
    ManualSourceReviews,
)
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_jobs import ResearchConfiguration
from study_abroad.domain.models import (
    ActionOwner,
    ApplicationDraft,
    NextAction,
    PreparationState,
    ProgrammeTarget,
    Qualification,
)

URL = "https://example.edu/arts"


def seed(path, *, saved=False, provisional=False, requested_intake=None):
    rt, chat = origin(path)
    jobs = staged_jobs(path)
    result = jobs.perform(
        "enqueue",
        chat_id=chat,
        action_id="seed",
        request={
            "source_url": URL,
            "intake": requested_intake or (None if provisional else "September 2027"),
            "allow_provisional": provisional,
        },
    )
    assert result["ok"], result
    job_id = UUID(result["data"]["job_id"])
    app_id = None
    with jobs.repository.transaction() as tx:
        job = jobs._load(tx, job_id)
        workflow = tx.load(job.chat_id, job.workflow_id)
        job.configuration = ResearchConfiguration(
            provider="deepseek", source_hosts=["example.edu", "other.edu"], policy="test"
        )
        job.state, job.error_code = "failed", "source_access_denied"
        workflow.phase = "failed"
        if saved:
            draft = ApplicationDraft(
                target=ProgrammeTarget(
                    institution="Example University",
                    programme="Arts",
                    qualification=Qualification.BACHELOR,
                    intake=None if provisional else "September 2027",
                    candidate_url=URL,
                ),
                preparation_state=PreparationState.NEEDS_EVIDENCE_REVIEW,
                next_action=NextAction(
                    owner=ActionOwner.APPLICANT,
                    description="Original next action",
                    reason="Original gaps",
                ),
                source_gaps=["Original source gap"],
            )
            app = tx.create_application(draft)
            app_id = app.application_id
            state = tx.preparation(app_id)
            state.history.append({"kind": "original"})
            tx.put("preparation", app_id, state, app_id)
            workflow.result_application_id = app_id
            workflow.phase = "completed"
            workflow.artifact_ref = uuid4()
            job.state, job.error_code = "completed", None
            job.result_ref = workflow.artifact_ref
        tx.put_workflow(workflow, expected_revision=workflow.workflow_revision)
        jobs._put(tx, job)
    return rt, chat, job_id, app_id


def request(*, app_id=None, provisional=False):
    return ManualReviewInput(
        expected_attempt=1,
        target_application_id=app_id,
        expected_application_version=1 if app_id else None,
        target={
            "institution": "Example University",
            "programme": "Arts",
            "qualification": "bachelor",
            "intake": None if provisional else "September 2027",
        },
        operator_kind="ai_assisted_operator",
        checked_on=datetime.now(UTC).date(),
        findings=[
            {
                "kind": "requirement",
                "text": "Provide the school transcript.",
                "url": URL,
                "excerpt": "Applicants must provide their school transcript.",
                "applicability": "exact_programme_intake",
                "applicable_scope": "Arts 2027",
            }
        ],
        unknowns=["Personal equivalence has not been assessed."],
    )


def save_input(body, preview, action=None):
    return ManualReviewSave(
        **body.model_dump(), preview_token=preview["preview_token"], action_id=action or uuid4()
    )


def test_read_only_preview_normal_save_receipt_restart_and_no_research_rewrite(tmp_path):
    rt, chat, job_id, _ = seed(tmp_path)
    reviews = ManualSourceReviews(tmp_path)
    jobs = reviews.jobs
    with jobs.repository.transaction(write=False) as tx:
        job = jobs._load(tx, job_id)
        before = job.model_dump()
        assert jobs._status(tx, job)["data"]["manual_review_available"]
        fixture_job = job.model_copy(
            update={"configuration": job.configuration.model_copy(update={"provider": "fixture"})}
        )
        assert not jobs._status(tx, fixture_job)["data"]["manual_review_available"]
        other_failure = job.model_copy(update={"error_code": "source_intake_mismatch"})
        assert not jobs._status(tx, other_failure)["data"]["manual_review_available"]
    body = request()
    preview = reviews.preview(chat, job_id, body)
    assert preview == reviews.preview(chat, job_id, body)
    assert not rt.applications.list()
    assert not reviews.context(chat, job_id)["manual_reviews"]
    receipt = reviews.save(chat, job_id, save_input(body, preview))
    app = rt.applications.get(UUID(receipt["application_id"]))
    assert app.version == 1 and app.draft.evidence[0].mode == "manual"
    assert app.draft.evidence[0].source_version.endswith(":ai_assisted_operator")
    assert not app.draft.requirements_complete
    assert app.draft.preparation_state == "needs_evidence_review"
    assert not app.draft.scholarships and not app.draft.fees
    assert ManualSourceReviews(tmp_path).context(chat, job_id)["manual_reviews"] == [receipt]
    detail = BrowserWorkspace(rt).application_detail(str(app.application_id))
    assert detail["manual_reviews"] == [receipt]
    assert detail["status"]["source_modes"] == ["manual"]
    from study_abroad.agent.application_tools import build_application_tools
    from study_abroad.application.errors import WorkflowConflict

    tools = {
        tool.name: tool
        for tool in build_application_tools(
            repository=rt.applications,
            status_reader=rt.applications.status,
            review_reader=rt.applications.review_findings,
        )
    }
    agent_record = tools["get_application"].invoke({"application_id": str(app.application_id)})
    assert agent_record["ok"]
    agent_review = agent_record["data"]["manual_reviews"][0]
    assert agent_review["findings"][0]["text"] == body.findings[0].text
    assert agent_review["operator_kind"] == "ai_assisted_operator"
    assert "action_id" not in agent_review
    with pytest.raises(WorkflowConflict):
        rt.applications.review_findings(app.application_id, app.version + 1)
    with jobs.repository.transaction(write=False) as tx:
        assert jobs._load(tx, job_id).model_dump() == before
        state = tx.preparation(app.application_id)
        assert state.deadline is None and not state.confirmations
    with jobs.repository.transaction() as tx:
        refreshed = app.draft.model_copy(update={"evidence": [], "requirements": []})
        tx.save_preparation(tx.preparation(app.application_id), app.version, refreshed)
    historical = tools["get_application"].invoke({"application_id": str(app.application_id)})
    retained = historical["data"]["manual_reviews"][0]
    assert retained["reviewed_at_application_version"] == app.version
    assert not retained["findings"][0]["in_current_draft"]
    assert retained["unknowns_at_review"] == receipt["unknowns"]
    assert agent_review["findings"][0]["in_current_draft"]


def test_exact_saved_application_additive_preserves_ids_versions_and_history(tmp_path):
    rt, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    before = rt.applications.get(app_id)
    body = request(app_id=app_id, provisional=True)
    body.findings.append(
        body.findings[0].model_copy(
            update={
                "kind": "intake",
                "observed_intake": "2027/28",
                "text": "2027/28 entry",
            }
        )
    )
    service = ManualSourceReviews(tmp_path)
    preview = service.preview(chat, job_id, body)
    receipt = service.save(chat, job_id, save_input(body, preview))
    after = rt.applications.get(app_id)
    assert after.application_id == app_id and after.version == before.version + 1
    assert after.draft.draft_id == before.draft.draft_id
    assert after.draft.target == before.draft.target
    assert after.draft.next_action == before.draft.next_action
    assert after.draft.source_gaps[0] == "Original source gap"
    assert after.draft.target.intake is None
    assert receipt["reviewed_intakes"][0]["intake"] == "2027/28"
    with service.jobs.repository.transaction(write=False) as tx:
        assert tx.preparation(app_id).history[0] == {"kind": "original"}


def test_duplicate_actions_and_concurrent_saves_create_one_application(tmp_path):
    rt, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    preview = service.preview(chat, job_id, body)
    save = save_input(body, preview)
    with ThreadPoolExecutor(max_workers=2) as pool:
        receipts = list(pool.map(lambda _: service.save(chat, job_id, save), range(2)))
    assert receipts[0] == receipts[1]
    assert len(rt.applications.list()) == 1
    assert service.save(chat, job_id, save_input(body, preview)) == receipts[0]
    changed = save.model_copy(update={"unknowns": ["Different request"]})
    with pytest.raises(PreparationWorkflowError, match="different source review"):
        service.save(chat, job_id, changed)


@pytest.mark.parametrize(
    "change, code",
    [
        ({"expected_attempt": 2}, "job_conflict"),
        ({"target_application_id": uuid4(), "expected_application_version": 1}, "scope_conflict"),
    ],
)
def test_context_fences(tmp_path, change, code):
    _, chat, job_id, _ = seed(tmp_path)
    body = request().model_copy(update=change)
    with pytest.raises(PreparationWorkflowError) as raised:
        ManualSourceReviews(tmp_path).preview(chat, job_id, body)
    assert raised.value.code == code


@pytest.mark.parametrize(
    "url",
    [
        "https://other.edu/arts",
        "https://evil.example/arts",
        "http://example.edu/arts",
        "https://name:password@example.edu/arts",
        "https://127.0.0.1/arts",
    ],
)
def test_unrelated_policy_hosts_and_private_urls_are_rejected_without_transport(tmp_path, url):
    _, chat, job_id, _ = seed(tmp_path)
    body = request()
    body.findings[0].url = url
    with pytest.raises(PreparationWorkflowError) as raised:
        ManualSourceReviews(tmp_path).preview(chat, job_id, body)
    assert raised.value.code == "source_url_blocked"


def test_stale_version_course_and_intake_replacement_and_token_rejected(tmp_path):
    rt, chat, job_id, app_id = seed(tmp_path, saved=True)
    service = ManualSourceReviews(tmp_path)
    body = request(app_id=app_id)
    for key, value in [("programme", "Law"), ("intake", "September 2028")]:
        changed = body.model_copy(deep=True)
        setattr(changed.target, key, value)
        with pytest.raises(PreparationWorkflowError) as raised:
            service.preview(chat, job_id, changed)
        assert raised.value.code == "scope_conflict"
    preview = service.preview(chat, job_id, body)
    invalid = save_input(body, preview).model_copy(update={"preview_token": "0" * 64})
    with pytest.raises(PreparationWorkflowError) as raised:
        service.save(chat, job_id, invalid)
    assert raised.value.code == "preview_conflict"
    with service.jobs.repository.transaction() as tx:
        state = tx.preparation(app_id)
        tx.save_preparation(state, 1)
    with pytest.raises(PreparationWorkflowError) as raised:
        service.save(chat, job_id, save_input(body, preview))
    assert raised.value.code == "application_conflict"
    assert not BrowserWorkspace(rt).application_detail(str(app_id))["manual_reviews"]


def test_browser_authority_and_cross_chat_scope(tmp_path):
    rt, chat, job_id, _ = seed(tmp_path)
    other_chat = rt.create(cloud_consent=True)["session_id"]
    base = f"/api/chats/{chat}/research-jobs/{job_id}/manual-review"
    with client(rt) as c:
        invalid_intake = c.post(
            f"/api/chats/{chat}/research-jobs",
            json={
                "action_id": str(uuid4()),
                "expected_context": c.get(f"/api/chats/{chat}").json()["data"]["context_revision"],
                "request": {"source_url": URL, "intake": "Round 1 (September 2027 preferred)"},
            },
        )
        assert invalid_intake.status_code == 422
        assert invalid_intake.json()["error"]["code"] == "invalid_intake"
        context = c.get(base)
        assert context.status_code == 200, context.text
        assert c.get(base.replace(chat, other_chat)).status_code == 404
        body = request().model_dump(mode="json")
        preview = c.post(base + "/preview", json=body)
        assert preview.status_code == 200, preview.text
        saved = c.post(
            base + "/save",
            json={
                **body,
                "action_id": str(uuid4()),
                "preview_token": preview.json()["data"]["preview_token"],
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["data"]["operator_kind"] == "ai_assisted_operator"


@pytest.mark.parametrize("label", ["2027", "2 August - 26 November 2027"])
def test_broad_official_intake_saves_without_claiming_exact_applicant_month(tmp_path, label):
    rt, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    body.findings.append(
        body.findings[0].model_copy(
            update={
                "kind": "intake",
                "observed_intake": label,
                "text": "Published start date window",
            }
        )
    )
    body = ManualReviewInput.model_validate(body.model_dump(mode="json"))
    preview = service.preview(chat, job_id, body)
    assert not preview["reviewed_intakes"][0]["matches_applicant_intention"]
    assert preview["draft"]["requirements"][0]["evidence_state"] == "uncertain"
    receipt = service.save(chat, job_id, save_input(body, preview))
    app = rt.applications.get(UUID(receipt["application_id"]))
    assert app.draft.target.intake == "September 2027"
    assert any("does not confirm" in gap for gap in app.draft.source_gaps)


def test_exact_typed_intake_only_supports_matching_requirements(tmp_path):
    _, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    body.findings.append(
        body.findings[0].model_copy(
            update={
                "kind": "intake",
                "observed_intake": "September 2027",
                "text": "September 2027 entry",
            }
        )
    )
    preview = service.preview(chat, job_id, body)
    assert preview["reviewed_intakes"][0]["matches_applicant_intention"]
    assert preview["draft"]["requirements"][0]["evidence_state"] == "supported"
    assert not preview["draft"]["requirements_complete"]


def retarget_job(service, job_id, url, hosts):
    with service.jobs.repository.transaction() as tx:
        job = service.jobs._load(tx, job_id)
        workflow = tx.load(job.chat_id, job.workflow_id)
        job.request.source_url = url
        workflow.request.source_url = url
        job.configuration.source_hosts = hosts
        tx.put_workflow(workflow, expected_revision=workflow.workflow_revision)
        service.jobs._put(tx, job)


@pytest.mark.parametrize("suffix", ["co.uk", "com.au", "org.nz", "github.io"])
def test_shared_country_suffix_does_not_authorize_another_institution(tmp_path, suffix):
    _, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    retarget_job(
        service,
        job_id,
        f"https://university.{suffix}/arts",
        [f"university.{suffix}", f"another.{suffix}"],
    )
    context = service.context(chat, job_id)
    assert context["allowed_source_hosts"] == [f"university.{suffix}"]
    body = request()
    body.findings[0].url = f"https://another.{suffix}/arts"
    with pytest.raises(PreparationWorkflowError) as raised:
        service.preview(chat, job_id, body)
    assert raised.value.code == "source_url_blocked"


def test_unlinked_known_catalogue_url_enforces_course_identity(tmp_path):
    from urllib.parse import urlsplit

    from study_abroad.infrastructure.sources.maintained_catalogue import entries

    _, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    item = next(item for item in entries() if item.kind == "programme")
    url = str(item.target.candidate_url)
    retarget_job(service, job_id, url + "#entry-requirements", [urlsplit(url).hostname])
    context = service.context(chat, job_id)
    assert context["target_identity_source"] == "catalogue_selection"
    assert context["target"]["programme"] == item.target.programme
    body = request()
    body.target.institution = item.target.institution
    body.target.programme = item.target.programme
    body.target.qualification = item.target.qualification
    body.findings[0].url = url
    preview = service.preview(chat, job_id, body)
    assert preview["draft"]["target"]["country"] == item.target.country
    body.target.programme = "Unrelated course"
    with pytest.raises(PreparationWorkflowError) as raised:
        service.preview(chat, job_id, body)
    assert raised.value.code == "scope_conflict"


def test_existing_profile_checklist_original_records_and_history_survive_review(tmp_path):
    from study_abroad.domain.profile import ApplicationProfileSnapshot, ProfileFields
    from study_abroad.domain.workflow import ConfirmedFact, Document

    rt, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    document = Document(
        filename="synthetic-original.pdf",
        relative_path="synthetic-original.pdf",
        sha256="a" * 64,
        size=1,
        kind="transcript",
        mode="local",
    )
    with service.jobs.repository.transaction() as tx:
        tx.put("document", document.document_id, document)
        state = tx.preparation(app_id)
        state.document_ids = [document.document_id]
        state.facts["education"] = ConfirmedFact(
            key="education", value="Synthetic school", version=1, confirmed_at=datetime.now(UTC)
        )
        state.profile_snapshot = ApplicationProfileSnapshot(
            profile_version=1,
            applied_at=datetime.now(UTC),
            documents=[],
            fields=ProfileFields(education="Synthetic school"),
        )
        tx.put("preparation", app_id, state, app_id)
        before = state.model_dump()
    body = request(app_id=app_id, provisional=True)
    preview = service.preview(chat, job_id, body)
    service.save(chat, job_id, save_input(body, preview))
    with service.jobs.repository.transaction(write=False) as tx:
        after = tx.preparation(app_id).model_dump()
        assert after.pop("history")[:-1] == before.pop("history")
        assert after == before
        assert tx.get("document", document.document_id, Document) == document
    assert rt.applications.get(app_id).version == 2


def test_existing_partial_core_identity_can_only_fill_blanks_with_durable_operator_record(tmp_path):
    rt, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    with service.jobs.repository.transaction() as tx:
        app = tx.application(app_id)
        draft = app.draft.model_copy(deep=True)
        draft.target.programme = None
        draft.target.qualification = None
        from study_abroad.infrastructure.persistence.models import ApplicationRow

        row = tx.session.get(ApplicationRow, app_id)
        row.current_draft = draft.model_dump(mode="json")
    body = request(app_id=app_id, provisional=True)
    preview = service.preview(chat, job_id, body)
    assert preview["filled_identity_fields"] == ["programme", "qualification"]
    assert rt.applications.get(app_id).draft.target.programme is None
    receipt = service.save(chat, job_id, save_input(body, preview))
    assert receipt["operator_target"]["programme"] == "Arts"
    assert receipt["filled_identity_fields"] == ["programme", "qualification"]
    assert receipt["target_identity_source"] == "saved_application"
    app = rt.applications.get(app_id)
    assert app.draft.target.programme == "Arts" and app.draft.target.qualification == "bachelor"
    assert app.draft.target.intake is None and app.application_id == app_id
    assert ManualSourceReviews(tmp_path).context(chat, job_id)["manual_reviews"][0] == receipt


def test_saved_target_can_be_provisional_while_original_request_specifies_intake(tmp_path):
    rt, chat, job_id, app_id = seed(
        tmp_path, saved=True, provisional=True, requested_intake="Fall 2027"
    )
    service = ManualSourceReviews(tmp_path)
    body = request(app_id=app_id, provisional=True)
    body.findings.append(
        body.findings[0].model_copy(
            update={
                "kind": "intake",
                "observed_intake": "Fall 2027",
                "applicability": "exact_programme_intake",
            }
        )
    )
    preview = service.preview(chat, job_id, body)
    receipt = service.save(chat, job_id, save_input(body, preview))
    assert rt.applications.get(app_id).draft.target.intake is None
    assert receipt["reviewed_intakes"][0]["applicant_intended_intake"] == "Fall 2027"
    assert receipt["reviewed_intakes"][0]["matches_applicant_intention"]


@pytest.mark.parametrize("correction", ["url", "history"])
def test_old_job_cannot_follow_a_corrected_application(tmp_path, correction):
    _, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    with service.jobs.repository.transaction() as tx:
        app = tx.application(app_id)
        state = tx.preparation(app_id)
        if correction == "url":
            app.draft.target.candidate_url = "https://example.edu/another-course"
        else:
            state.history.append({"kind": "target_correction", "at": datetime.now(UTC).isoformat()})
        tx.save_preparation(state, app.version, app.draft)
    with pytest.raises(PreparationWorkflowError) as failure:
        service.context(chat, job_id)
    assert failure.value.code == "scope_conflict"


def test_departmental_source_can_fill_only_the_catalogued_degree(tmp_path):
    _, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    url = "https://www.math.princeton.edu/graduate/admissions"
    retarget_job(
        service, job_id, url, ["www.math.princeton.edu", "gradschool.princeton.edu", "other.edu"]
    )
    with service.jobs.repository.transaction() as tx:
        app = tx.application(app_id)
        app.draft.target = app.draft.target.model_copy(
            update={
                "institution": "Princeton University",
                "programme": "Mathematics",
                "candidate_url": url,
                "qualification": None,
            }
        )
        tx.save_preparation(tx.preparation(app_id), app.version, app.draft)
    context = service.context(chat, job_id)
    assert context["target"]["qualification"] == "phd"
    assert set(context["allowed_source_hosts"]) == {
        "www.math.princeton.edu",
        "gradschool.princeton.edu",
    }
    body = request(app_id=app_id, provisional=True)
    body.expected_application_version = context["target_application_version"]
    body.target.institution = "Princeton University"
    body.target.programme = "Mathematics"
    body.target.qualification = Qualification.MASTER
    body.findings[0].url = url
    with pytest.raises(PreparationWorkflowError) as failure:
        service.preview(chat, job_id, body)
    assert failure.value.code == "scope_conflict"
    body.target.qualification = Qualification.PHD
    assert service.preview(chat, job_id, body)["draft"]["target"]["qualification"] == "phd"


def test_wrong_legacy_degree_has_no_review_affordance(tmp_path):
    from study_abroad.application.preparation_workflows import PreparationArtifact
    from study_abroad.infrastructure.sources.maintained_catalogue import entries

    _, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    item = next(
        i
        for i in entries()
        if i.kind == "programme" and i.target.institution == "Princeton University"
    )
    retarget_job(service, job_id, str(item.target.candidate_url), ["gradschool.princeton.edu"])
    with service.jobs.repository.transaction() as tx:
        job = service.jobs._load(tx, job_id)
        tx.put_artifact(
            PreparationArtifact(
                artifact_id=job.result_ref,
                workflow_id=job.workflow_id,
                chat_id=job.chat_id,
                request=job.request,
                request_revision=job.request_revision,
                workflow_revision=job.workflow_revision,
                preview={
                    "draft": tx.application(app_id).draft,
                    "provenance": {"mode": "live"},
                    "context": {"source_url": job.request.source_url, "provisional": True},
                },
            )
        )
        app = tx.application(app_id)
        app.draft.target = item.target.model_copy(update={"qualification": Qualification.MASTER})
        tx.save_preparation(tx.preparation(app_id), app.version, app.draft)
        assert not service.jobs._status(tx, service.jobs._load(tx, job_id))["data"][
            "manual_review_available"
        ]


def test_month_alias_does_not_duplicate_an_existing_preparation(tmp_path):
    _, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    draft = ApplicationDraft.model_validate(service.preview(chat, job_id, body)["draft"])
    draft.target.intake = "Sep 2027"
    with service.jobs.repository.transaction() as tx:
        tx.create_application(draft)
    with pytest.raises(PreparationWorkflowError) as failure:
        service.preview(chat, job_id, body)
    assert failure.value.code == "duplicate_application"
