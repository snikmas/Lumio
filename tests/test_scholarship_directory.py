from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.scholarship_directory import (
    DATA_PATH,
    ScholarshipDirectory,
    read_scholarship_directory,
    scholarship_directory_counts,
)


def test_all_scholarship_snapshots_match_university_profiles_and_counts():
    profiles = universities()
    counts = scholarship_directory_counts(profiles)
    assert {identity(f"university:{p.stem}") for p in DATA_PATH.glob("*.json")} == counts.keys()
    for profile in profiles:
        directory = read_scholarship_directory(profile)
        if directory is None:
            assert profile.coverage_status == "institution_directory"
            assert profile.university_id not in counts
            continue
        assert counts[profile.university_id] == len(directory.awards)


def test_npu_exchange_award_keeps_its_restriction_in_discovery_and_funding(tmp_path):
    university_id = identity("university:cn-northwestern-polytechnical")
    title = "西北工业大学优秀国际交流生奖学金"
    with client(runtime(tmp_path)) as c:
        directory = c.get(f"/api/catalogue/universities/{university_id}/scholarship-directory")
        listing = next(row for row in directory.json()["data"]["awards"] if row["title"] == title)
        assert listing["applicant_scope"] == "exchange_only"
        search = c.get("/api/catalogue/explore", params={"tab": "scholarships", "query": title})
        award = next(row for row in search.json()["data"]["items"] if row["title"] == title)
        assert award["university_id"] == str(university_id)
        assert award["applicant_scope"] == "exchange_only"


def test_reject_unattributed_award_and_cross_university_urls(tmp_path):
    profile = next(p for p in universities() if p.university_id == identity("university:anu"))
    snapshot = read_scholarship_directory(profile).model_dump(mode="json")
    snapshot["awards"][0]["source_url"] = "https://other.example/"
    with pytest.raises(ValueError, match="identify its listing source"):
        ScholarshipDirectory.model_validate(snapshot)
    snapshot["awards"][0]["source_url"] = snapshot["sources"][0]["url"]
    snapshot["awards"][0]["url"] = "https://alberta.academicworks.ca/opportunities/123"
    (tmp_path / "anu.json").write_text(
        ScholarshipDirectory.model_validate(snapshot).model_dump_json()
    )
    with pytest.raises(ValueError, match="official HTTPS hosts"):
        read_scholarship_directory(profile, tmp_path)


def test_catalogue_cards_and_university_detail_match_award_directory(tmp_path):
    with client(runtime(tmp_path)) as c:
        base = "/api/catalogue/universities"
        schools = c.get(base).json()["data"]
        university = next(
            p for p in schools if p["university_id"] == str(identity("university:anu"))
        )
        path = f"{base}/{university['university_id']}"
        awards = c.get(f"{path}/scholarship-directory").json()["data"]["awards"]
        assert awards and all(row["source_url"] for row in awards)
        assert university["scholarship_directory_count"] == len(awards)
        assert c.get(path).json()["data"]["scholarship_directory_count"] == len(awards)
        assert c.get(f"{base}/{uuid4()}/scholarship-directory").status_code == 404
