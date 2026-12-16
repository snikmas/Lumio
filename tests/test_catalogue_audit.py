"""Use the maintained public route and directory projections, without a workspace."""

from datetime import date

from study_abroad.application.catalogue_explore import explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.hit_portal_route import AWARD, INTAKE, PROGRAMME, ROUTE_ID
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.scholarship_details import (
    dated_directory,
    read_scholarship_details,
    scholarship_closing,
)
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory


def test_named_preparation_is_discoverable_by_subject_degree_and_year():
    service = DiscoveryService(None)
    hit = identity("university:cn-harbin-technology")
    for query in ("Computer Science", "计算机科学", f"{PROGRAMME} {INTAKE}"):
        page = explore(
            service,
            tab="universities",
            country="China",
            university_id=hit,
            query=query,
            degree="master",
            subject="Computer Science",
        )
        assert page["total"] == 1
        rows = page["items"][0]["matching_programmes"]
        prepared = [row for row in rows if row.get("preparation_route")]
        assert len(prepared) == 1
        assert prepared[0]["preparation_route"] == ROUTE_ID
        assert prepared[0]["intake"] == INTAKE
        assert prepared[0]["levels"] == ["master"]
    other = explore(service, tab="universities", university_id=hit, degree="bachelor")
    assert not any(row.get("preparation_route") for row in other["items"][0]["matching_programmes"])


def test_award_closing_in_search_and_directory_matches_its_exact_detail():
    service = DiscoveryService(None)
    hit = identity("university:cn-harbin-technology")
    profile = service.university_profiles[hit]
    details = read_scholarship_details(profile)
    directory = read_scholarship_directory(profile)
    dated = dated_directory(directory, details)
    item = next(row for row in dated.awards if row.title == AWARD)
    detail = next(row for row in details if row.title == AWARD)
    assert item.closes_on == date(2027, 4, 20)
    result = explore(service, tab="scholarships", query=AWARD, country="China")
    match = next(row for row in result["items"] if row["title"] == AWARD)
    assert match["closes_on"] == item.closes_on.isoformat()
    assert scholarship_closing(item, detail, date(2027, 5, 31)) is None
    assert (
        scholarship_closing(
            None, detail.model_copy(update={"reviewed_facts": {"closes_on": "2027-02-30"}})
        )
        is None
    )
