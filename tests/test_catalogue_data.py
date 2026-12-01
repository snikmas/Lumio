"""Public source imports, independent university identity and exact runtime policy."""

import json
from collections import Counter
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from test_browser_workspace import client, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.domain.academic_display import academic_names, requirement_translations
from study_abroad.domain.discovery import CatalogueDetails
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.catalogue_data import (
    DATA_PATH,
    load_catalogue,
    validate_catalogue,
)
from study_abroad.infrastructure.sources.maintained_catalogue import (
    PROGRAMME_ID,
    UNIVERSITY_ID,
    entries,
    universities,
)


def test_every_profile_has_real_indexed_programme_and_checked_funding():
    profiles, records = universities(), entries()
    assert len(profiles) >= 50
    assert len({row.university_id for row in profiles}) == len(profiles)
    assert len({row.name.casefold() for row in profiles}) == len(profiles)
    validate_catalogue(profiles, records)
    degrees = Counter(row.target.qualification for row in records if row.kind == "programme")
    assert all(degrees[degree] >= 2 for degree in ("bachelor", "master", "phd"))
    assert len({row.country for row in profiles}) >= 10
    for profile in profiles:
        if profile.coverage_status == "institution_directory":
            assert not profile.degree_offerings and not profile.subject_areas
            continue
        programmes = [
            row
            for row in records
            if row.kind == "programme" and row.university_id == profile.university_id
        ]
        assert programmes
        assert profile.name_zh and profile.name_zh == academic_names()[profile.name]
        assert str(profile.funding_directory_url) in {str(e.url) for e in profile.evidence}
        assert profile.coverage_status == "selected_programmes"
        assert profile.coverage_note
        for row in programmes:
            assert row.target.programme and row.evidence
            assert row.name in academic_names()
            assert all(r.text in requirement_translations() for r in row.catalogue.requirements)
            assert row.catalogue.coverage_note
            if row.catalogue.verification_level == "directory_snapshot":
                assert row.target.intake is None
                assert row.catalogue.deadline is None
                assert row.catalogue.costs == []


def test_reimport_preserves_identity_across_title_and_checked_date_change(tmp_path):
    before_profiles, before = load_catalogue()
    data = json.loads(DATA_PATH.read_text())
    data["profiles"][0]["programme"] = "Corrected official title"
    data["profiles"][0]["programme_source"]["checked_at"] = "2026-11-18T00:00:00+00:00"
    updated = tmp_path / "catalogue.json"
    updated.write_text(json.dumps(data))
    after_profiles, after = load_catalogue(updated)
    assert before[0].opportunity_id == after[0].opportunity_id
    assert before_profiles[0].university_id == after_profiles[0].university_id
    assert before[0].name != after[0].name


@pytest.mark.parametrize("defect", ["duplicate", "provenance", "foreign_host"])
def test_import_rejects_invalid_public_data(tmp_path, defect):
    data = json.loads(DATA_PATH.read_text())
    if defect == "duplicate":
        data["profiles"].append(data["profiles"][0])
    elif defect == "provenance":
        del data["profiles"][0]["programme_source"]
    else:
        data["profiles"][0]["funding_source"]["url"] = "https://unrelated.example/funding"
    path = tmp_path / "invalid.json"
    path.write_text(json.dumps(data))
    with pytest.raises((ValueError, ValidationError)):
        load_catalogue(path)


def test_validator_rejects_orphans_and_crossed_programme_link():
    profiles, records = universities(), entries()
    original = records[0]
    orphan = original.model_copy(update={"university_id": uuid4()})
    with pytest.raises(ValueError, match="university"):
        validate_catalogue(profiles, [orphan])
    bad_details = original.catalogue.model_copy(update={"funding_ids": [PROGRAMME_ID]})
    wrong = original.model_copy(update={"catalogue": bad_details})
    with pytest.raises(ValueError, match="Funding link"):
        validate_catalogue(profiles, [wrong, *records[1:]])


@pytest.mark.parametrize("field", ["candidate_url", "application_url"])
@pytest.mark.parametrize("url", ["https://unrelated.example/claim", "http://www.chevening.org/"])
def test_award_import_rejects_untrusted_candidate_and_application_destinations(field, url):
    profiles, records = universities(), entries()
    award = next(row for row in records if row.name == "Chevening Scholarship")
    corrupted = award.model_dump(mode="json")
    if field == "candidate_url":
        corrupted["target"][field] = url
    else:
        corrupted["scholarship"][field] = url
    replacement = Opportunity.model_validate(corrupted)
    # Official evidence remains intact; each displayed/apply URL is checked independently.
    assert replacement.evidence == award.evidence
    changed = [
        replacement if row.opportunity_id == award.opportunity_id else row for row in records
    ]
    with pytest.raises(ValueError, match="Award links"):
        validate_catalogue(profiles, changed)


def test_funding_provider_and_benefit_are_independent_and_never_inferred(tmp_path):
    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    awards = service.search(kind="scholarship")
    assert len(awards) >= 6
    assert {row.catalogue.provider_category for row in awards} == {
        "university",
        "external",
        "government",
        "consortium",
    }
    full = service.search(funding="tuition_and_living")
    assert full
    assert all(row.catalogue.benefit_type == "full" for row in full)
    assert not any("Discount" in row.name for row in full)
    tuition_only = service.search(funding="full_tuition")
    assert all(row.catalogue.benefit_type != "full" for row in tuition_only)
    assert len(service.search(provider_category="university", kind="scholarship")) == 10
    independent = [row for row in awards if row.university_id is None]
    assert len(independent) >= 3
    assert any("Copernicus" in row.name for row in independent)
    assert all(row.catalogue.provider_name and row.catalogue.provider_url for row in independent)
    assert len(service.universities()) == 165  # Providers never masquerade as universities.
    details = tuition_only[0].catalogue.model_dump()
    with pytest.raises(ValidationError, match="discount"):
        CatalogueDetails.model_validate({**details, "benefit_type": "tuition_discount"})


def test_runtime_capability_uses_selected_host_even_when_first_record_is_enabled():
    workspace = SimpleNamespace(
        chat=SimpleNamespace(route="live", policy={"source_hosts": ["www.manchester.ac.uk"]})
    )
    service = DiscoveryService(workspace)
    assert service.preparation_capability(PROGRAMME_ID)["available"]
    assert service.preparation_capability(PROGRAMME_ID)["reason"] is None
    other = next(
        row for row in service.search(kind="programme") if row.university_id != UNIVERSITY_ID
    )
    assert not service.preparation_capability(other.opportunity_id)["available"]
    assert service.preparation_capability(other.opportunity_id)["reason"] == (
        "The programme's official source host is not enabled for this runtime."
    )
    assert not service.preparation_capability()["available"]
    with pytest.raises(ChatError, match="no longer"):
        service.preparation_capability(uuid4())
    workspace.chat.route = "fixture"
    listing = service.listing(kind="programme", limit=100)
    for hint in (listing["preparation"], listing["preparation_by_id"][str(PROGRAMME_ID)]):
        assert hint["mode"] == "fixture"
        assert hint["available"] is False
        assert hint["reason"] == (
            "离线样例模式无法研究目录中的真实项目。可在「探索」的「手动准备」中试用标注的样例。"
        )


def test_linked_award_filters_match_same_record_and_include_its_programme(tmp_path):
    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    matched = service.search(provider_category="university", benefit_type="tuition_discount")
    assert PROGRAMME_ID in {item.opportunity_id for item in matched}
    programme = service.get(PROGRAMME_ID)
    independent_full = next(
        item
        for item in service.search(kind="scholarship")
        if item.catalogue.provider_category == "government"
    )
    service.catalogue[PROGRAMME_ID] = programme.model_copy(
        update={
            "catalogue": programme.catalogue.model_copy(
                update={
                    "funding_ids": [
                        *programme.catalogue.funding_ids,
                        independent_full.opportunity_id,
                    ]
                }
            )
        }
    )
    assert PROGRAMME_ID not in {
        item.opportunity_id
        for item in service.search(provider_category="university", benefit_type="full")
    }
    assert PROGRAMME_ID not in {
        item.opportunity_id
        for item in service.search(provider_category="university", funding="tuition_and_living")
    }


def test_university_metadata_does_not_come_from_first_programme(tmp_path):
    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    original = service.get(PROGRAMME_ID)
    service.catalogue[PROGRAMME_ID] = original.model_copy(
        update={
            "target": original.target.model_copy(update={"institution": "Temporary route label"})
        }
    )
    profile = next(
        row for row in service.universities() if row["university_id"] == str(UNIVERSITY_ID)
    )
    assert profile["name"] == "The University of Manchester"
    assert profile["programme_ids"] == [str(PROGRAMME_ID)]


def test_http_paging_filters_and_exact_capability_map(tmp_path):
    with client(runtime(tmp_path)) as c:
        pages, offset = [], 0
        while offset is not None:
            page = c.get(f"/api/catalogue?limit=7&offset={offset}").json()["data"]
            pages.extend(row["opportunity_id"] for row in page["entries"])
            assert set(page["preparation_by_id"]) == {
                row["opportunity_id"] for row in page["entries"]
            }
            offset = page["next_offset"]
        assert len(pages) == page["total_count"] == len(set(pages))
        filtered = c.get("/api/catalogue?kind=scholarship&provider_category=university")
        assert filtered.json()["data"]["total_count"] == 10
        assert c.get("/api/catalogue?limit=101").status_code == 422
        assert c.get("/api/catalogue?offset=-1").status_code == 422
        assert c.get("/api/catalogue?benefit_type=fully_funded").status_code == 422
        assert c.get("/api/catalogue?provider_category=fake").status_code == 422
