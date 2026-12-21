"""Reviewed tuition tiers share search, detail and durable directory save identities."""

from datetime import UTC, datetime
from pathlib import Path

import pytest
from test_browser_workspace import client, runtime

from study_abroad.application import catalogue_explore
from study_abroad.application.award_filters import AwardFilters
from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.reviewed_undergraduate import reviewed_bachelor
from study_abroad.infrastructure.sources.scholarship_details import read_scholarship_details
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory


@pytest.fixture(scope="module")
def discovery() -> DiscoveryService:
    return DiscoveryService(None, clock=lambda: datetime(2026, 12, 21, tzinfo=UTC))


@pytest.mark.parametrize("key", ["cn-harbin-technology", "cn-northwestern-polytechnical"])
def test_exact_tier_names_and_filters_match_the_programme_source(
    discovery: DiscoveryService, key: str
) -> None:
    university_id = identity(f"university:{key}")
    route = reviewed_bachelor(university_id)
    assert route is not None
    offer = route["tuition_waiver"]
    results = [
        explore(discovery, tab="scholarships", query=offer[field], country="China")
        for field in ("award", "award_zh")
    ]
    assert results[0]["items"] == results[1]["items"]
    assert results[0]["total"] == 1
    award = results[0]["items"][0]
    assert award["title"] == award["title_en"] == offer["award"]
    assert award["title_zh"] == offer["award_zh"]
    assert award["url"] == award["source_url"] == offer["award_url"]
    assert award["checked_on"] == route["checked_on"]
    assert award["scope_levels"] == ["bachelor"]
    assert award["award_level"] == "bachelor"
    assert award["closes_on"] == offer["award_close"]
    assert award["application_process"] == "unknown"
    assert award["indexed_amount"] is False
    assert award["reviewed_programme"] == {
        "name": route["name"],
        "name_zh": route["name_zh"],
        "qualification": "bachelor",
        "intake": route["intake"],
        "url": route["url"],
    }
    assert "eligibility" in award["scope_note"]
    facts = award["details"]["reviewed_facts"]
    assert facts["published_terms"] == offer["terms"]
    assert facts["published_terms_zh"] == offer["terms_zh"]
    assert facts["scope"]["intake"] == route["intake"]
    assert facts["scope"]["programme_url"] == route["url"]
    for filters, count in (
        (AwardFilters(levels=frozenset({"bachelor"}), known_level=True), 1),
        (AwardFilters(levels=frozenset({"postgraduate"}), known_level=True), 0),
        (AwardFilters(international=True), 1),
        (AwardFilters(stated_amount=True), 0),
        (AwardFilters(methods=frozenset({"automatic"})), 0),
        (AwardFilters(days=180), 1),
        (AwardFilters(days=30), 0),
    ):
        filtered = explore(
            discovery, tab="scholarships", query=offer["award"], award_filters=filters
        )
        assert filtered["total"] == count
    profile = discovery.university_profiles[university_id]
    directory = read_scholarship_directory(profile)
    assert directory is not None
    listing = [row for row in directory.awards if row.title == award["title"]]
    assert len(listing) == 1
    detail = [row for row in read_scholarship_details(profile) if row.title == award["title"]]
    assert len(detail) == 1
    assert listing[0].url == detail[0].url
    assert listing[0].source_url == detail[0].source_url
    assert listing[0].scope_note == detail[0].scope_note


def test_general_hit_and_npu_exchange_scopes_remain_available(discovery: DiscoveryService) -> None:
    hit = explore(discovery, tab="scholarships", query="Harbin Institute of Technology")
    assert len(hit["items"]) == 2
    assert len({(row["title"], row["url"]) for row in hit["items"]}) == 2
    general = next(row for row in hit["items"] if not row["reviewed_programme"])
    assert general["title"] == "HIT International Students Scholarship"
    assert discovery.get(general["opportunity_id"]).name == general["title"]
    npu = explore(discovery, tab="scholarships", query="Northwestern Polytechnical University")
    assert len(npu["items"]) == 2
    exchange = next(row for row in npu["items"] if not row["reviewed_programme"])
    assert exchange["applicant_scope"] == "exchange_only"
    assert "exchange" in exchange["scope_note"]


def test_relevance_order_is_stable_and_respects_explicit_sorts(discovery: DiscoveryService) -> None:
    params = {"tab": "scholarships", "country": "China", "limit": 100}
    default = explore(discovery, **params)
    empty_filters = explore(discovery, award_filters=AwardFilters(), **params)
    assert default == empty_filters
    assert all(row["reviewed_programme"] for row in default["items"][:2])
    page = explore(discovery, tab="scholarships", country="China", offset=1, limit=1)
    assert page["items"] == default["items"][1:2]
    by_name = explore(discovery, award_filters=AwardFilters(sort="name"), **params)
    assert by_name["items"][0]["title"] != default["items"][0]["title"]
    assert by_name["total"] == default["total"]
    for row in default["items"][:2]:
        exact = explore(
            discovery,
            tab="scholarships",
            query=row["title"],
            award_filters=AwardFilters(sort="name"),
        )
        assert exact["items"][0]["id"] == row["id"]
    for offset in (0, 20):
        matches = explore(
            discovery,
            tab="universities",
            country="China",
            degree="bachelor",
            subject="Computer Science",
            language="english",
            programme_offset=offset,
        )["items"]
        assert {row["university"]["university_id"] for row in matches[:2]} == {
            str(identity(f"university:{key}"))
            for key in ("cn-harbin-technology", "cn-northwestern-polytechnical")
        }
    wrong_degree = explore(
        discovery,
        tab="universities",
        country="China",
        degree="master",
        subject="Computer Science",
        language="english",
    )
    assert all(
        not row.get("tuition_waiver")
        for group in wrong_degree["items"]
        for row in group["matching_programmes"]
    )


def test_precise_award_save_reopens_and_is_idempotent(tmp_path: Path) -> None:
    selections = []
    saved_filter = {"tab": "scholarships", "award_ids": "none", "award_source_ids": "all"}
    with client(runtime(tmp_path)) as browser:
        assert (
            browser.get("/api/catalogue/explore", params=saved_filter).json()["data"]["total"] == 0
        )
        for query in ("NPU President Scholarship · First Prize", "西北工业大学校长奖学金 · 一等奖"):
            payload = browser.get(
                "/api/catalogue/explore", params={"tab": "scholarships", "query": query}
            ).json()["data"]
            assert payload["total"] == 1
            award = payload["items"][0]
            selection = {
                "kind": "scholarship",
                "university_id": award["university_id"],
                "title": award["title"],
                "url": award["url"],
                "source_url": award["source_url"],
            }
            response = browser.post("/api/source-bookmarks", json=selection)
            assert response.status_code == 200
            selections.append(response.json()["data"])
        assert selections[0] == selections[1]
        snapshot = selections[0]["snapshot"]
        assert snapshot["title_en"] == "NPU President Scholarship · First Prize"
        assert snapshot["title_zh"] == "西北工业大学校长奖学金 · 一等奖"
        assert snapshot["checked_on"] == "2026-12-17"
        assert browser.get("/api/saved").json()["data"] == []
        saved = browser.get("/api/catalogue/explore", params=saved_filter).json()["data"]
        assert saved["total"] == 1 and saved["items"][0]["id"] == award["id"]
        hit = browser.get(
            "/api/catalogue/explore",
            params={
                "tab": "scholarships",
                "query": "Harbin Institute of Technology",
            },
        ).json()["data"]["items"]
        general = next(row for row in hit if row["opportunity_id"])
        union = browser.get(
            "/api/catalogue/explore",
            params={
                **saved_filter,
                "award_ids": general["opportunity_id"],
            },
        ).json()["data"]
        assert union["total"] == 2
        assert {row["title"] for row in union["items"]} == {general["title"], award["title"]}
        empty = browser.get(
            "/api/catalogue/explore",
            params={
                **saved_filter,
                "award_source_ids": "none",
            },
        ).json()["data"]
        assert empty["total"] == 0
        assert browser.get("/api/source-bookmarks/counts").json()["data"] == {
            "programme": 0,
            "scholarship": 1,
        }
    with client(runtime(tmp_path)) as fresh:
        assert fresh.get("/api/source-bookmarks").json()["data"] == selections[:1]
        assert fresh.get("/api/catalogue/explore", params=saved_filter).json()["data"] == saved
        target = selections[0]["bookmark_id"]
        assert (
            fresh.delete(f"/api/source-bookmarks/{target}?expected_revision=1").status_code == 200
        )
        assert fresh.get("/api/catalogue/explore", params=saved_filter).json()["data"]["total"] == 0


def test_scope_filters_survive_optional_detail_failure(
    discovery: DiscoveryService,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(profile):
        raise OSError("Optional snapshot unavailable")

    monkeypatch.setattr(catalogue_explore, "read_scholarship_details", unavailable)
    result = explore(
        discovery,
        tab="scholarships",
        query="NPU President Scholarship First Prize",
        award_filters=AwardFilters(levels=frozenset({"bachelor"}), known_level=True, days=180),
    )
    assert result["total"] == 1
    row = result["items"][0]
    assert row["details_status"] == "unavailable" and row["details"] is None
    assert row["reviewed_programme"]["intake"] == "2027/2028"
    assert row["scope_levels"] == ["bachelor"]
    assert row["closes_on"] == "2027-05-20"
