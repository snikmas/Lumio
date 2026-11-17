"""Bounded source dossier imports, provenance and no false route-acceptance claims."""

import json
from collections import Counter
from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError
from test_browser_workspace import runtime

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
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
    assert len(universities()) == 50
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
    assert deadline.date is None  # Page specifies month/day and fall2027, not deadline year.
    assert deadline.time.hour == 23 and deadline.timezone == "EST"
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
    nursing_award = next(
        row for row in records if row.name == "Global Talent in Adult Nursing Scholarship"
    )
    assert nursing_award.scholarship.consideration_state == "needs_review"
    assert nursing_award.catalogue.funding_state == "unknown"
    assert nursing_award.catalogue.benefit_type == "unknown"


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
