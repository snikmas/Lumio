"""Persisted application projections with an isolated, synthetic PhD source."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.document_library import DocumentLibrary
from study_abroad.application.funding_preparation import CDE_AWARD_ID, FundingPreparationService
from study_abroad.application.research_jobs import ResearchJobs
from study_abroad.application.target_resolution import independently_owned_draft
from study_abroad.domain.models import (
    FeeEstimate,
    Qualification,
    ScholarshipOpportunity,
    SourceEvidence,
)


@pytest.fixture
def phd_source(tmp_path, draft):
    draft.target.programme = "Synthetic PhD Mathematics"
    draft.target.qualification = Qualification.PHD
    draft.target.candidate_url = type(draft.target.candidate_url)(
        "https://example.invalid/math-phd"
    )
    scope = "Synthetic mathematics PhD, September 2027"
    for detail in [*draft.evidence, *draft.requirements]:
        detail.applicable_scope = scope
    for evidence in draft.evidence:
        evidence.checked_at = evidence.checked_at.astimezone(UTC)
    cited = SourceEvidence(
        url="https://example.invalid/conditional-maths-funding",
        excerpt="A stipend may be included in the offer when progression conditions apply.",
        checked_at=datetime(2026, 11, 19, 8, tzinfo=UTC),
        applicable_scope=scope,
        source_version="fixture-v1",
        mode="fixture",
    )
    draft.evidence.append(cited)
    draft.fees.append(
        FeeEstimate(
            description="Application fee",
            money={"amount": 90, "currency": "USD"},
            period="once",
            student_category="International applicants",
            applicable_scope=scope,
            evidence_ids=[draft.evidence[0].evidence_id],
            evidence_state="supported",
            note="Synthetic application fee.",
        )
    )
    draft.scholarships.append(
        ScholarshipOpportunity(
            name="Synthetic Doctoral Stipend",
            qualification="phd",
            benefits=[
                {
                    "description": "Annual stipend",
                    "money": {"currency": "USD"},
                    "period": "academic_year",
                }
            ],
            conditions=["Subject to satisfactory academic progression"],
            application_method="Review the individual offer letter for the funded years.",
            consideration_state="needs_review",
            note="Amount to be confirmed in the offer.",
            applicable_scope=scope,
            evidence_ids=[cited.evidence_id],
            evidence_state="supported",
        )
    )
    path = tmp_path / "sources"
    path.mkdir()
    (path / "math-phd.json").write_text(draft.model_dump_json(), encoding="utf-8")
    return path, draft


def workspace_at(path, sources):
    return BrowserWorkspace(
        create_chat_runtime(workspace=path, provider="fixture", fixtures=sources)
    )


def upload(workspace, filename, kind="other"):
    receipt = workspace.register_upload(
        str(uuid4()), b"%PDF-1.4 synthetic original", filename, kind
    )
    assert receipt["ok"]
    return receipt["data"]


def test_named_scholarship_projection_and_attachment_identity_survive_reopen(tmp_path, phd_source):
    sources, draft = phd_source
    path = tmp_path / "workspace"
    workspace = workspace_at(path, sources)
    with workspace.workflow(initialize=True) as service:
        admission_id = service.save_application(draft)
        award = draft.scholarships[0]
        funding = independently_owned_draft(
            draft.model_copy(
                update={
                    "application_kind": "scholarship",
                    "scholarship_target_id": award.scholarship_id,
                }
            )
        )
        funding_id = service.save_application(funding)
    assert admission_id != funding_id
    original = upload(workspace, "scan-001.pdf")
    unaliased = upload(workspace, "unaliased.pdf")
    library = DocumentLibrary(workspace)
    assert library.rename(
        UUID(original["document_id"]),
        str(uuid4()),
        "Math research proposal.pdf",
        original["metadata_version"],
    )["ok"]
    assert (
        workspace.attach_document(
            funding_id, UUID(original["document_id"]), 1, original["version"]
        )["document_id"]
        == original["document_id"]
    )
    workspace.attach_document(funding_id, UUID(unaliased["document_id"]), 2, unaliased["version"])
    chat = workspace.chat.create()["session_id"]
    workspace.chat.select(chat, str(funding_id))

    reopened = workspace_at(path, sources)
    plan = {item["application_id"]: item for item in reopened.application_plan()}
    assert (
        plan[str(admission_id)]["target"]["programme"]
        == plan[str(funding_id)]["target"]["programme"]
    )
    assert plan[str(admission_id)]["target"]["intake"] == plan[str(funding_id)]["target"]["intake"]
    assert plan[str(admission_id)]["application_kind"] == "admission"
    assert plan[str(admission_id)]["scholarship_name"] is None
    assert plan[str(funding_id)]["application_kind"] == "scholarship"
    assert plan[str(funding_id)]["scholarship_name"] == award.name
    assert reopened.chat.view(chat)["selected_application_id"] == str(funding_id)
    assert reopened.application_detail(str(admission_id))["documents"] == []
    docs = {
        item["document_id"]: item
        for item in reopened.application_detail(str(funding_id))["documents"]
    }
    assert (
        docs[original["document_id"]]["display_name"],
        docs[original["document_id"]]["version"],
    ) == (
        "Math research proposal.pdf",
        original["version"],
    )
    assert docs[original["document_id"]]["filename"] == "scan-001.pdf"
    assert docs[unaliased["document_id"]]["display_name"] == "unaliased.pdf"


def test_profile_link_conflict_keeps_first_original_and_other_tab_edit(tmp_path, phd_source):
    sources, _ = phd_source
    path = tmp_path / "workspace"
    first, second = (workspace_at(path, sources) for _ in range(2))
    start = first.profile.get()["version"]
    original = upload(first, "synthetic-profile.pdf")
    document_id = UUID(original["document_id"])
    updated = second.profile.save({"education": "Synthetic second-tab edit"}, start)
    with pytest.raises(ChatError) as caught:
        first.profile.attach(document_id, original["version"], start)
    assert caught.value.code == "profile_conflict"
    first.profile.attach(document_id, original["version"], updated["version"])

    reopened = workspace_at(path, sources)
    assert reopened.profile.get()["fields"]["education"] == "Synthetic second-tab edit"
    documents = reopened.profile.get()["documents"]
    assert [(doc["document_id"], doc["version"]) for doc in documents] == [
        (original["document_id"], original["version"])
    ]
    assert [doc["document_id"] for doc in reopened.document_list()] == [original["document_id"]]


def test_funding_only_original_keeps_ordinary_document_associations_unchanged(tmp_path, phd_source):
    sources, _ = phd_source
    path = tmp_path / "workspace"
    workspace = workspace_at(path, sources)

    def now():
        return datetime(2026, 11, 18, 12, tzinfo=UTC)

    funding = FundingPreparationService(workspace, DiscoveryService(workspace, clock=now))
    original = upload(workspace, "synthetic-funding.pdf", "transcript")
    record = funding.start(CDE_AWARD_ID)
    requirement = next(
        item
        for item in record.snapshot.catalogue.requirements
        if item.document_kind == "transcript"
    )
    funding.link_document(
        CDE_AWARD_ID,
        requirement.requirement_id,
        UUID(original["document_id"]),
        funding_preparation_id=record.funding_preparation_id,
        expected_revision=record.revision,
        expected_document_version=original["version"],
    )

    reopened = workspace_at(path, sources)
    reopened_funding = FundingPreparationService(reopened, DiscoveryService(reopened, clock=now))
    (link,) = reopened_funding.read(CDE_AWARD_ID)["record"].document_links
    (document,) = reopened.document_list()
    assert (str(link.document_id), link.document_version) == (
        document["document_id"],
        document["version"],
    )
    assert not document["application_ids"] and not document["profile_associated"]


def test_fixture_worker_retains_fees_and_funding_sources_in_saved_application(tmp_path, phd_source):
    sources, draft = phd_source
    path = tmp_path / "workspace"
    workspace = workspace_at(path, sources)
    runtime = workspace.chat
    chat = runtime.create()["session_id"]
    queued = runtime.research_job_control(
        chat,
        {
            "action": "enqueue",
            "request": {
                "source_url": str(draft.target.candidate_url),
                "intake": draft.target.intake,
            },
        },
        action_id=str(uuid4()),
        expected_context=runtime.view(chat)["context_revision"],
    )["data"]
    assert queued["state"] == "queued"
    assert ResearchJobs(path).run_once()["data"]["state"] == "completed"
    job = {"job_id": queued["job_id"]}
    ready = runtime.research_job_control(chat, {"action": "show", **job})["data"]
    preview = ready["preview"]["draft"]
    assert preview["fees"][0]["money"] == {"amount": "90", "currency": "USD"}
    (award,) = preview["scholarships"]
    assert award["benefits"][0]["money"] == {"amount": None, "currency": "USD"}
    assert "individual offer letter" in award["application_method"]
    (funding_id,) = award["evidence_ids"]
    assert not any(
        funding_id in requirement["evidence_ids"] for requirement in preview["requirements"]
    )
    assert (
        next(item for item in preview["evidence"] if item["evidence_id"] == funding_id)["mode"]
        == "fixture"
    )
    assert workspace.application_list() == []

    receipt = runtime.research_job_control(
        chat,
        {
            "action": "save",
            **job,
            "expected_attempt": ready["attempts"],
            "workflow_revision": ready["workflow_revision"],
            "result_ref": ready["result_ref"],
        },
        action_id=str(uuid4()),
        expected_context=runtime.view(chat)["context_revision"],
    )
    assert receipt["ok"]
    reopened = workspace_at(path, sources)
    saved = reopened.application_detail(receipt["data"]["application_id"])["application"]["draft"]
    for field in ("fees", "scholarships", "evidence"):
        assert saved[field] == preview[field]
