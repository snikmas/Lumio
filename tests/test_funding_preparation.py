"""Funding preparation uses reviewed public data and isolated workspace storage."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import HttpUrl
from test_browser_workspace import client, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.funding_preparation import (
    CDE_AWARD_ID,
    FundingPreparationService,
    refresh_preview,
    reviewed_handoff,
)
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.persistence import database
from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository
from study_abroad.infrastructure.sources.maintained_catalogue import AWARD_ID, PROGRAMME_ID

FUNDING_PATH = f"/api/funding-preparations/{CDE_AWARD_ID}"
OFFICIAL_CALL = "https://master-cde.eu/admission/procedures-deadlines/calls/"
REVIEWED_CALL_TIME = datetime(2026, 11, 18, 12, tzinfo=UTC)


@pytest.fixture(autouse=True)
def reviewed_call_clock(monkeypatch):
    """Static public fixtures stay deterministic; tests may override a service clock."""
    initialize = DiscoveryService.__init__

    def initialize_with_clock(self, workspace, **kwargs):
        kwargs.setdefault("clock", lambda: REVIEWED_CALL_TIME)
        initialize(self, workspace, **kwargs)

    monkeypatch.setattr(DiscoveryService, "__init__", initialize_with_clock)


def data(response):
    assert response.status_code == 200, response.text
    return response.json()["data"]


def action(**fields):
    return {"action_id": str(uuid4()), **fields}


def test_catalogue_shortlist_checklist_handoff_and_restart(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        listing = data(c.get("/api/catalogue?kind=scholarship&q=Copernicus"))
        assert [item["opportunity_id"] for item in listing["entries"]] == [str(CDE_AWARD_ID)]
        item = data(c.get(f"/api/catalogue/{CDE_AWARD_ID}"))
        assert item["university_id"] is None
        assert item["target"]["intake"] == "September 2027 (edition 4)"
        assert item["catalogue"]["funding_state"] == "tuition_and_living"
        assert "1400" in item["catalogue"]["funding_note"].replace(" ", "").replace(",", "")
        assert any(
            (deadline["date"], deadline["time"], deadline["timezone"])
            == ("2027-01-22", "23:59:00", "CET")
            for deadline in item["catalogue"]["deadlines"]
        )
        assert item["scholarship"]["consideration_state"] == "unassessed"
        assert data(c.get(FUNDING_PATH)) == {
            "available": True,
            "record": None,
            "source_status": "current",
            "handoff_url": None,
        }
        assert not rt.applications.path.exists()

        bookmark = data(c.put(f"/api/saved/{CDE_AWARD_ID}", json=action(expected_revision=0)))
        assert data(c.get(FUNDING_PATH))["record"] is None
        start = action()
        saved = data(c.put(FUNDING_PATH, json=start))
        assert data(c.put(FUNDING_PATH, json=start)) == saved
        assert data(c.put(FUNDING_PATH, json=action())) == saved
        assert saved["snapshot"] == item
        assert saved["handoff_url"] == OFFICIAL_CALL
        assert any(
            source["url"] == saved["handoff_url"]
            and source["evidence_id"] in item["catalogue"]["application_evidence_ids"]
            for source in item["evidence"]
        )
        record_id = UUID(saved["funding_preparation_id"])
        assert record_id != CDE_AWARD_ID
        requirements = saved["snapshot"]["catalogue"]["requirements"]
        document = next(row for row in requirements if row["document_kind"] is not None)
        eligibility = next(row for row in requirements if row["document_kind"] is None)
        for requirement in (document, eligibility):
            assert requirement["evidence_ids"]
            assert requirement["fulfilment"] == "unassessed"

        document_id = document["requirement_id"]
        document_path = f"{FUNDING_PATH}/checklist/{document_id}"
        mark = action(expected_revision=1, reviewed=True)
        changed = data(c.put(document_path, json=mark))
        assert data(c.put(document_path, json=mark)) == changed
        assert changed["revision"] == 2
        assert changed["reviewed_requirement_ids"] == [document_id]
        stale = c.put(document_path, json=action(expected_revision=1, reviewed=False))
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "funding_conflict"
        assert data(c.get("/api/applications")) == []

    with client(runtime(tmp_path)) as reopened:
        assert data(reopened.get(f"/api/catalogue/{CDE_AWARD_ID}"))["opportunity_id"] == str(
            CDE_AWARD_ID
        )
        assert data(reopened.get("/api/saved"))[0]["opportunity_id"] == str(CDE_AWARD_ID)
        assert data(reopened.get(FUNDING_PATH))["record"] == changed
        assert data(reopened.put(FUNDING_PATH, json=action())) == changed
        unmarked = data(
            reopened.put(document_path, json=action(expected_revision=2, reviewed=False))
        )
        assert unmarked["funding_preparation_id"] == str(record_id)
        assert unmarked["reviewed_requirement_ids"] == []
        data(
            reopened.delete(
                f"/api/saved/{CDE_AWARD_ID}",
                params=action(expected_revision=bookmark["revision"]),
            )
        )
        assert data(reopened.get("/api/saved")) == []
        assert data(reopened.get(FUNDING_PATH))["record"] == unmarked


def test_protected_mutations_reject_unsupported_targets_and_checklist_items(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        assert (
            c.put(FUNDING_PATH, json=action(), headers={"X-CSRF-Token": "invalid"}).status_code
            == 403
        )
        for identifier in (AWARD_ID, PROGRAMME_ID, uuid4()):
            path = f"/api/funding-preparations/{identifier}"
            assert data(c.get(path)) == {
                "available": False,
                "record": None,
                "source_status": "unavailable",
                "handoff_url": None,
            }
            assert c.put(path, json=action()).status_code == 404
        assert (
            c.put(FUNDING_PATH, json=action(handoff_url="https://example.com")).status_code == 422
        )
        check = f"{FUNDING_PATH}/checklist/{uuid4()}"
        assert c.put(check, json=action(expected_revision=1, reviewed=True)).status_code == 404
        assert not rt.applications.path.exists()
        saved = data(c.put(FUNDING_PATH, json=action()))
        assert c.put(check, json=action(expected_revision=1, reviewed=True)).status_code == 404
        assert c.put(check, json=action(expected_revision=1, reviewed="true")).status_code == 422
        assert data(c.get(FUNDING_PATH))["record"] == saved


def test_existing_record_survives_catalogue_change_and_requires_sourced_handoff(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    award = discovery.get(CDE_AWARD_ID)
    incomplete = award.model_copy(deep=True)
    incomplete.catalogue.application_evidence_ids = []
    assert reviewed_handoff(incomplete) is None
    omitted = DiscoveryService(workspace, catalogue=[incomplete])
    unavailable = FundingPreparationService(workspace, omitted)
    with pytest.raises(ChatError, match="reviewed funding route is unavailable"):
        unavailable.start(CDE_AWARD_ID)
    assert not workspace.applications.path.exists()

    original = FundingPreparationService(workspace, discovery).start(CDE_AWARD_ID)
    retired = DiscoveryService(workspace, catalogue=[])
    service = FundingPreparationService(workspace, retired)
    view = service.read(CDE_AWARD_ID)
    assert view["record"] == original
    assert view["source_status"] == "unavailable"
    assert view["handoff_url"] is None
    assert service.start(CDE_AWARD_ID) == original


def test_migration_preserves_existing_workflow_records(tmp_path):
    rt = runtime(tmp_path)
    path = rt.applications.path
    config = Config()
    config.set_main_option("script_location", str(Path(database.__file__).with_name("migrations")))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "0012")
    workspace = BrowserWorkspace(rt)
    award = DiscoveryService(workspace).get(CDE_AWARD_ID)
    engine = database.create_sqlite_engine(path)
    try:
        with SQLiteWorkflowRepository(engine).transaction() as tx:
            award.bookmark_note = "Prior shortlist note"
            tx.put("bookmark", CDE_AWARD_ID, award)
    finally:
        engine.dispose()

    with client(rt) as c:
        saved = data(c.put(FUNDING_PATH, json=action()))
        assert saved["reviewed_requirement_ids"] == []
        assert data(c.get("/api/saved"))[0]["note"] == "Prior shortlist note"
    with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
        assert tx.get("bookmark", CDE_AWARD_ID, Opportunity) == award


@pytest.mark.parametrize(
    "change", ["requirement", "intake", "scope", "handoff", "kind", "evidence"]
)
def test_changed_sources_preserve_snapshot_progress_and_block_handoff_and_edits(tmp_path, change):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    requirement_id = record.snapshot.catalogue.requirements[0].requirement_id
    record = service.review(CDE_AWARD_ID, requirement_id, reviewed=True, expected_revision=1)
    old = record.model_copy(deep=True)
    current = discovery.catalogue[CDE_AWARD_ID]
    if change == "requirement":
        current.catalogue.requirements[0].text = "Changed certified-document requirement"
    elif change == "intake":
        current.target.intake = "September 2028 (different edition)"
    elif change == "scope":
        current.catalogue.applicable_scope = "Different applicant group"
    elif change == "handoff":
        current.scholarship.application_url = HttpUrl("https://master-cde.eu/changed-call/")
        for source in current.evidence:
            if source.evidence_id in current.catalogue.application_evidence_ids:
                source.url = current.scholarship.application_url
        assert reviewed_handoff(current) == current.scholarship.application_url
    elif change == "kind":
        current.kind = "programme"
    else:
        source_id = current.catalogue.requirements[0].evidence_ids[0]
        next(
            row for row in current.evidence if row.evidence_id == source_id
        ).excerpt = "Changed official eligibility passage"
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] in {"changed", "unavailable"}
    assert view["handoff_url"] is None
    assert view["record"] == old
    assert service.start(CDE_AWARD_ID) == old
    with pytest.raises(ChatError, match="Saved progress is historical"):
        service.review(CDE_AWARD_ID, requirement_id, reviewed=False, expected_revision=2)
    with pytest.raises(ChatError, match="Saved progress is historical"):
        service.link_document(
            CDE_AWARD_ID,
            requirement_id,
            uuid4(),
            funding_preparation_id=record.funding_preparation_id,
            expected_revision=2,
            expected_document_version=1,
        )
    assert service.read(CDE_AWARD_ID)["record"] == old


def test_start_snapshot_does_not_alias_mutable_catalogue_identity(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    discovery.catalogue[CDE_AWARD_ID].target.intake = "Another future edition"
    assert record.snapshot.target.intake == "September 2027 (edition 4)"
    assert service.read(CDE_AWARD_ID)["source_status"] == "changed"


def test_recheck_metadata_and_notification_dates_do_not_invalidate_saved_checklist(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    requirement_id = record.snapshot.catalogue.requirements[0].requirement_id
    record = service.review(CDE_AWARD_ID, requirement_id, reviewed=True, expected_revision=1)
    current = discovery.catalogue[CDE_AWARD_ID]
    current.target.target_id = uuid4()
    current.scholarship.scholarship_id = uuid4()
    current.catalogue.checked_at += timedelta(seconds=1)
    closing = next(row for row in current.catalogue.deadlines if row.phase == "closing")
    current.catalogue.deadlines.append(
        closing.model_copy(update={"event": "reference", "date": closing.date - timedelta(days=7)})
    )
    for source in current.evidence:
        source.checked_at += timedelta(seconds=1)
        source.source_version = "refreshed check metadata"
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "current"
    assert view["handoff_url"] == record.handoff_url
    assert view["record"] == record


@pytest.mark.parametrize("legacy", [True, False])
def test_display_labels_preserve_preparation_progress_handoff_and_review_tokens(tmp_path, legacy):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    current = discovery.catalogue[CDE_AWARD_ID]
    current.name_en = None if legacy else "Previous award label"
    current.name_zh = None if legacy else "原奖学金标签"
    current.name_translation_reference = None if legacy else "a" * 64
    record = service.start(CDE_AWARD_ID)
    requirement_id = record.snapshot.catalogue.requirements[0].requirement_id
    record = service.review(CDE_AWARD_ID, requirement_id, reviewed=True, expected_revision=1)
    baseline_token = refresh_preview(current, record)["review_token"]

    for en, zh, reference in (
        ("Reviewed award label", "已审阅奖学金标签", "b" * 64),
        ("Revised award label", "修订奖学金标签", "c" * 64),
    ):
        current.name_en, current.name_zh = en, zh
        current.name_translation_reference = reference
        view = service.read(CDE_AWARD_ID)
        assert view["source_status"] == "current"
        assert view["record"] == record
        assert view["record"].reviewed_requirement_ids == [requirement_id]
        assert view["handoff_url"] == record.handoff_url
        assert service.handoff(
            CDE_AWARD_ID, funding_preparation_id=record.funding_preparation_id,
            expected_revision=record.revision,
        ) == str(record.handoff_url)
        assert refresh_preview(current, record)["review_token"] == baseline_token

    # Both current labels and the saved snapshot are outside a material review hash.
    alternate = record.model_copy(deep=True)
    alternate.snapshot.name_en = "Different saved display"
    alternate.snapshot.name_zh = "不同已存标签"
    alternate.snapshot.name_translation_reference = "d" * 64
    assert refresh_preview(current, alternate)["review_token"] == baseline_token
    record = service.review(
        CDE_AWARD_ID, requirement_id, reviewed=False, expected_revision=record.revision,
    )
    assert record.reviewed_requirement_ids == []
    current.catalogue.requirements[0].text = "Changed official requirement."
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "changed"
    assert view["handoff_url"] is None
    changed_token = view["refresh"]["review_token"]
    assert changed_token != refresh_preview(record.snapshot, record)["review_token"]
    current.name_en = "Updated during source review"
    assert service.read(CDE_AWARD_ID)["refresh"]["review_token"] == changed_token
    receipt = service.refresh(
        CDE_AWARD_ID, action_id=uuid4(), funding_preparation_id=record.funding_preparation_id,
        expected_revision=record.revision, review_token=changed_token,
    )
    refreshed = service.read(CDE_AWARD_ID)
    assert refreshed["source_status"] == "current"
    assert refreshed["record"].revision == receipt["revision"] == record.revision + 1
    assert refreshed["record"].snapshot.name_en == "Updated during source review"
    assert refreshed["handoff_url"] == record.handoff_url


@pytest.mark.parametrize("problem", ["missing", "duplicate", "unresolved_timezone"])
def test_funding_requires_an_unambiguous_supported_closing(tmp_path, problem):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    current = discovery.catalogue[CDE_AWARD_ID]
    closing = next(row for row in current.catalogue.deadlines if row.phase == "closing")
    if problem == "missing":
        current.catalogue.deadlines.remove(closing)
    elif problem == "duplicate":
        current.catalogue.deadlines.append(closing.model_copy())
    else:
        closing.timezone = None

    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "unavailable"
    assert view["handoff_url"] is None
    with pytest.raises(ChatError, match="reviewed funding route is unavailable"):
        service.start(CDE_AWARD_ID)


@pytest.mark.parametrize(
    ("source_state", "expected"),
    [
        ("fresh", "closed"),
        ("stale", "stale_last_known_closed"),
        ("future", "stale_last_known_closed"),
        ("missing", "stale_last_known_closed"),
        ("removed_route", "stale_last_known_closed"),
        ("stale_extension", "stale_last_known_closed"),
        ("fresh_extension", "changed"),
    ],
)
def test_past_funding_cutoff_requires_current_evidence(tmp_path, source_state, expected):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    current = discovery.catalogue[CDE_AWARD_ID]
    now = datetime(2027, 1, 23, 0, tzinfo=UTC)
    discovery.clock = lambda: now
    current.catalogue.checked_at = now
    for source in current.evidence:
        source.checked_at = now
    closing = next(row for row in current.catalogue.deadlines if row.phase == "closing")
    deadline_source = next(
        row for row in current.evidence if row.evidence_id in closing.evidence_ids
    )
    if source_state.endswith("extension"):
        closing.date += timedelta(days=7)
    if source_state in {"stale", "stale_extension"}:
        deadline_source.checked_at -= timedelta(days=31)
    elif source_state == "future":
        deadline_source.checked_at += timedelta(seconds=1)
    elif source_state == "missing":
        current.evidence.remove(deadline_source)
    elif source_state == "removed_route":
        del discovery.catalogue[CDE_AWARD_ID]

    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == expected
    assert view["handoff_url"] is None
    assert view["record"] == record
    assert ("refresh" in view) == (source_state == "fresh_extension")
    with pytest.raises(ChatError, match="Saved progress is historical"):
        service.review(
            CDE_AWARD_ID,
            record.snapshot.catalogue.requirements[0].requirement_id,
            reviewed=True,
            expected_revision=record.revision,
        )
    if source_state != "fresh_extension":
        empty = FundingPreparationService(BrowserWorkspace(runtime(tmp_path / "empty")), discovery)
        with pytest.raises(ChatError, match="reviewed funding route is unavailable"):
            empty.start(CDE_AWARD_ID)


def test_expired_current_sources_preserve_history_and_block_new_start_or_edits(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    checked = record.snapshot.catalogue.checked_at
    discovery.clock = lambda: checked + timedelta(days=31)
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "stale"
    assert view["handoff_url"] is None
    assert view["record"] == record
    assert service.start(CDE_AWARD_ID) == record
    with pytest.raises(ChatError, match="Saved progress is historical"):
        service.review(
            CDE_AWARD_ID,
            record.snapshot.catalogue.requirements[0].requirement_id,
            reviewed=True,
            expected_revision=1,
        )
    empty_workspace = BrowserWorkspace(runtime(tmp_path / "empty"))
    unavailable = FundingPreparationService(empty_workspace, discovery)
    with pytest.raises(ChatError, match="reviewed funding route is unavailable"):
        unavailable.start(CDE_AWARD_ID)


@pytest.mark.parametrize("reference", ["requirement", "application", "identity", "funding"])
@pytest.mark.parametrize("age_days", [31, -1])
def test_each_referenced_source_needs_its_own_fresh_check(tmp_path, reference, age_days):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    current = discovery.catalogue[CDE_AWARD_ID]
    now = current.catalogue.checked_at + timedelta(hours=1)
    discovery.clock = lambda: now
    references = (
        current.catalogue.requirements[0].evidence_ids
        if reference == "requirement"
        else getattr(current.catalogue, f"{reference}_evidence_ids")
    )
    # Isolate freshness of one referenced citation from the aggregate catalogue timestamp.
    source = next(row for row in current.evidence if row.evidence_id == references[0])
    checked_at = source.checked_at
    source.checked_at = now - timedelta(days=age_days)
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "stale"
    assert view["record"] == record
    assert view["handoff_url"] is None
    with pytest.raises(ChatError, match="Saved progress is historical"):
        service.review(
            CDE_AWARD_ID,
            record.snapshot.catalogue.requirements[0].requirement_id,
            reviewed=True,
            expected_revision=record.revision,
        )
    source.checked_at = now
    restored = service.read(CDE_AWARD_ID)
    assert restored["source_status"] == "current"
    assert restored["handoff_url"] == record.handoff_url
    assert restored["record"].snapshot.evidence == record.snapshot.evidence
    assert checked_at != source.checked_at


def test_unrelated_notification_source_does_not_expire_preparation(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    discovery = DiscoveryService(workspace)
    service = FundingPreparationService(workspace, discovery)
    record = service.start(CDE_AWARD_ID)
    current = discovery.catalogue[CDE_AWARD_ID]
    current.evidence.append(
        current.evidence[0].model_copy(
            update={
                "evidence_id": uuid4(),
                "checked_at": current.catalogue.checked_at - timedelta(days=31),
                "excerpt": "Unrelated notification-only citation",
            }
        )
    )
    view = service.read(CDE_AWARD_ID)
    assert view["source_status"] == "current"
    assert view["handoff_url"] == record.handoff_url
    assert view["record"] == record
