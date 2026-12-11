import json
import sqlite3
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from sqlalchemy import event
from sqlalchemy.exc import OperationalError
from workflow_operation_fixtures import FIXTURES, register_original
from workflow_operation_fixtures import ready as ready
from workflow_operation_fixtures import service as service

from study_abroad.application.errors import ApplicationStorageError
from study_abroad.infrastructure.persistence.workflow import RecordNotFound, WorkflowConflict
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource


def test_search_details_and_scoped_requirements(service):
    programmes = service.search_programmes()
    scholarships = service.search_scholarships()
    assert len(programmes) == 4
    assert len(scholarships) == 3
    result = service.search_programmes({"country": "United Kingdom", "subject": "computer"})
    assert len(result) == 1
    programme = service.get_programme(result[0].opportunity_id)
    assert service.get_university(programme.university_id).name == programme.target.institution
    assert service.get_requirements(programme.opportunity_id).requirements
    assert not service.get_requirements(programme.opportunity_id).complete
    assert service.get_scholarship(scholarships[0].opportunity_id).scholarship.conditions
    assert all(
        r.evidence_state == "uncertain"
        for r in service.get_requirements(scholarships[0].opportunity_id).requirements
    )
    with pytest.raises(ValueError):
        service.get_requirements(programme.opportunity_id, "Wrong intake")
    with pytest.raises(ValueError):
        service.get_programme(scholarships[0].opportunity_id)
    with pytest.raises(RecordNotFound):
        service.get_university(uuid4())
    # Returned values cannot mutate the catalogue's later responses.
    programme.name = "mutated"
    assert service.get_programme(result[0].opportunity_id).name != "mutated"


def test_budget_retains_currency_cohort_and_unknowns(service):
    assert (
        service.search_programmes(
            {"country": "United Kingdom", "budget": {"amount": "39000", "currency": "GBP"}}
        )
        == []
    )
    result = service.search_programmes(
        {"country": "Singapore", "budget": {"amount": "1", "currency": "SGD"}}
    )
    assert len(result) == 1  # Historical amounts do not become a current price.
    assert any("cannot be compared" in unknown for unknown in result[0].unknowns)
    assert not service.search_programmes({"qualification": "master"})
    with pytest.raises(ValidationError):
        service.search_programmes({"unknown_filter": 1})
    with pytest.raises(ValueError):
        service.search_programmes({"budget": {"currency": "USD"}})


def test_favourites_and_comparison_are_independent_of_applications(service):
    programmes = service.search_programmes()
    ids = [item.opportunity_id for item in programmes[:2]]
    for identifier in ids:
        assert service.save_opportunity(identifier) == identifier
        service.save_opportunity(identifier)
    assert len(service.list_saved_opportunities()) == 2
    assert service.list_applications() == []
    comparison = service.compare_opportunities(ids)
    assert len(comparison.opportunities) == 2
    assert comparison.notes
    with pytest.raises(ValueError):
        service.compare_opportunities([ids[0], ids[0]])
    service.remove_saved_opportunity(ids[0])
    service.remove_saved_opportunity(ids[0])
    assert len(service.list_saved_opportunities()) == 1


def test_inspect_save_reopen_status_and_missing_intake(service):
    programme = service.search_programmes({"country": "Australia"})[0]
    result = service.inspect_programme(str(programme.target.candidate_url))
    assert result.kind == "clarification"
    draft = service.inspect_programme(
        str(programme.target.candidate_url), allow_provisional=True
    ).data.draft
    assert draft.target.intake is None
    assert service.list_applications() == []
    unestablished = service.inspect_programme(str(programme.target.candidate_url), "2027")
    assert unestablished.kind == "preview"
    assert unestablished.data.context.provisional
    assert unestablished.data.context.requested_intake == "2027"
    application_id = service.save_application(draft)
    assert service.save_application(draft) == application_id
    assert service.get_application(application_id).draft == draft
    assert service.get_application_status(application_id).blockers
    assert not service.check_application_readiness(application_id).ready_for_review
    assert service.create_submission_handoff(application_id).verified_submitted is False
    package = service.prepare_submission_review(application_id)
    with pytest.raises(WorkflowConflict, match="readiness"):
        service.approve_submission(package.package_id, package.package_version)


def test_documents_need_own_attachment_and_scoped_confirmation(ready):
    service, application_id, _ = ready
    document = register_original(service)
    version = service.get_application(application_id).version
    service.attach_document(application_id, document.document_id, expected_version=version)
    assert service.get_application(application_id).version == version + 1
    with pytest.raises(WorkflowConflict):
        service.attach_document(application_id, document.document_id, expected_version=version)
    other = service.get_application(application_id).draft.model_copy(deep=True)
    # A new fixture draft has fresh owned IDs, preventing shared child rows.
    other.draft_id = uuid4()
    other.target.target_id = uuid4()
    other.next_action.action_id = uuid4()
    old_to_new = {item.evidence_id: uuid4() for item in other.evidence}
    for item in other.evidence:
        item.evidence_id = old_to_new[item.evidence_id]
    for item in other.requirements:
        item.requirement_id = uuid4()
        item.evidence_ids = [old_to_new[i] for i in item.evidence_ids]
    second = service.save_application(other)
    with pytest.raises(ValueError, match="must be attached"):
        service.confirm_applicant_facts(
            second,
            {
                "facts": [
                    {
                        "key": "grade",
                        "value": "test",
                        "applicant_confirmed": True,
                        "document_id": str(document.document_id),
                    }
                ]
            },
        )


def test_manual_fact_does_not_replace_required_original(ready):
    service, application_id, directory = ready
    source = directory / "synthetic.json"
    data = json.loads(source.read_text())
    data["requirements"][0].update(fulfilment="document", document_kind="transcript")
    source.write_text(json.dumps(data))
    service.source_adapter = FixtureProgrammeSource(directory)
    service.refresh_requirements(application_id)
    requirement = service.get_application(application_id).draft.requirements[0]
    service.confirm_applicant_facts(
        application_id,
        {
            "requirements": [
                {
                    "requirement_id": str(requirement.requirement_id),
                    "fact_keys": ["current_qualification"],
                    "applicant_confirmed_suitable": True,
                }
            ]
        },
    )
    assert any(
        "Required original is missing" in blocker
        for blocker in service.check_application_readiness(application_id).blockers
    )


def test_conflicting_facts_are_durable_and_block_answers(ready):
    service, application_id, _ = ready
    state = service.confirm_applicant_facts(
        application_id,
        {
            "facts": [
                {
                    "key": "current_qualification",
                    "value": "Different qualification",
                    "applicant_confirmed": True,
                }
            ]
        },
    )
    assert state.facts["current_qualification"].value == "Synthetic Bachelor"
    assert state.conflicts
    with pytest.raises(WorkflowConflict):
        service.prepare_administrative_answers(application_id)
    state = service.confirm_applicant_facts(
        application_id,
        {
            "facts": [
                {
                    "key": "current_qualification",
                    "value": "Different qualification",
                    "applicant_confirmed": True,
                    "replace_existing": True,
                }
            ]
        },
    )
    assert not state.conflicts
    assert state.history
    assert not service.check_application_readiness(application_id).ready_for_review


def test_no_personal_writing_generated_and_unconfirmed_fact_is_rejected(ready):
    service, application_id, _ = ready
    with pytest.raises(ValidationError):
        service.confirm_applicant_facts(
            application_id,
            {
                "facts": [
                    {
                        "key": "legal_name",
                        "value": "test",
                        "applicant_confirmed": False,
                    }
                ]
            },
        )
    service.confirm_applicant_facts(
        application_id,
        {
            "facts": [
                {
                    "key": "personal_statement",
                    "value": "Applicant original only",
                    "applicant_confirmed": True,
                }
            ]
        },
    )
    answers = service.prepare_administrative_answers(application_id)
    assert [answer.field for answer in answers] == ["current_qualification"]


def test_noop_refresh_keeps_version(ready):
    service, application_id, _ = ready
    version = service.get_application(application_id).version
    assert service.refresh_requirements(application_id).version == version


def test_failed_commit_does_not_report_favourite_saved(service):
    opportunity = service.search_programmes()[0]

    def fail_commit(connection):
        raise OperationalError("COMMIT", {}, sqlite3.OperationalError("controlled disk full"))

    event.listen(service.records.engine, "commit", fail_commit)
    try:
        with pytest.raises(ApplicationStorageError):
            service.save_opportunity(opportunity.opportunity_id)
    finally:
        event.remove(service.records.engine, "commit", fail_commit)
    assert service.list_saved_opportunities() == []


def test_workspace_paths_and_file_limits_are_enforced(service, tmp_path):
    outside = tmp_path / "outside.pdf"
    outside.write_bytes(b"synthetic")
    with pytest.raises(ValueError, match="outside"):
        service.register_document(outside, kind="identity", mode="fixture")
    service.documents.inbox.mkdir(parents=True)
    link = service.documents.inbox / "linked.pdf"
    link.symlink_to(outside)
    with pytest.raises(ValueError, match="Symlink"):
        service.register_document(link, kind="identity", mode="fixture")
    unsupported = service.documents.inbox / "file.exe"
    unsupported.write_bytes(b"synthetic")
    with pytest.raises(ValueError):
        service.register_document(unsupported, kind="other", mode="fixture")


def test_migrations_match_metadata_and_preserve_previous_draft(tmp_path, draft):
    from study_abroad.application.preparation import get_application, save_application
    from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
    from study_abroad.infrastructure.persistence.database import create_sqlite_engine

    path = tmp_path / "previous.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "head")
    engine = create_sqlite_engine(path)
    try:
        repository = SQLiteApplicationRepository(engine)
        identifier = save_application(draft, repository=repository)
        assert get_application(identifier, repository=repository).draft == draft
    finally:
        engine.dispose()
    command.check(config)


def test_favourites_and_application_reopen_in_new_process(service, tmp_path):
    opportunity = service.search_programmes()[0]
    service.save_opportunity(opportunity.opportunity_id)
    draft = service.inspect_programme(
        str(opportunity.target.candidate_url),
        intake=opportunity.target.intake,
        allow_provisional=opportunity.target.intake is None,
    ).data.draft
    application_id = service.save_application(draft)
    workspace = service.documents.workspace
    script = """
import json, sys
from pathlib import Path
from study_abroad.application.runtime import open_workflow
with open_workflow(Path(sys.argv[1]), Path(sys.argv[2])) as service:
    bookmarks = [str(o.opportunity_id) for o in service.list_saved_opportunities()]
    applications = [str(a.application_id) for a in service.list_applications()]
    print(json.dumps({"bookmarks": bookmarks, "applications": applications}))
"""
    result = subprocess.run(
        [sys.executable, "-c", script, str(workspace), str(FIXTURES)],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert result.returncode == 0, result.stderr
    restored = json.loads(result.stdout)
    assert str(opportunity.opportunity_id) in restored["bookmarks"]
    assert str(application_id) in restored["applications"]


def test_scholarship_target_is_saved_as_a_distinct_record(service):
    scholarship = service.search_scholarships()[0]
    draft = service.inspect_programme(
        str(scholarship.target.candidate_url),
        intake=scholarship.target.intake,
        allow_provisional=scholarship.target.intake is None,
    ).data.draft
    admission_id = service.save_application(draft)
    data = draft.model_dump()
    data.update(
        draft_id=uuid4(),
        application_kind="scholarship",
        scholarship_target_id=scholarship.opportunity_id,
    )
    data["target"]["target_id"] = uuid4()
    data["next_action"]["action_id"] = uuid4()
    old_to_new = {item.evidence_id: uuid4() for item in draft.evidence}
    for item in data["evidence"]:
        item["evidence_id"] = old_to_new[item["evidence_id"]]
    for item in data["requirements"]:
        item["requirement_id"] = uuid4()
        item["evidence_ids"] = [old_to_new[i] for i in item["evidence_ids"]]
    for item in [*data["fees"], *data["scholarships"]]:
        item["evidence_ids"] = [old_to_new[i] for i in item["evidence_ids"]]
    funding_id = service.save_application(service.preview_preparation(data))
    assert funding_id != admission_id
    assert service.get_application(funding_id).draft.application_kind == "scholarship"
    package = service.prepare_submission_review(funding_id)
    assert package.destination == "Unknown scholarship application destination"
    assert any("scholarship" in b for b in package.readiness.blockers)
    with pytest.raises(WorkflowConflict, match="target"):
        service.refresh_requirements(funding_id)


def test_cli_exposes_named_workflows_and_reopens_bookmark(tmp_path):
    workspace = tmp_path / "cli-workspace"
    base = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "workflow",
    ]
    common = ["--workspace", str(workspace), "--fixtures", str(FIXTURES)]
    search = subprocess.run(
        [*base, "search_programmes", *common], capture_output=True, text=True, timeout=15
    )
    assert search.returncode == 0, search.stderr
    opportunity_id = json.loads(search.stdout)[0]["opportunity_id"]
    arguments = tmp_path / "arguments.json"
    arguments.write_text(json.dumps({"opportunity_id": opportunity_id}))
    saved = subprocess.run(
        [*base, "save_opportunity", *common, "--input-file", str(arguments)],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert saved.returncode == 0, saved.stderr
    reopened = subprocess.run(
        [*base, "list_saved_opportunities", *common], capture_output=True, text=True, timeout=15
    )
    assert reopened.returncode == 0, reopened.stderr
    assert json.loads(reopened.stdout)[0]["opportunity_id"] == opportunity_id
    arguments.write_text(json.dumps({"not_an_argument": "rejected"}))
    bad = subprocess.run(
        [*base, "save_opportunity", *common, "--input-file", str(arguments)],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert bad.returncode == 2
    assert bad.stdout == ""


def test_fact_provenance_change_requires_explicit_replacement(ready):
    service, application_id, _ = ready
    first = register_original(service, name="first.pdf")
    second = register_original(service, name="second.pdf")
    for original in (first, second):
        service.attach_document(application_id, original.document_id)
    base = {"key": "grade", "value": "Synthetic grade", "applicant_confirmed": True}
    service.confirm_applicant_facts(
        application_id, {"facts": [{**base, "document_id": str(first.document_id)}]}
    )
    state = service.confirm_applicant_facts(
        application_id, {"facts": [{**base, "document_id": str(second.document_id)}]}
    )
    assert state.facts["grade"].document_id == first.document_id
    assert "grade" in state.conflicts
    state = service.confirm_applicant_facts(
        application_id,
        {"facts": [{**base, "document_id": str(second.document_id), "replace_existing": True}]},
    )
    assert state.facts["grade"].document_id == second.document_id
    assert "grade" not in state.conflicts


def test_specific_intake_filter_does_not_claim_unknown_intake_matches(service):
    assert service.search_programmes({"country": "Australia", "intake": "2027"}) == []
    assert service.search_programmes({"country": "Australia"})[0].target.intake is None


def test_registration_rejects_oversize_invalid_metadata_and_original_symlinks(service, tmp_path):
    inbox = service.documents.inbox
    inbox.mkdir(parents=True)
    path = inbox / "oversize.pdf"
    with path.open("wb") as stream:
        stream.truncate(20 * 1024 * 1024 + 1)
    with pytest.raises(ValueError, match="20 MiB"):
        service.register_document(path, kind="transcript", mode="fixture")
    path.write_bytes(b"synthetic")
    with pytest.raises(ValidationError):
        service.register_document(path, kind="invalid kind", mode="fixture")
    with pytest.raises(ValidationError):
        service.register_document(path, kind="transcript", mode="invalid mode")
    assert not service.documents.originals.exists()
    outside = tmp_path / "outside-originals"
    outside.mkdir()
    service.documents.originals.symlink_to(outside)
    with pytest.raises(ValueError, match="Symlink"):
        service.register_document(path, kind="transcript", mode="fixture")
    assert list(outside.iterdir()) == []
