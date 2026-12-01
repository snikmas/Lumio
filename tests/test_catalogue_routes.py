"""Bounded source dossier imports, provenance and no false route-acceptance claims."""

import json
from collections import Counter
from datetime import date
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from test_browser_workspace import runtime

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.domain.models import Application, SourceEvidence
from study_abroad.infrastructure.sources.catalogue_routes import (
    ROUTES_PATH,
    RouteSnapshot,
    enrich_routes,
    route_snapshots,
)
from study_abroad.infrastructure.sources.maintained_catalogue import (
    AWARD_ID,
    PROGRAMME_ID,
    entries,
    universities,
)


def test_eight_dossiers_span_degrees_and_preserve_ids_and_source_scope():
    routes = route_snapshots()
    records = {item.opportunity_id: item for item in entries()}
    assert len(routes) == 8
    levels = Counter(records[row.opportunity_id].target.qualification for row in routes)
    assert levels["bachelor"] >= 2 and levels["master"] >= 2 and levels["phd"] >= 2
    countries = {records[row.opportunity_id].target.country for row in routes}
    assert {"United States", "United Kingdom", "Australia"} <= countries
    assert len(universities()) == 165
    for route in routes:
        item = records[route.opportunity_id]
        assert item.target.target_id == item.opportunity_id
        assert item.catalogue.applicable_scope == route.applicable_scope
        assert item.catalogue.verification_level == "curated_route"
        assert "not a passed application workflow" in item.catalogue.coverage_note
        assert item.catalogue.submission_supported is False
        known = {source.evidence_id for source in item.evidence}
        assert set(item.catalogue.identity_evidence_ids) <= known
        assert set(item.catalogue.application_evidence_ids) <= known
        assert set(item.catalogue.funding_evidence_ids) <= known
        for fact in [
            *item.catalogue.requirements,
            *item.catalogue.costs,
            *item.catalogue.deadlines,
        ]:
            assert set(fact.evidence_ids) <= known
            assert fact.applicable_scope


def test_source_dates_and_historical_costs_are_not_silently_reinterpreted():
    records = entries()
    princeton = next(row for row in records if row.name == "PhD Mathematics")
    deadline = princeton.catalogue.deadlines[0]
    assert deadline.date == date(2026, 12, 15)
    assert deadline.time.hour == 23 and deadline.timezone == "EST"
    sources = {row.evidence_id: row for row in princeton.evidence}
    schedule = next(
        sources[key]
        for key in deadline.evidence_ids
        if str(sources[key].url).endswith("/prepare/application-deadlines")
    )
    assert schedule.checked_at.date() == date(2026, 11, 19)
    assert "2026" in schedule.excerpt and "Mathematics" in schedule.excerpt
    ubc = next(
        row
        for row in records
        if row.target.institution == "The University of British Columbia"
        and row.kind == "programme"
    )
    assert ubc.target.intake == "September 2027"
    assert all(fee.money.amount is None for fee in ubc.catalogue.costs)
    assert "2025" in ubc.catalogue.costs[0].note
    assert ubc.catalogue.deadlines[0].date == date(2027, 1, 26)
    assert ubc.catalogue.deadlines[0].timezone is None
    assert any(
        "not entrance-scholarship eligible" in d.source_text for d in ubc.catalogue.deadlines
    )
    cde = next(row for row in records if row.name.startswith("Copernicus"))
    assert cde.university_id is None
    assert cde.catalogue.deadlines[0].date == date(2027, 1, 22)
    assert cde.catalogue.deadlines[0].timezone == "CET"


def test_current_language_and_non_guaranteed_award_boundaries():
    records = entries()
    helsinki = next(row for row in records if row.target.institution == "University of Helsinki")
    assert any(
        "all four sections" in requirement.text for requirement in helsinki.catalogue.requirements
    )
    assert "2025" in helsinki.catalogue.funding_note
    assert helsinki.catalogue.funding_state == "information_available"
    monash = next(row for row in records if row.target.institution == "Monash University")
    assert any(
        "7.0 overall" in requirement.text and "6.5 each" in requirement.text
        for requirement in monash.catalogue.requirements
    )
    assert monash.catalogue.funding_state == "information_available"
    # Keep the established round identity used by saved preparations and watches.
    assert monash.target.intake == "2027 R1: July–December commencement window"
    assert "2 August–26 November 2027" in monash.catalogue.application_method
    assert "approved date is on the offer" in monash.catalogue.application_method
    sources = {row.evidence_id: row for row in monash.evidence}
    preferred = next(
        sources[key]
        for key in monash.catalogue.identity_evidence_ids
        if str(sources[key].url).endswith("/accept/commencement-date")
    )
    assert preferred.checked_at.date() == date(2026, 11, 19)
    assert "offer of admission" in preferred.excerpt
    deadline = monash.catalogue.deadlines[0]
    assert deadline.date == date(2027, 2, 28)
    assert deadline.label == "International R1 scholarship application closes"
    assert any(
        str(sources[key].url).endswith("/research-degrees/scholarships")
        and sources[key].checked_at.date() == date(2026, 11, 19)
        for key in deadline.evidence_ids
    )
    assert "myApp within" in monash.catalogue.application_method
    nursing_award = next(
        row for row in records if row.name == "Global Talent in Adult Nursing Scholarship"
    )
    assert nursing_award.scholarship.consideration_state == "needs_review"
    assert nursing_award.catalogue.funding_state == "unknown"
    assert nursing_award.catalogue.benefit_type == "unknown"


def test_cde_award_import_preserves_scoped_window_handoff_and_unassessed_checklist():
    award_id = UUID("e6df2755-7d2e-5c39-b605-5890b6bf1f32")
    item = next(row for row in entries() if row.opportunity_id == award_id)
    route = next(row for row in route_snapshots() if row.opportunity_id == award_id)
    details = item.catalogue
    assert details.applicable_scope == (
        "Copernicus Master in Digital Earth EMJM, edition 4 starting September 2027; "
        "international scholarship applicant"
    )  # Existing active preparations use this scope as their identity.
    assert item.target.intake == "September 2027 (edition 4)"
    assert "October 2027 to September 2029" in item.target.study_mode
    assert details.checked_at.date() == date(2026, 11, 18)
    assert all(source.checked_at.date() == date(2026, 11, 18) for source in route.evidence)
    by_phase = {row.phase: row for row in details.deadlines}
    assert set(by_phase) == {"opening", "closing"}
    opening, closing = by_phase["opening"], by_phase["closing"]
    assert opening.date == date(2026, 11, 2)
    assert opening.time is None and opening.timezone is None
    assert closing.date == date(2027, 1, 22)
    assert closing.time.isoformat() == "23:59:00" and closing.timezone == "CET"
    assert all(
        row.event == "funding_application" and row.applicable_scope == details.applicable_scope
        for row in (opening, closing)
    )
    sources = {row.evidence_id: row for row in item.evidence}
    assert set(item.scholarship.evidence_ids) <= sources.keys()
    assert any(
        sources[key].url == item.scholarship.application_url
        for key in details.application_evidence_ids
    )
    assert "Mobility Online" in details.application_method
    kinds = {row.document_kind for row in details.requirements}
    assert {None, "transcript", "language_test", "identity", "cv", "statement", "other"} <= kinds
    assert all(row.fulfilment == "unassessed" for row in details.requirements)
    assert any("Chinese candidates compete" in row.text for row in details.requirements)
    assert item.scholarship.consideration_state == "unassessed"
    assert details.submission_supported is False
    assert all(cost.money.amount is None for cost in details.costs)
    assert "remaining funding gap are unknown" in details.funding_note

    # Scholarship references must resolve even before the route replaces catalogue details.
    base = json.loads(ROUTES_PATH.with_name("awards.json").read_text())
    raw = next(row for row in base if row["opportunity_id"] == str(award_id))
    base_sources = {row["evidence_id"]: row for row in raw["evidence"]}
    assert set(raw["scholarship"]["evidence_ids"]) <= base_sources.keys()
    for source in route.evidence:
        shared = base_sources.get(str(source.evidence_id))
        if shared is not None:
            assert SourceEvidence.model_validate(shared) == source


@pytest.mark.parametrize(
    "field", ["identity_evidence_ids", "application_evidence_ids", "funding_evidence_ids"]
)
def test_dossier_rejects_missing_fact_provenance(field):
    row = route_snapshots()[0].model_dump(mode="json")
    row[field] = [str(uuid4())]
    with pytest.raises(ValidationError, match="outside its dossier"):
        RouteSnapshot.model_validate(row)


def test_deadline_requires_evidence_and_keeps_timezone_separate():
    row = next(route for route in route_snapshots() if route.deadlines).deadlines[0]
    from study_abroad.domain.discovery import CatalogueDeadline

    with pytest.raises(ValidationError, match="supporting evidence"):
        CatalogueDeadline.model_validate({**row.model_dump(), "evidence_ids": []})
    with pytest.raises(ValidationError, match="timezone explicitly"):
        CatalogueDeadline.model_validate({**row.model_dump(), "time": "12:00:00+01:00"})


def test_verified_directory_links_have_truthful_resource_kinds():
    profiles = {profile.name: profile for profile in universities()}
    helsinki = profiles["University of Helsinki"]
    assert helsinki.programme_resource_kind == "directory"
    assert str(helsinki.programme_directory_url).endswith(
        "explore-our-international-masters-programmes"
    )
    assert str(helsinki.programme_directory_url) in {
        str(source.url) for source in helsinki.evidence
    }
    monash = profiles["Monash University"]
    assert monash.funding_resource_kind == "directory"
    assert str(monash.funding_directory_url).endswith("scholarships/fees-scholarships")


def test_dossier_rejects_foreign_sources_changed_kinds_and_false_full_funding(tmp_path):
    data = json.loads(ROUTES_PATH.read_text())
    data["routes"][0]["evidence"][0]["url"] = "https://unrelated.example/programme"
    path = tmp_path / "bad-routes.json"
    path.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="official source hosts"):
        enrich_routes(entries(), universities(), path)
    data = json.loads(ROUTES_PATH.read_text())
    data["routes"][0]["kind"] = "scholarship"
    path.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="kind"):
        enrich_routes(entries(), universities(), path)
    data = json.loads(ROUTES_PATH.read_text())
    data["routes"][0]["benefit_type"] = "full"
    data["routes"][0]["funding_state"] = "information_available"
    path.write_text(json.dumps(data))
    with pytest.raises(ValidationError, match="Full funding"):
        enrich_routes(entries(), universities(), path)


def test_reimport_is_idempotent_and_saved_snapshot_keeps_notes(tmp_path):
    current = entries()
    assert [item.model_dump() for item in enrich_routes(current, universities())] == [
        item.model_dump() for item in current
    ]
    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    saved = service.save(PROGRAMME_ID, expected_revision=0, note="Synthetic route note")
    again = DiscoveryService(service.workspace)
    reopened = next(row for row in again.saved() if row["opportunity_id"] == str(PROGRAMME_ID))
    assert reopened["note"] == "Synthetic route note"
    assert reopened["revision"] == saved["revision"]
    assert reopened["status"] == "current"
    assert again.get(PROGRAMME_ID).catalogue.funding_ids == [AWARD_ID]
    assert Path(ROUTES_PATH).name == "routes.json"


@pytest.mark.parametrize(
    "identifier,old_intake",
    [
        ("732fd66c-c133-59ea-837b-f7aea813419e", "Fall 2027"),
        ("9d01fced-fa0a-532c-8eac-a9e172a8b2b6", "2027 R1: July–December commencement window"),
    ],
)
def test_degree_evidence_refresh_preserves_saved_history_and_per_source_dates(
    tmp_path, identifier, old_intake
):
    current = next(row for row in entries() if str(row.opportunity_id) == identifier)
    assert current.catalogue.checked_at.date() == date(2026, 11, 19)
    retained = [source for source in current.evidence if source.checked_at.day != 19]
    assert retained and all(source.checked_at.date() == date(2026, 11, 17) for source in retained)
    assert all("2026-11-17" in source.source_version for source in retained)
    previous = current.model_copy(deep=True)
    previous.target.intake = old_intake
    previous.evidence = retained
    previous.catalogue.checked_at = retained[0].checked_at
    retained_ids = {source.evidence_id for source in retained}
    previous.catalogue.identity_evidence_ids = [
        key for key in previous.catalogue.identity_evidence_ids if key in retained_ids
    ]
    previous.catalogue.application_evidence_ids = [
        key for key in previous.catalogue.application_evidence_ids if key in retained_ids
    ]
    for deadline in previous.catalogue.deadlines:
        deadline.evidence_ids = [key for key in deadline.evidence_ids if key in retained_ids]
    if identifier.startswith("732fd66c"):
        previous.catalogue.deadlines[0].date = None
    workspace = BrowserWorkspace(runtime(tmp_path))
    historical = DiscoveryService(workspace, catalogue=[previous])
    saved = historical.save(UUID(identifier), expected_revision=0, note="Retain my route review")
    view = DiscoveryService(workspace).saved()[0]
    assert view["status"] == "changed" and view["stale"] is True
    assert view["revision"] == saved["revision"] and view["note"] == saved["note"]
    assert view["snapshot"] == saved["snapshot"]
    assert view["current"] == current.model_dump(
        mode="json",
        exclude={"bookmark_note", "bookmark_saved_at", "bookmark_revision", "bookmark_watched"},
    )
    with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
        assert tx.list("application", Application) == []
