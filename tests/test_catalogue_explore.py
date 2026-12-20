from datetime import date
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from study_abroad.api.discovery import create_discovery_router
from study_abroad.application import catalogue_explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import entries, universities
from study_abroad.infrastructure.sources.programme_directory import (
    DirectoryProgramme,
    DirectorySource,
    ProgrammeDirectory,
)
from study_abroad.infrastructure.sources.scholarship_directory import (
    ListedScholarship,
    ScholarshipDirectory,
    ScholarshipSource,
)


def test_university_query_degree_and_subject_match_one_programme(monkeypatch):
    profile = universities()[0].model_copy(
        update={
            "name": "Northbridge",
            "name_zh": "北桥大学",
            "country": "Canada",
            "city": "Kingston",
        }
    )
    source = DirectorySource(
        key="courses",
        url="https://example.edu/programmes",
        label="Programmes",
        checked_on=date(2026, 11, 27),
        coverage="partial",
        scope="Source lists degree routes",
    )
    programme = {
        "url": "https://example.edu/science",
        "languages": [],
        "unit": None,
        "source_key": source.key,
    }
    rows = [
        DirectoryProgramme(
            name="Computer Science",
            level="bachelor",
            campus="Southbank",
            applicant_scope="domestic_only",
            admissions_note="2026 listing; intake suspended in 2027.",
            **programme,
        ),
        DirectoryProgramme(name="History", level="master", **programme),
        DirectoryProgramme(
            name="Mountain Heritage", level="bachelor", additional_levels=["master"], **programme
        ),
    ]
    monkeypatch.setattr(
        catalogue_explore,
        "read_programme_directory",
        lambda profile, **kwargs: ProgrammeDirectory(sources=[source], programmes=rows),
    )
    search = DiscoveryService(None, catalogue=[], university_profiles=[profile])
    params = {"tab": "universities", "country": "ca"}
    mismatch = catalogue_explore.explore(
        search, query="北桥大学 Computer Science", degree="master", subject="CS", **params
    )
    assert mismatch["total"] == 0
    assert mismatch["facets"]["subjects"] == ["Computer Science", "History"]
    assert mismatch["facets"]["degrees"] == ["bachelor", "master"]

    match = catalogue_explore.explore(
        search, query="北桥大学 计算机科学", degree="bachelor", subject="CS", **params
    )["items"][0]
    assert match["university"]["name"] == "Northbridge"
    assert match["programme_contributed_match"] is True
    for identity_only in (
        "Kingston",
        "Northbridge",
        "北桥大学",
        "Canada",
        "Canada Northbridge",
        "",
    ):
        item = catalogue_explore.explore(search, query=identity_only, **params)["items"][0]
        assert item["programme_contributed_match"] is False
    for query_only in (
        "Southbank",
        "Kingston Computer Science",
        "Northbridge Computer Science",
        "Canada History",
    ):
        item = catalogue_explore.explore(search, query=query_only, **params)["items"][0]
        assert item["programme_contributed_match"] is True
        assert len(item["matching_programmes"]) == 1
    filtered = catalogue_explore.explore(search, query="Northbridge", degree="master", **params)
    assert filtered["items"][0]["programme_contributed_match"] is True
    assert match["matching_programmes"] == [
        {
            "name": "Computer Science",
            "name_en": None,
            "name_zh": None,
            "levels": ["bachelor"],
            "campus": "Southbank",
            "campus_aliases": [],
            "unit": None,
            "languages": [],
            "url": "https://example.edu/science",
            "source_url": "https://example.edu/programmes",
            "source_key": "courses",
            "applicant_scope": "domestic_only",
            "admissions_note": "2026 listing; intake suspended in 2027.",
            "checked_on": "2026-11-27",
            "source_scope": "Source lists degree routes",
            "opportunity_id": None,
        }
    ]
    untagged = catalogue_explore.explore(search, degree="master", query="Heritage", **params)
    assert untagged["items"][0]["matching_programmes"][0]["name"] == "Mountain Heritage"
    assert untagged["items"][0]["matching_programmes"][0]["campus"] is None


def test_same_official_link_does_not_merge_distinct_campuses(monkeypatch: MonkeyPatch) -> None:
    profile = universities()[0]
    original = next(item for item in entries() if item.kind == "programme")
    target = original.target.model_copy(update={"qualification": "master", "campus": "Shenzhen"})
    opportunity = original.model_copy(
        update={"university_id": profile.university_id, "target": target}
    )
    source = DirectorySource(
        key="courses",
        url=target.candidate_url,
        label="Programmes",
        checked_on=date(2026, 11, 27),
        coverage="partial",
        scope="Synthetic campus listings",
    )
    directory = ProgrammeDirectory(
        sources=[source],
        programmes=[
            DirectoryProgramme(
                name=opportunity.name,
                level="master",
                campus=campus,
                url=target.candidate_url,
                source_key=source.key,
                unit=None,
                languages=[],
            )
            for campus in ["Shenzhen", "Beijing"]
        ],
    )
    monkeypatch.setattr(catalogue_explore, "read_programme_directory", lambda *a, **kw: directory)
    service = DiscoveryService(None, catalogue=[opportunity], university_profiles=[profile])
    result = catalogue_explore.explore(service, tab="universities")
    rows = result["items"][0]["matching_programmes"]
    assert [(row["campus"], row["opportunity_id"]) for row in rows] == [
        ("Shenzhen", str(opportunity.opportunity_id)),
        ("Beijing", None),
    ]
    assert rows[0]["campus_aliases"] == ["深圳"]
    campus = catalogue_explore.explore(service, tab="universities", query="深圳")
    assert campus["items"][0]["matching_programmes"] == rows[:1]


def test_restrictions_apply_beyond_the_first_programme_preview(monkeypatch: MonkeyPatch) -> None:
    profile = universities()[0]
    original = next(item for item in entries() if item.kind == "programme")
    target = original.target.model_copy(update={"qualification": "master", "campus": "深圳校区"})
    source = DirectorySource(
        key="courses",
        url=target.candidate_url,
        label="Programmes",
        checked_on=date(2026, 11, 27),
        coverage="partial",
        scope="Synthetic campus listings",
    )
    courses = [
        DirectoryProgramme(
            name=f"Programme {index}",
            level="master",
            campus="深圳校区",
            url=target.candidate_url,
            source_key=source.key,
            unit=None,
            languages=[],
            applicant_scope=scope,
        )
        for index, scope in enumerate(
            [None] * 20 + ["domestic_only", "not_listed_for_international", None]
        )
    ]
    programmes = [
        original.model_copy(
            update={
                "university_id": profile.university_id,
                "target": target,
                "opportunity_id": uuid4(),
                "name": course.name,
            }
        )
        for course in courses[20:]
    ]
    directory = ProgrammeDirectory(sources=[source], programmes=courses)
    monkeypatch.setattr(catalogue_explore, "read_programme_directory", lambda *a, **kw: directory)
    service = DiscoveryService(None, catalogue=programmes, university_profiles=[profile])
    ids = [str(programme.opportunity_id) for programme in programmes]
    for offset in [0, 20]:
        group = catalogue_explore.explore(
            service, tab="universities", query="Shenzhen", programme_offset=offset
        )["items"][0]
        assert group["matching_programme_count"] == 23
        assert group["matching_opportunity_ids"] == ids
        assert group["restricted_opportunity_ids"] == ids[:2]
        assert group["indexed_campus_aliases"][ids[2]] == ["Shenzhen", "深圳"]
        row = group["matching_programmes"][0]
        assert row["campus"] == "深圳校区"
        assert row["campus_aliases"] == ["Shenzhen", "深圳"]
        assert row["opportunity_id"] == (ids[0] if offset else None)
    filtered = catalogue_explore.explore(service, tab="universities", query="Programme 22")
    assert filtered["items"][0]["restricted_opportunity_ids"] == []


def test_awards_keep_host_associations_and_independent_unknown_destination(monkeypatch):
    first, second = universities()[:2]
    first = first.model_copy(update={"country": "Canada"})
    second = second.model_copy(update={"country": "Germany"})
    source = ScholarshipSource(
        url="https://example.edu/funding", coverage="partial", note="Official funding list"
    )
    listing = ListedScholarship(
        title="Shared Travel Award",
        url="https://example.edu/shared",
        source_url=source.url,
        applicant_scope="uk_home_fee_status",
        not_expected_for_new_entrants_in="2026/27",
    )

    def read_directory(profile):
        return ScholarshipDirectory(
            university_id=str(profile.university_id),
            checked_on=date(2026, 11, 27),
            sources=[source],
            awards=[listing],
        )

    monkeypatch.setattr(catalogue_explore, "read_scholarship_directory", read_directory)
    award = next(item for item in entries() if item.name.startswith("Copernicus"))
    search = DiscoveryService(None, catalogue=[award], university_profiles=[first, second])
    params = {"tab": "scholarships", "query": "shared award"}
    page_one = catalogue_explore.explore(search, limit=1, **params)
    page_two = catalogue_explore.explore(search, offset=1, limit=1, degree="phd", **params)
    results = page_one["items"] + page_two["items"]
    assert page_one["total"] == page_two["total"] == 2
    assert len({item["id"] for item in results}) == 2
    assert {item["university_id"] for item in results} == {
        str(first.university_id),
        str(second.university_id),
    }
    assert all(item["applicant_scope"] == "uk_home_fee_status" for item in results)
    assert all(item["not_expected_for_new_entrants_in"] == "2026/27" for item in results)
    assert all(item["source_url"] == str(source.url) for item in results)

    canadian = catalogue_explore.explore(search, country="Canada", **params)
    assert canadian["items"][0]["university_id"] == str(first.university_id)
    joint_params = {"tab": "scholarships", "query": "Copernicus"}
    joint = catalogue_explore.explore(search, **joint_params)["items"][0]
    assert joint["country"] is None and joint["university_id"] is None
    assert joint["opportunity_id"] == str(award.opportunity_id)
    assert catalogue_explore.explore(search, country="Germany", **joint_params)["total"] == 0


def test_curated_joint_programme_without_synthetic_university():
    # Fixtures exercise independent programme identity without adding a fictitious institution.
    curated = next(item for item in entries() if item.kind == "programme")
    joint = curated.model_copy(
        update={
            "university_id": None,
            "name": "Consortium Engineering",
            "opportunity_id": uuid4(),
            "target": curated.target.model_copy(update={"campus": "Seaside"}),
        }
    )
    search = DiscoveryService(None, catalogue=[joint], university_profiles=[])
    result = catalogue_explore.explore(search, tab="universities", query="Consortium")
    assert result["total"] == 1
    assert result["items"][0]["university"] is None
    assert result["items"][0]["matching_programmes"][0]["campus"] == "Seaside"
    assert result["items"][0]["matching_programmes"][0]["opportunity_id"] == str(
        joint.opportunity_id
    )


def test_explore_route_uses_shipped_directories(tmp_path):
    app = FastAPI()
    runtime = SimpleNamespace(applications=SimpleNamespace(path=tmp_path / "workflow.sqlite3"))
    app.include_router(create_discovery_router(runtime))
    with TestClient(app) as api:
        url = "/api/catalogue/explore"

        def read(**params):
            response = api.get(url, params=params)
            assert response.status_code == 200, response.text
            return response.json()["data"]

        assert api.get(url, params={"tab": "universities", "limit": 101}).status_code == 422
        summaries = api.get("/api/catalogue/universities").json()["data"]
        aalto = next(school for school in summaries if school["name"] == "Aalto University")
        found = read(tab="universities", query="Aalto University")["items"][0]["university"]
        assert found["scholarship_directory_count"] == aalto["scholarship_directory_count"] > 0
        assert found["programme_directory_count"] == aalto["programme_directory_count"] > 0
        for city, alias in (("Espoo", "埃斯波"), ("Boston", "波士顿")):
            for tab in ("universities", "scholarships"):
                original = read(tab=tab, query=city, limit=100)
                translated = read(tab=tab, query=alias, limit=100)
                assert original["total"] == translated["total"] > 0
                assert original["items"] == translated["items"]
                if tab == "universities":
                    assert any(row["university"]["city"] == city for row in translated["items"])
                    assert any(
                        not programme["campus"]
                        for group in translated["items"]
                        for programme in group["matching_programmes"]
                    )
        uppsala = read(tab="universities", query="Palaeobiology PANGEA", degree="master")
        assert uppsala["total"] == 1
        university = uppsala["items"][0]
        assert university["university"]["university_id"] == str(identity("university:uppsala"))
        assert (
            university["matching_programmes"][0]["name"]
            == "Palaeobiology (PANGEA) - joint programme"
        )
        assert university["matching_programmes"][0]["opportunity_id"] is None

        university_id = university["university"]["university_id"]
        preview = read(tab="universities", university_id=university_id)["items"][0]
        more = read(tab="universities", university_id=university_id, programme_offset=20)["items"][
            0
        ]
        assert preview["matching_programme_count"] == more["matching_programme_count"] > 20
        assert len(preview["matching_programmes"]) == len(more["matching_programmes"]) == 20
        assert preview["matching_programmes"] != more["matching_programmes"]

        waterloo = read(
            tab="universities",
            country="ca",
            degree="master",
            subject="Computer Science",
            query="Waterloo Computer Science",
        )
        assert waterloo["total"] == 1
        assert waterloo["items"][0]["university"]["university_id"] == str(
            identity("university:waterloo")
        )

        english = read(tab="universities", query="Nursing", limit=100)
        chinese = read(tab="universities", query="护理", limit=100)
        assert english["items"] == chinese["items"]
        assert any(
            group["university"]["university_id"] == str(identity("university:edinburgh"))
            for group in chinese["items"]
        )

        manchester_ids = {item.name: str(item.opportunity_id) for item in entries()}
        programme_id = manchester_ids["MSc Advanced Computer Science"]
        award_id = manchester_ids["Manchester Alumni Loyalty Discount"]

        def programme(query):
            groups = read(tab="universities", query=query)["items"]
            return next(
                row
                for group in groups
                for row in group["matching_programmes"]
                if row["opportunity_id"] == programme_id
            )

        def award(query):
            rows = read(tab="scholarships", query=query)["items"]
            return next(row for row in rows if row["opportunity_id"] == award_id)

        assert programme("MSc Advanced Computer Science") == programme("高级计算机科学理学硕士")
        assert award("Manchester Alumni Loyalty Discount") == award("曼彻斯特大学校友学费优惠")

        all_awards = read(tab="scholarships", limit=2)
        assert all_awards["total"] > 21000 and len(all_awards["items"]) == 2
        destinations = all_awards["facets"]["countries"]
        assert "Germany" in destinations and "Multiple countries" not in destinations
        assert destinations == uppsala["facets"]["countries"]
        directory_award = next(row for row in all_awards["items"] if not row["opportunity_id"])
        named = read(tab="scholarships", query=directory_award["title"])
        assert directory_award in named["items"]
        assert read(tab="scholarships", query="Chevening", country="gb")["total"] >= 1
