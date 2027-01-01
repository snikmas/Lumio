"""Validate public directory snapshots and preserve the existing preparation catalogue."""

import json
from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import (
    PROGRAMME_ID,
    UNIVERSITY_ID,
    universities,
)
from study_abroad.infrastructure.sources.programme_directory import (
    ACADEMIC_UNIT_DATA_PATH,
    DATA_PATH,
    AcademicUnitDirectory,
    ProgrammeDirectory,
    read_academic_units,
    read_programme_directory,
)


def test_checked_in_snapshots_use_known_universities_and_valid_attribution():
    profiles = {profile.university_id: profile for profile in universities()}
    for directory in (DATA_PATH, ACADEMIC_UNIT_DATA_PATH):
        snapshot_ids = {identity(f"university:{path.stem}") for path in directory.glob("*.json")}
        assert snapshot_ids <= profiles.keys()
        assert {
            key for key, profile in profiles.items()
            if profile.coverage_status == "selected_programmes"
        } <= snapshot_ids
    for profile in profiles.values():
        programmes = read_programme_directory(profile)
        units = read_academic_units(profile)
        # Institution identity and directory coverage are separate: a general
        # major list does not turn into a verified applicant preparation route.
        if profile.coverage_status == "selected_programmes":
            assert programmes.programmes, profile.name
            assert units.units, profile.name


@pytest.fixture
def snapshot():
    return {
        "schema_version": 1,
        "key": "manchester",
        "sources": [
            {
                "key": "courses",
                "label": "International courses",
                "url": "https://www.manchester.ac.uk/study/",
                "checked_on": "2026-11-19",
                "coverage": "partial",
                "scope": "One course in the international directory.",
                "audience": "international",
            }
        ],
        "programmes": [
            {
                "name": "Histoire de l’art",
                "level": "master",
                "unit": "School of Arts, Languages and Cultures",
                "languages": ["French"],
                "url": None,
                "source_key": "courses",
            }
        ],
    }


@pytest.mark.parametrize(
    "defect", ["host", "unlinked", "coverage", "university", "audience", "admissions_host"]
)
def test_directory_rejects_misleading_or_untrusted_data(tmp_path, snapshot, defect):
    profile = next(item for item in universities() if item.university_id == UNIVERSITY_ID)
    if defect == "host":
        snapshot["programmes"][0]["url"] = "https://manchester.ac.uk.example/course"
    elif defect == "unlinked":
        snapshot["programmes"][0]["source_key"] = "missing"
    elif defect == "coverage":
        snapshot["sources"][0]["coverage"] = "linked"
    elif defect == "audience":
        snapshot["sources"][0]["audience"] = "guaranteed_eligible"
    elif defect == "admissions_host":
        snapshot["sources"][0].update(
            audience="general",
            international_admissions={"url": "https://other.example/", "scope": "Test scope"},
        )
    else:
        snapshot["key"] = "oxford"
    (tmp_path / "manchester.json").write_text(json.dumps(snapshot))
    with pytest.raises(ValueError):
        read_programme_directory(profile, tmp_path)


def test_general_source_can_link_an_official_international_admissions_policy(tmp_path, snapshot):
    profile = next(item for item in universities() if item.university_id == UNIVERSITY_ID)
    evidence = {
        "url": "https://www.manchester.ac.uk/study/international/",
        "scope": "General course list with separate policy for international applicants.",
    }
    snapshot["sources"][0].update(audience="general", international_admissions=evidence)
    (tmp_path / "manchester.json").write_text(json.dumps(snapshot))
    directory = read_programme_directory(profile, tmp_path)
    assert directory.sources[0].international_admissions.model_dump(mode="json") == evidence
    assert len(directory.programmes) == 1


def test_directory_reads_isolate_the_cache_and_pick_up_updated_source_data(tmp_path, snapshot):
    profile = next(item for item in universities() if item.university_id == UNIVERSITY_ID)
    path = tmp_path / "manchester.json"
    path.write_text(json.dumps(snapshot))
    read_programme_directory(profile, tmp_path).programmes.clear()
    assert len(read_programme_directory(profile, tmp_path).programmes) == 1

    snapshot["programmes"].append({**snapshot["programmes"][0], "name": "Music"})
    replacement = tmp_path / "new.json"
    replacement.write_text(json.dumps(snapshot))
    replacement.replace(path)
    assert len(read_programme_directory(profile, tmp_path).programmes) == 2


@pytest.fixture
def academic_snapshot():
    return {
        "schema_version": 1,
        "key": "manchester",
        "sources": [
            {
                "key": "structure",
                "label": "Academic structure",
                "url": "https://www.manchester.ac.uk/about/structure/",
                "checked_on": "2026-11-19",
                "coverage": "partial",
                "scope": "Verified institutions and their parent organisations.",
            }
        ],
        "units": [
            {
                "name": "Faculty of Humanities",
                "kind": "faculty",
                "url": None,
                "source_key": "structure",
                "parent": None,
            },
            {
                "name": "School of Arts, Languages and Cultures",
                "kind": "school",
                "url": None,
                "source_key": "structure",
                "parent": "Faculty of Humanities",
            },
        ],
    }


@pytest.mark.parametrize("error", ["cycle", "parent", "unattributed", "host", "duplicate"])
def test_academic_hierarchy_rejects_invalid_links(tmp_path, academic_snapshot, error):
    first, second = academic_snapshot["units"]
    if error == "cycle":
        first["parent"] = second["name"]
    elif error == "parent":
        second["parent"] = "Unverified unit"
    elif error == "unattributed":
        first["source_key"] = "missing"
    elif error == "host":
        first["url"] = "https://manchester.ac.uk.other.example/"
    else:
        academic_snapshot["units"].append(dict(first))
    path = tmp_path / "manchester.json"
    path.write_text(json.dumps(academic_snapshot))
    profile = next(item for item in universities() if item.university_id == UNIVERSITY_ID)
    with pytest.raises(ValueError):
        read_academic_units(profile, tmp_path)


def test_academic_alternate_host_is_exact_and_university_scoped(tmp_path, academic_snapshot):
    profiles = {profile.university_id: profile for profile in universities()}
    indiana = profiles[identity("university:indiana")]
    academic_snapshot["key"] = "indiana"
    source = academic_snapshot["sources"][0]
    source["url"] = "https://luddy.iu.edu/about/index.html"
    school, department = academic_snapshot["units"]
    school.update(name="Luddy School of Informatics, Computing, and Engineering", kind="school")
    department.update(
        name="Department of Computer Science", kind="department", parent=school["name"]
    )
    path = tmp_path / "indiana.json"
    path.write_text(json.dumps(academic_snapshot))
    assert len(read_academic_units(indiana, tmp_path).units) == 2

    source["url"] = "https://unverified.luddy.iu.edu/about/index.html"
    path.write_text(json.dumps(academic_snapshot))
    with pytest.raises(ValueError):
        read_academic_units(indiana, tmp_path)

    academic_snapshot["key"] = "manchester"
    source["url"] = "https://luddy.iu.edu/about/index.html"
    (tmp_path / "manchester.json").write_text(json.dumps(academic_snapshot))
    with pytest.raises(ValueError):
        read_academic_units(profiles[UNIVERSITY_ID], tmp_path)


def test_directory_api_keeps_multilingual_rows_and_selected_route_independent(
    tmp_path, monkeypatch, snapshot, academic_snapshot
):
    directory_path = tmp_path / "directory"
    directory_path.mkdir()
    (directory_path / "manchester.json").write_text(json.dumps(snapshot))
    academic_path = tmp_path / "academic_units"
    academic_path.mkdir()
    (academic_path / "manchester.json").write_text(json.dumps(academic_snapshot))
    monkeypatch.setattr(
        "study_abroad.api.discovery.read_programme_directory",
        lambda profile: read_programme_directory(profile, directory_path),
    )
    monkeypatch.setattr(
        "study_abroad.infrastructure.sources.programme_directory.DATA_PATH", directory_path
    )
    monkeypatch.setattr(
        "study_abroad.api.discovery.read_academic_units",
        lambda profile: read_academic_units(profile, academic_path),
    )
    with client(runtime(tmp_path)) as c:
        api_path = "/api/catalogue/universities"
        response = c.get(f"{api_path}/{UNIVERSITY_ID}/programme-directory")
        payload = response.json()["data"]
        academic = AcademicUnitDirectory.model_validate(payload.pop("academic_units"))
        directory = ProgrammeDirectory.model_validate(payload)
        assert academic.units[1].parent == academic.units[0].name
        assert directory.sources[0].audience == "international"
        assert directory.sources[0].coverage == "partial"
        assert directory.programmes[0].name == "Histoire de l’art"
        assert directory.programmes[0].languages == ["French"]
        assert response.status_code == 200
        university = c.get(f"{api_path}/{UNIVERSITY_ID}").json()["data"]
        assert university["programme_ids"] == [str(PROGRAMME_ID)]
        schools = c.get(api_path).json()["data"]
        manchester = next(item for item in schools if item["university_id"] == str(UNIVERSITY_ID))
        assert manchester["programme_directory_count"] == 1
        assert manchester["programme_count"] == 1
        assert c.get(f"{api_path}/{uuid4()}/programme-directory").status_code == 404
        oxford = identity("university:oxford")
        assert c.get(f"{api_path}/{oxford}/programme-directory").json()["data"] == {
            "sources": [],
            "programmes": [],
            "academic_units": {"sources": [], "units": []},
        }

        academic_snapshot["units"][0]["parent"] = academic_snapshot["units"][1]["name"]
        invalid = academic_path / "invalid.json"
        invalid.write_text(json.dumps(academic_snapshot))
        invalid.replace(academic_path / "manchester.json")
        after = c.get(f"{api_path}/{UNIVERSITY_ID}/programme-directory")
        assert after.status_code == 200
        assert after.json()["data"]["academic_units"] is None
        assert after.json()["data"]["programmes"] == payload["programmes"]


@pytest.mark.parametrize("unavailable", [False, True])
def test_directory_includes_reviewed_routes_without_an_explore_query(
    tmp_path, monkeypatch, unavailable
):
    if unavailable:

        def unavailable_directory(profile):
            raise OSError("Synthetic directory failure")

        monkeypatch.setattr(
            "study_abroad.api.discovery.read_programme_directory", unavailable_directory
        )

    university = identity("university:cn-harbin-technology")
    with client(runtime(tmp_path)) as c:
        response = c.get(f"/api/catalogue/universities/{university}/programme-directory")
        assert response.status_code == 200
        data = response.json()["data"]
        assert data.get("directory_unavailable", False) is unavailable
        if unavailable:
            assert not data["programmes"]
        routes = data["reviewed_programmes"]
        assert {row["levels"][0]: row["languages"] for row in routes} == {
            "bachelor": ["English"],
            "master": ["Chinese", "English"],
        }
        assert {tuple(row["levels"]) for row in routes} == {("bachelor",), ("master",)}
        assert any(row.get("preparation_route") for row in routes)
        assert any(row.get("tuition_waiver") for row in routes)
