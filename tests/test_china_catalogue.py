"""China institution identity, scoped funding and persistent discovery contracts."""

from collections import Counter
from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.catalogue_data import validate_catalogue
from study_abroad.infrastructure.sources.china_catalogue import (
    DATA,
    InstitutionSnapshot,
    china_award_snapshots,
    china_awards,
    china_universities,
    identity,
)
from study_abroad.infrastructure.sources.maintained_catalogue import entries, universities
from study_abroad.infrastructure.sources.programme_directory import read_programme_directory


def test_historical_211_groups_reconcile_without_duplicate_campuses_or_985():
    data = InstitutionSnapshot.model_validate_json((DATA / "china_universities.json").read_bytes())
    assert len(data.profiles) == 115
    groups = Counter(row.historical_name for row in data.profiles)
    assert len(groups) == 112
    assert {name: count for name, count in groups.items() if count > 1} == {
        "中国矿业大学": 2,
        "中国石油大学": 2,
        "中国地质大学": 2,
    }
    assert sum("985" in row.designations for row in data.profiles) == 39
    assert all("211" in row.designations for row in data.profiles)
    assert groups["华北电力大学"] == 1
    assert sum(row.military for row in data.profiles) == 3
    corrupted = data.model_dump(mode="json")
    corrupted["profiles"][-1] = corrupted["profiles"][0]
    with pytest.raises(ValueError, match="distinct institutions"):
        InstitutionSnapshot.model_validate(corrupted)


def test_institution_only_records_have_no_invented_admission_or_programmes():
    profiles = china_universities()
    for profile in profiles:
        assert profile.coverage_status == "institution_directory"
        assert profile.degree_offerings == profile.subject_areas == []
        assert profile.admissions_url is profile.programme_directory_url is None
        assert profile.funding_directory_url is None
        assert profile.funding_coverage == "unassessed"
        assert any("moe.gov.cn" in str(source.url) for source in profile.evidence)
    assert len(universities()) == 165
    assert len([row for row in entries() if row.kind == "programme"]) == 50
    validate_catalogue(universities(), entries())


def test_china_locations_are_sourced_and_do_not_conflate_city_with_campus():
    profiles = {row.university_id: row for row in china_universities()}
    assert len(profiles) == 115
    assert all(row.city and row.city != "China" for row in profiles.values())
    assert profiles[identity("university:cn-hebei-technology")].city == "Tianjin"
    assert profiles[identity("university:cn-china-mining-xuzhou")].city == "Xuzhou"
    assert profiles[identity("university:cn-china-mining-beijing")].city == "Beijing"
    assert profiles[identity("university:cn-northwest-af")].city == "Yangling"
    snapshot = InstitutionSnapshot.model_validate_json(
        (DATA / "china_universities.json").read_bytes()
    )
    for row in snapshot.profiles:
        profile = profiles[identity(f"university:{row.key}")]
        assert profile.city == row.city
        assert row.city_source_url and row.city_checked_at
        assert profile.degree_offerings == []
        assert all("wikipedia.org" not in str(source.url) for source in profile.evidence)



@pytest.mark.parametrize("country", ["China", "中国", "Mainland China", "CN"])
def test_china_search_includes_institutions_without_implying_degree_fit(country):
    service = DiscoveryService(None)
    result = explore(service, tab="universities", country=country, limit=100)
    assert result["total"] == 115
    assert explore(service, tab="universities", country=country, query="985")["total"] == 39
    assert explore(service, tab="universities", country=country, query="北京大学")["total"] == 1
    # A sourced directory can add degree listings while the profile remains an
    # institution identity record, without inventing application-ready routes.
    assert all(
        item["university"]["country"] == "China"
        for item in explore(service, tab="universities", country=country, degree="master")["items"]
    )


def test_institution_http_detail_and_save_survive_restart(tmp_path):
    uid = identity("university:cn-peking")
    with client(runtime(tmp_path)) as c:
        profiles = c.get("/api/catalogue/universities").json()["data"]
        assert len([row for row in profiles if row["country"] == "China"]) == 115
        details = c.get(f"/api/catalogue/universities/{uid}")
        assert details.status_code == 200
        assert details.json()["data"]["programme_ids"] == []
        assert details.json()["data"]["award_count"] == 1
        indexed = c.get(f"/api/catalogue/universities/{uid}/programme-directory").json()["data"]
        profile = next(row for row in china_universities() if row.university_id == uid)
        expected = read_programme_directory(profile).model_dump(mode="json")
        assert indexed["programmes"] == expected["programmes"]
        assert indexed["sources"] == expected["sources"]
        assert c.put(f"/api/saved/universities/{uid}").status_code == 200
        assert c.put(f"/api/saved/universities/{uuid4()}").status_code == 404
    with client(runtime(tmp_path)) as restarted:
        assert [
            row["university_id"] for row in restarted.get("/api/saved/universities").json()["data"]
        ] == [str(uid)]


def test_award_scope_dates_and_bilingual_bindings_are_preserved():
    specs = china_award_snapshots()
    assert Counter(row.level for row in specs) == {
        "national": 3,
        "host_network": 1,
        "provincial": 4,
        "municipal": 4,
        "university": 7,
    }
    records = [row for row in entries() if row.target.country == "China"]
    assert len(records) == 19
    for row in records:
        assert row.kind == "scholarship" and row.name_en and row.name_zh
        assert row.target.qualification is None and row.scholarship.qualification is None
        assert row.scholarship.consideration_state == "unassessed"
        assert row.catalogue.verification_level == "directory_snapshot"
    by_key = {spec.key: row for spec, row in zip(specs, china_awards(), strict=True)}
    assert by_key["cas-anso-2027"].university_id is None
    assert "USTC or UCAS" in by_key["cas-anso-2027"].catalogue.applicable_scope
    assert str(by_key["cas-anso-2027"].catalogue.deadlines[0].date) == "2027-02-28"
    assert by_key["guangdong-government-scut"].catalogue.deadlines[0].date is None
    assert "Past application call" in by_key["cqu-president-2026"].scholarship.note
    assert by_key["fujian-government-xmu-2027"].university_id == identity("university:cn-xiamen")
    assert by_key["fujian-government-xmu-2027"].scholarship.benefits[0].period == "academic_year"
    assert by_key["jiangsu-jasmine-seu"].scholarship.benefits[0].period is None
    assert str(by_key["hit-international"].catalogue.deadlines[0].date) == "2027-04-20"
    assert "no current open round" not in by_key["hit-international"].scholarship.note


def test_reviewed_reference_hosts_do_not_allow_unrelated_award_destinations():
    awards = china_awards()
    original = awards[0]
    changed = original.model_dump(mode="json")
    changed["target"]["candidate_url"] = "https://unrelated.example/"
    from study_abroad.domain.workflow import Opportunity

    changed = Opportunity.model_validate(changed)
    with pytest.raises(ValueError, match="official provider"):
        validate_catalogue(universities(), [changed, *awards[1:]])
