"""Explore applies evidence-based funding filters across the complete index."""

from datetime import UTC, date, datetime
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from study_abroad.api.discovery import create_discovery_router
from study_abroad.application import catalogue_explore
from study_abroad.application.award_filters import AwardFilters, process, title_level
from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.maintained_catalogue import entries


def test_unknown_method_never_becomes_a_separate_application() -> None:
    assert process(None, None) == process(None, "Check with your university") == "unknown"
    assert process(None, "Application Required: Yes") == "application"
    assert process(None, "No application required") == "automatic"
    assert process(None, "Included in admission application") == "included"
    assert title_level("Undergraduate and postgraduate") is None


def test_pre_page_filters_and_order_have_stable_totals(tmp_path: Path) -> None:
    app = FastAPI()
    runtime = SimpleNamespace(applications=SimpleNamespace(path=tmp_path / "workflow.sqlite3"))
    app.include_router(create_discovery_router(runtime))
    url = "/api/catalogue/explore"
    params = {
        "tab": "scholarships",
        "country": "Canada",
        "award_method": "application",
        "award_sort": "deadline",
    }
    with TestClient(app) as api:
        first = api.get(url, params={**params, "limit": 2}).json()["data"]
        assert first["total"] > 2
        second = api.get(url, params={**params, "limit": 1, "offset": 1}).json()["data"]
        assert second["total"] == first["total"]
        assert second["items"] == first["items"][1:]
        for row in first["items"]:
            assert row["application_process"] == "application"
            assert row["details"]["reviewed_facts"]["application_route"].lower() in {
                "application required: yes",
                "application required: yes, apply",
                "an application is required for this scholarship.",
            }
        assert api.get(url, params={**params, "award_method": "whatever"}).status_code == 422
        assert api.get(url, params={**params, "award_ids": "none"}).json()["data"]["total"] == 0


def test_only_selected_award_sources_are_loaded(monkeypatch: MonkeyPatch) -> None:
    service = DiscoveryService(None)
    original = catalogue_explore.read_scholarship_details
    with monkeypatch.context() as patch:
        from unittest.mock import Mock

        load = Mock(wraps=original)
        patch.setattr(catalogue_explore, "read_scholarship_details", load)
        data = explore(
            service, tab="scholarships", country="China", query="Harbin Institute of Technology"
        )
        assert data["total"] == 2
        assert {row["title"] for row in data["items"]} == {
            "HIT International Students Scholarship",
            "HIT International Students Scholarship · Elite",
        }
        assert load.call_count == 1
        assert data["items"][0]["university_name"] == "Harbin Institute of Technology"


def test_closing_window_excludes_historical_and_past_records() -> None:
    service = DiscoveryService(None, clock=lambda: datetime(2026, 12, 12, tzinfo=UTC))
    result = explore(
        service, tab="scholarships", award_filters=AwardFilters(days=90, sort="deadline")
    )
    dates = [date.fromisoformat(row["closes_on"]) for row in result["items"]]
    assert dates and dates == sorted(dates)
    assert min(dates) >= date(2026, 12, 12) and max(dates) <= date(2027, 3, 12)
    assert all(
        not (row["call_status"] or "").startswith(("closed", "historical"))
        for row in result["items"]
    )


def test_saved_award_beyond_first_page_survives() -> None:
    award = next(row for row in entries() if row.kind == "scholarship")
    saved = frozenset({str(award.opportunity_id)})
    result = explore(
        DiscoveryService(None), tab="scholarships", limit=1, award_filters=AwardFilters(saved=saved)
    )
    assert result["total"] == 1
    assert result["items"][0]["opportunity_id"] in saved


def test_included_method_matches_maintained_declaration_and_admission_routes() -> None:
    service = DiscoveryService(None, university_profiles=[])
    rows = explore(
        service,
        tab="scholarships",
        award_filters=AwardFilters(methods=frozenset({"included"})),
    )["items"]
    for school in ("Manchester", "Nankai", "Copernicus"):
        assert any(school in row["title"] for row in rows)


def test_city_search_keeps_title_hits_and_host_schools_distinct() -> None:
    service = DiscoveryService(None)
    page = explore(service, tab="scholarships", country="China", query="Shanghai", limit=100)
    rows = page["items"]
    assert len(rows) == page["total"]
    assert explore(service, tab="scholarships", country="China", query="上海", limit=100) == page
    assert any(row["university_name"] == "Fudan University" for row in rows)
    assert any(
        row["opportunity_id"] and row["university_name"] == "Shanghai Jiao Tong University"
        for row in rows
    )
    assert any("Shanghai" in row["title"] and row["university_id"] is None for row in rows)
    assert len({row["id"] for row in rows}) == len(rows)
    expected = [row for row in rows if row["university_name"] == "Fudan University"]
    for query in ["Shanghai Fudan", "复旦大学 Shanghai", "上海 复旦大学"]:
        actual = explore(service, tab="scholarships", country="China", query=query)
        assert actual["items"] == expected
    assert explore(service, tab="scholarships", country="Canada", query="复旦大学")["total"] == 0


def test_profile_level_includes_unknowns_but_explicit_level_is_strict(tmp_path: Path) -> None:
    app = FastAPI()
    runtime = SimpleNamespace(applications=SimpleNamespace(path=tmp_path / "workflow.sqlite3"))
    app.include_router(create_discovery_router(runtime))
    url = "/api/catalogue/explore"
    params = {
        "tab": "scholarships",
        "award_level": "bachelor",
        "country": "China",
        "award_international": "true",
        "limit": "100",
    }
    with TestClient(app) as api:
        profile = api.get(url, params=params).json()["data"]
        assert any(row["award_level"] is None for row in profile["items"])
        strict = api.get(url, params={**params, "award_known_level": "true"}).json()["data"]
        assert profile["total"] > strict["total"] > 0
        assert all(row["award_level"] == "bachelor" for row in strict["items"])
        assert api.get(url, params={**params, "award_known_level": "bad"}).status_code == 422


def test_degree_scope_precedes_title_without_excluding_mixed_awards() -> None:
    service = DiscoveryService(None)

    def awards(query: str, level: str) -> list[str]:
        result = explore(
            service,
            tab="scholarships",
            query=query,
            award_filters=AwardFilters(known_level=True, levels=frozenset({level})),
        )
        return [row["title"] for row in result["items"]]

    assert "CAS-ANSO Scholarship (2027)" in awards("CAS-ANSO", "postgraduate")
    assert "CAS-ANSO Scholarship (2027)" not in awards("CAS-ANSO", "bachelor")
    for level in ("bachelor", "postgraduate"):
        assert "HIT International Students Scholarship" in awards("HIT", level)


def test_institution_alias_does_not_match_architecture() -> None:
    service = DiscoveryService(None)
    for query in ("HIT", "hit", "哈工大"):
        result = explore(service, tab="universities", query=query)
        assert result["items"][0]["university"]["name"] == "Harbin Institute of Technology"
        assert result["items"][0]["programme_contributed_match"] is False
    assert explore(service, tab="universities", query="architecture")["total"] > 1


def test_amount_count_covers_all_matches_without_guessing_partial_or_tiered_awards() -> None:
    from study_abroad.domain.models import EvidenceState, Money, ScholarshipBenefit

    awards = [item for item in entries() if item.kind == "scholarship"]
    assert len(awards) == 25
    catalogue = DiscoveryService(None, catalogue=awards, university_profiles=[])
    result = explore(catalogue, tab="scholarships", limit=1)
    assert result["total"] == 25
    assert result["facets"]["indexed_amount_count"] == 0
    cash = ScholarshipBenefit(
        description="Fixed grant", money=Money(amount="250", currency="GBP"), period="once"
    )
    for index, item in enumerate(awards[:5]):
        item = item.model_copy(deep=True)
        award = item.scholarship
        assert award
        award.benefits = [cash]
        if index == 0:
            award.benefits = [cash, cash.model_copy(update={"description": "Second tier"})]
        elif index == 1:
            award.benefits = [cash.model_copy(update={"period": None})]
        elif index == 2:
            award.evidence_state = EvidenceState.UNCERTAIN
        else:
            award.evidence_state = EvidenceState.SUPPORTED
        awards[index] = item
    catalogue = DiscoveryService(None, catalogue=awards, university_profiles=[])
    page = explore(catalogue, tab="scholarships", limit=1)
    assert page["facets"]["indexed_amount_count"] == 2
    assert page["total"] == 25
    filtered = explore(
        catalogue, tab="scholarships", award_filters=AwardFilters(stated_amount=True, sort="amount")
    )
    assert filtered["total"] == 2
    assert all(item["indexed_amount"] for item in filtered["items"])
    assert {row["opportunity_id"] for row in filtered["items"]} == {
        str(item.opportunity_id) for item in awards[3:5]
    }
