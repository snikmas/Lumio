"""Public funding details retain award identity and source authority through the API."""

import json

import pytest
from pydantic import HttpUrl
from test_browser_workspace import client, runtime

from study_abroad.api import discovery
from study_abroad.application import catalogue_explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources import scholarship_details
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import entries, universities
from study_abroad.infrastructure.sources.scholarship_details import (
    DATA_PATH,
    read_scholarship_details,
)
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory


def profile(key):
    return next(p for p in universities() if p.university_id == identity(f"university:{key}"))


def test_all_details_join_known_awards_and_preserve_cache_isolation():
    payload = json.loads(DATA_PATH.read_text())
    rows = [row for p in universities() for row in read_scholarship_details(p)]
    # Two exact reviewed tiers are derived from the same source as their programme offers.
    reviewed = [row for row in rows if "programme_url" in row.reviewed_facts.get("scope", {})]
    assert len(reviewed) == 2
    assert len(rows) == len(payload["awards"]) + len(reviewed) > 0
    peking = profile("cn-peking")
    original = read_scholarship_details(peking)[0].model_dump(mode="json")
    changed = read_scholarship_details(peking)[0]
    changed.reviewed_facts["benefit"] = "Caller mutation"
    changed.provenance[0].facts["benefit"] = "Nested caller mutation"
    assert read_scholarship_details(peking)[0].model_dump(mode="json") == original


def test_detail_index_is_shared_by_universities_and_refreshes_with_the_file(tmp_path, monkeypatch):
    import os

    payload = json.loads(DATA_PATH.read_text())
    original = payload["awards"]
    payload["awards"] = original[:2]
    path = tmp_path / "details.json"
    path.write_text(json.dumps(payload))
    calls = []

    def tracked_identity(key):
        calls.append(key)
        return identity(key)

    monkeypatch.setattr(scholarship_details, "identity", tracked_identity)
    for university in universities():
        read_scholarship_details(university, path)
    assert len(calls) == 2
    for university in universities():
        read_scholarship_details(university, path)
    assert len(calls) == 2

    previous_mtime = path.stat().st_mtime_ns
    payload["awards"] = original[:3]
    path.write_text(json.dumps(payload))
    os.utime(path, ns=(previous_mtime + 1_000_000, previous_mtime + 1_000_000))
    count = sum(len(read_scholarship_details(row, path)) for row in universities())
    assert count == 3
    assert len(calls) == 5


@pytest.mark.parametrize(
    "tamper", [
        "wrong_university", "unlisted_award", "foreign_source", "unsupported_facts",
        "conflicting_context", "conflicting_destination",
    ]
)
def test_details_reject_misattribution_and_untrusted_sources(tmp_path, tamper):
    payload = json.loads(DATA_PATH.read_text())
    row = next(r for r in payload["awards"] if r["university_id"] == "cn-peking")
    payload["awards"] = [row]
    key = "cn-peking"
    if tamper == "wrong_university":
        row["university_id"] = key = "cn-tsinghua"
    elif tamper == "unlisted_award":
        row["title"] = "Award not present in the university directory"
    elif tamper == "foreign_source":
        row["provenance"][0]["url"] = "https://pku.edu.cn.example.org/award"
    elif tamper == "conflicting_context":
        row["scope_note"] = "Different eligibility from the maintained listing"
    elif tamper == "conflicting_destination":
        row["destination_is_external"] = True
        row["destination_country"] = "Canada"
    else:
        row["reviewed_facts"]["benefit"] = "Invented benefit without source evidence"
    path = tmp_path / "details.json"
    path.write_text(json.dumps(payload))
    with pytest.raises(ValueError):
        read_scholarship_details(profile(key), path)


def test_directory_api_exposes_facts_and_preserves_awards_when_details_fail(tmp_path, monkeypatch):
    with client(runtime(tmp_path)) as c:
        university_id = identity("university:cn-peking")
        path = f"/api/catalogue/universities/{university_id}/scholarship-directory"
        before = c.get(path).json()["data"]
        assert before["details_status"] == "available"
        assert before["details"][0]["provenance"]
        assert before["details"][0]["reviewed_facts"]

        def unavailable(_profile):
            raise ValueError("Invalid public detail snapshot")

        monkeypatch.setattr(discovery, "read_scholarship_details", unavailable)
        after = c.get(path).json()["data"]
        assert after["awards"] == before["awards"]
        assert after["details"] == []
        assert after["details_status"] == "unavailable"


@pytest.mark.parametrize("details_failure", ["missing", "invalid"])
def test_explore_preserves_destination_scope_and_dates_when_optional_details_fail(
    monkeypatch, details_failure
):
    auckland = profile("auckland")
    service = DiscoveryService(None, catalogue=[], university_profiles=[auckland])
    params = {"tab": "scholarships", "query": "Yenching"}
    found = catalogue_explore.explore(service, country="China", **params)["items"]
    assert len(found) == 1
    award = found[0]
    assert award["country"] == "China"
    assert award["listing_country"] == "New Zealand"
    assert award["university_id"] == str(auckland.university_id)
    assert "Peking University" in award["scope_note"]
    assert award["destination_is_external"] is True
    assert award["checked_on"] == award["details"]["checked_on"] == "2026-12-05"
    assert award["details_status"] == "available"
    assert catalogue_explore.explore(service, country="New Zealand", **params)["total"] == 0

    # A matching curated opportunity must not reintroduce the listing country after filtering.
    template = next(row for row in entries() if row.kind == "scholarship")
    curated = template.model_copy(update={
        "name": award["title"],
        "university_id": auckland.university_id,
        "target": template.target.model_copy(update={
            "candidate_url": HttpUrl(award["url"]), "country": "New Zealand",
        }),
    })
    service = DiscoveryService(None, catalogue=[curated], university_profiles=[auckland])
    assert catalogue_explore.explore(service, country="New Zealand", **params)["total"] == 0
    linked = catalogue_explore.explore(service, country="China", **params)["items"][0]
    assert linked["opportunity_id"] == str(curated.opportunity_id)
    assert linked["country"] == "China"

    directory = read_scholarship_directory(auckland)
    baseline = directory.awards[0]
    assert baseline.checked_on is None
    originals = catalogue_explore.explore(
        service, tab="scholarships", query=baseline.title
    )["items"]
    original = next(row for row in originals if row["url"] == str(baseline.url))
    assert original["checked_on"] == directory.checked_on.isoformat()

    def unavailable(_profile):
        if details_failure == "missing":
            return []
        raise ValueError("Invalid public detail snapshot")

    monkeypatch.setattr(catalogue_explore, "read_scholarship_details", unavailable)
    degraded = catalogue_explore.explore(service, country="China", **params)["items"][0]
    for field in (
        "country", "listing_country", "university_id", "checked_on", "scope_note",
        "call_status", "destination_is_external",
    ):
        assert degraded[field] == award[field]
    assert degraded["details"] is None
    assert degraded["details_status"] == (
        "not_indexed" if details_failure == "missing" else "unavailable"
    )
    assert catalogue_explore.explore(service, country="New Zealand", **params)["total"] == 0
