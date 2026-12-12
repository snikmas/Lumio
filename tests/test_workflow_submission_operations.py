import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import uuid4

import pytest
from workflow_operation_fixtures import ready as ready
from workflow_operation_fixtures import register_original
from workflow_operation_fixtures import service as service

from study_abroad.domain.models import EvidenceState, PreparationState
from study_abroad.domain.workflow import ReviewPackage
from study_abroad.infrastructure.persistence.models import WorkflowRecordRow
from study_abroad.infrastructure.persistence.workflow import WorkflowConflict
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource
from study_abroad.infrastructure.submissions import FixtureSubmissionAdapter


def test_refresh_preserves_old_requirements_and_invalidates_approval(ready):
    service, application_id, directory = ready
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    path = directory / "synthetic.json"
    data = json.loads(path.read_text())
    data["requirements"][0]["text"] = "Changed qualification rule"
    data["evidence"][0]["source_version"] = "changed-fixture-v2"
    path.write_text(json.dumps(data))
    service.source_adapter = FixtureProgrammeSource(directory)
    previous = service.get_application(application_id)
    refreshed = service.refresh_requirements(application_id, expected_version=previous.version)
    assert refreshed.version == previous.version + 1
    assert refreshed.draft.requirements[0].text == "Changed qualification rule"
    assert service.save_application(refreshed.draft) == application_id
    with service.records.transaction() as tx:
        history = tx.preparation(application_id).history
    assert history[-1]["previous_draft"]["requirements"][0]["text"] != "Changed qualification rule"
    with pytest.raises(WorkflowConflict, match="changed"):
        service.submit_application(package.package_id, approval.approval_id)


@pytest.mark.parametrize(
    "outcome,expected",
    [
        ("success", "simulated_success"),
        ("rejection", "failed"),
        ("timeout", "outcome_unknown"),
        ("handoff", "human_handoff"),
    ],
)
def test_review_approve_submit_and_replay_have_distinct_outcomes(ready, outcome, expected):
    service, application_id, _ = ready
    adapter = FixtureSubmissionAdapter(outcome)
    service.submissions = adapter
    assert service.check_application_readiness(application_id).ready_for_review
    package = service.prepare_submission_review(application_id)
    assert package.answers and package.draft.evidence and package.human_steps
    approval = service.approve_submission(package.package_id, package.package_version)
    result = service.submit_application(package.package_id, approval.approval_id)
    assert result.state == expected
    assert service.submit_application(package.package_id, approval.approval_id) == result
    assert adapter.calls == 1
    status = service.get_submission_status(application_id)
    assert status.state == expected
    assert not status.verified_live_submission
    if expected == "simulated_success":
        assert result.receipt.startswith("fixture-receipt:")
    if expected == "outcome_unknown":
        another = service.prepare_submission_review(application_id)
        other_approval = service.approve_submission(another.package_id, another.package_version)
        with pytest.raises(WorkflowConflict, match="Reconcile"):
            service.submit_application(another.package_id, other_approval.approval_id)
        assert adapter.calls == 1


def test_exact_version_actor_revocation_expiry_and_deadline(ready):
    service, application_id, _ = ready
    deadline = service.clock() + timedelta(hours=1)
    package = service.prepare_submission_review(application_id, deadline=deadline)
    with pytest.raises(WorkflowConflict, match="exact"):
        service.approve_submission(package.package_id, package.package_version + 1)
    approval = service.approve_submission(package.package_id, package.package_version)
    assert approval.expires_at == deadline
    service.actor = "another-client-applicant"
    with pytest.raises(WorkflowConflict):
        service.submit_application(package.package_id, approval.approval_id)
    service.actor = "local-applicant"
    service.revoke_submission_approval(approval.approval_id)
    with pytest.raises(WorkflowConflict):
        service.submit_application(package.package_id, approval.approval_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    service.clock = lambda: deadline
    with pytest.raises(WorkflowConflict, match="deadline"):
        service.submit_application(package.package_id, approval.approval_id)
    assert service.submissions.calls == 0


def test_stale_source_checks_and_changed_file_block_dispatch(ready):
    service, application_id, _ = ready
    document = register_original(service)
    service.attach_document(application_id, document.document_id)
    service.prepare_administrative_answers(application_id)
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    original = service.documents.workspace / document.relative_path
    original.write_bytes(b"replaced original")
    with pytest.raises(WorkflowConflict, match="readiness"):
        service.submit_application(package.package_id, approval.approval_id)
    assert service.submissions.calls == 0
    service.clock = lambda: datetime(2026, 12, 1, tzinfo=UTC)
    assert any(
        "stale" in blocker
        for blocker in service.check_application_readiness(application_id).blockers
    )


def test_local_real_document_is_never_dispatched_to_simulation(ready):
    service, application_id, _ = ready
    document = register_original(service, mode="local")
    service.attach_document(application_id, document.document_id)
    service.prepare_administrative_answers(application_id)
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    with pytest.raises(WorkflowConflict, match="synthetic"):
        service.submit_application(package.package_id, approval.approval_id)
    assert service.submissions.calls == 0


def test_legacy_review_package_without_source_gaps_remains_approvable(ready):
    service, application_id, _ = ready
    package = service.prepare_submission_review(application_id)
    payload = package.model_dump(mode="json", exclude={"digest"})
    payload["draft"].pop("source_gaps")
    payload["digest"] = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    with service.records.transaction() as tx:
        row = tx.session.get(WorkflowRecordRow, ("package", package.package_id))
        row.payload = payload
    approval = service.approve_submission(package.package_id, package.package_version)
    assert approval.package_digest == payload["digest"]


@pytest.mark.parametrize("change", ["answer", "source_gap"])
def test_package_integrity_is_rechecked(ready, change):
    service, application_id, _ = ready
    package = service.prepare_submission_review(application_id)
    with service.records.transaction() as tx:
        stored = tx.get("package", package.package_id, ReviewPackage)
        if change == "answer":
            stored.answers[0].value = "tampered"
        else:
            stored.draft.source_gaps.append("A new research gap was added after review.")
        tx.put("package", stored.package_id, stored, application_id)
    with pytest.raises(WorkflowConflict, match="integrity"):
        service.approve_submission(package.package_id, package.package_version)


def test_concurrent_dispatch_claim_has_one_adapter_call(ready):
    service, application_id, _ = ready
    entered, release = Event(), Event()

    class SlowAdapter(FixtureSubmissionAdapter):
        def submit(self, package, operation_id):
            entered.set()
            assert release.wait(5)
            return super().submit(package, operation_id)

    service.submissions = SlowAdapter("success")
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    with ThreadPoolExecutor(max_workers=1) as executor:
        first = executor.submit(
            service.submit_application, package.package_id, approval.approval_id
        )
        try:
            assert entered.wait(5)
            second = service.submit_application(package.package_id, approval.approval_id)
            assert second.state == "dispatching"
            assert service.get_submission_status(application_id).state == "outcome_unknown"
        finally:
            release.set()
        assert first.result(timeout=5).state == "simulated_success"
    assert service.submissions.calls == 1


def test_crash_after_intent_does_not_redispatch(ready):
    service, application_id, _ = ready

    class CrashAdapter(FixtureSubmissionAdapter):
        def submit(self, package, operation_id):
            self.calls += 1
            raise KeyboardInterrupt("Controlled process-crash boundary")

    service.submissions = CrashAdapter()
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    with pytest.raises(KeyboardInterrupt):
        service.submit_application(package.package_id, approval.approval_id)
    assert service.get_submission_status(application_id).state == "outcome_unknown"
    assert (
        service.submit_application(package.package_id, approval.approval_id).state == "dispatching"
    )
    assert service.submissions.calls == 1


def test_approval_expiry_and_wrong_replay_approval_are_rejected(ready):
    service, application_id, _ = ready
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    now = service.clock()
    service.clock = lambda: now + timedelta(hours=24)
    with pytest.raises(WorkflowConflict, match="expired"):
        service.submit_application(package.package_id, approval.approval_id)
    service.clock = lambda: now
    service.submit_application(package.package_id, approval.approval_id)
    with pytest.raises(WorkflowConflict, match="original approval"):
        service.submit_application(package.package_id, uuid4())
    with pytest.raises(ValueError, match="integer"):
        service.approve_submission(package.package_id, True)


def test_unverified_live_adapter_cannot_dispatch(ready):
    service, application_id, _ = ready
    service.submissions.mode = "live"
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    with pytest.raises(WorkflowConflict, match="live route"):
        service.submit_application(package.package_id, approval.approval_id)
    assert service.submissions.calls == 0


@pytest.mark.parametrize("outcome", ["success", "timeout"])
@pytest.mark.parametrize("later_change", ["stale", "deadline", "missing_original"])
def test_replay_reads_recorded_outcome_without_rechecking_old_dispatch(
    ready, outcome, later_change
):
    service, application_id, _ = ready
    service.submissions = FixtureSubmissionAdapter(outcome)
    document = register_original(service)
    service.attach_document(application_id, document.document_id)
    service.prepare_administrative_answers(application_id)
    now = service.clock()
    package = service.prepare_submission_review(application_id, deadline=now + timedelta(hours=1))
    approval = service.approve_submission(package.package_id, package.package_version)
    result = service.submit_application(package.package_id, approval.approval_id)
    if later_change == "stale":
        service.clock = lambda: now + timedelta(days=8)
    elif later_change == "deadline":
        service.clock = lambda: now + timedelta(hours=2)
    else:
        (service.documents.workspace / document.relative_path).unlink()
    assert service.submit_application(package.package_id, approval.approval_id) == result
    assert service.submissions.calls == 1


def test_readiness_and_status_do_not_claim_sqlite_write_reservation(ready):
    service, application_id, _ = ready
    # A RESERVED lock allows consistent readers but rejects a second writer.
    with service.records.engine.execution_options(sqlite_immediate=True).begin():
        assert service.check_application_readiness(application_id).ready_for_review
        assert service.get_application_status(application_id).application_id == application_id
        assert service.get_submission_status(application_id).state == "not_submitted"


@pytest.mark.parametrize(
    "state,message",
    [
        ("unassessed", "unassessed"),
        ("not_applicable", "not applicable"),
    ],
)
def test_scholarship_readiness_requires_positive_applicability(service, state, message):
    opportunity = service.search_scholarships()[0]
    draft = service.inspect_programme(
        str(opportunity.target.candidate_url),
        intake=opportunity.target.intake,
        allow_provisional=opportunity.target.intake is None,
    ).data.draft
    draft.application_kind = "scholarship"
    draft.scholarship_target_id = opportunity.opportunity_id
    selected = next(s for s in draft.scholarships if s.scholarship_id == opportunity.opportunity_id)
    selected.consideration_state = state
    application_id = service.save_application(draft)
    blockers = service.check_application_readiness(application_id).blockers
    assert any(message in blocker for blocker in blockers)


def test_wrong_package_approval_and_nonowner_revocation_are_rejected(ready):
    service, application_id, _ = ready
    first = service.prepare_submission_review(application_id)
    second = service.prepare_submission_review(application_id)
    approval = service.approve_submission(first.package_id, first.package_version)
    with pytest.raises(WorkflowConflict, match="does not match"):
        service.submit_application(second.package_id, approval.approval_id)
    service.actor = "different-client-actor"
    with pytest.raises(WorkflowConflict):
        service.revoke_submission_approval(approval.approval_id)
    assert service.submissions.calls == 0


def test_readiness_requests_source_review_before_applicant_fulfilment(service, draft):
    draft.preparation_state = PreparationState.NEEDS_EVIDENCE_REVIEW
    uncertain, supported = draft.requirements[:2]
    uncertain.evidence_state = EvidenceState.UNCERTAIN
    uncertain.text = "Complete the dissertation after enrolment."
    supported.evidence_state = EvidenceState.SUPPORTED
    application_id = service.save_application(draft)
    readiness = service.check_application_readiness(application_id)
    assert not readiness.ready_for_review
    assert f"Requirement evidence needs review: {uncertain.text}" in readiness.blockers
    assert f"Applicant fulfilment is unconfirmed: {uncertain.text}" not in readiness.blockers
    assert f"Applicant fulfilment is unconfirmed: {supported.text}" in readiness.blockers


def test_adapter_programming_failure_retains_unknown_outcome_and_redacted_location(ready, caplog):
    service, application_id, _ = ready

    class BrokenAdapter(FixtureSubmissionAdapter):
        def submit(self, package, submission_id):
            raise TypeError("SYNTHETIC-PRIVATE-DOCUMENT")

    service.submissions = BrokenAdapter()
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    result = service.submit_application(package.package_id, approval.approval_id)
    assert result.state == "outcome_unknown"
    assert "submission_adapter" in caplog.text
    assert "TypeError" in caplog.text
    assert "submit:" in caplog.text
    assert "SYNTHETIC-PRIVATE-DOCUMENT" not in caplog.text
    assert "SYNTHETIC-PRIVATE-DOCUMENT" not in result.detail


def test_serialized_legacy_scholarships_keep_package_digest_and_new_terms_are_bound(ready):
    from study_abroad.application.workflow_policy import package_digest
    from study_abroad.domain.models import ScholarshipOpportunity

    service, application_id, _ = ready
    package = service.prepare_submission_review(application_id)
    package.draft.scholarships = [
        ScholarshipOpportunity.model_validate(
            {
                "name": "Synthetic legacy award",
                "qualification": "master",
                "benefits": [{"description": "Synthetic benefit", "period": "programme"}],
                "conditions": ["Synthetic condition"],
                "application_method": "Synthetic handoff",
                "consideration_state": "unassessed",
                "note": "Synthetic hash regression only",
                "applicable_scope": "Synthetic scope",
                "evidence_state": "supported",
                "evidence_ids": [package.draft.evidence[0].evidence_id],
            }
        )
    ]
    payload = package.model_dump(mode="json", exclude={"digest"})
    payload["draft"].pop("source_gaps", None)
    for award in payload["draft"]["scholarships"]:
        for key in ("award_key", "applicant_category", "funding_restrictions", "dependency"):
            award.pop(key, None)
    payload["digest"] = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    with service.records.transaction() as tx:
        row = tx.session.get(WorkflowRecordRow, ("package", package.package_id))
        row.payload = payload
    restored = ReviewPackage.model_validate_json(json.dumps(payload))
    assert package_digest(restored) == payload["digest"]
    approval = service.approve_submission(package.package_id, package.package_version)
    assert approval.package_digest == payload["digest"]
    assert restored.draft.scholarships
    restored.draft.scholarships[0].award_key = "Synthetic changed award identity"
    assert package_digest(restored) != payload["digest"]
