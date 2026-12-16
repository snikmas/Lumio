"""Synthetic failures stay attributed to a directory and recover on the next read."""

from datetime import date
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from study_abroad.api import discovery as discovery_api
from study_abroad.application import catalogue_explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.programme_directory import (
    DirectoryProgramme,
    DirectorySource,
    ProgrammeDirectory,
)

LANGUAGES = (
    "english",
    "chinese",
    "french",
    "german",
    "japanese",
    "italian",
    "swedish",
    "finnish",
    "dutch",
    "spanish",
    "portuguese",
)


def synthetic_directory():
    return ProgrammeDirectory(
        sources=[
            DirectorySource(
                key="courses",
                label="Synthetic courses",
                url="https://example.edu/courses",
                checked_on=date(2026, 12, 16),
                coverage="partial",
                scope="Synthetic recovery coverage",
            )
        ],
        programmes=[
            DirectoryProgramme(
                name="Computer Science",
                level="master",
                unit=None,
                languages=[language],
                source_key="courses",
                url=None,
            )
            for language in (*LANGUAGES, "中日双语", "Not recorded")
        ],
    )


@pytest.mark.parametrize("language", LANGUAGES)
def test_every_recorded_language_is_available_and_filters_the_same_programme(monkeypatch, language):
    profile = universities()[0]
    monkeypatch.setattr(
        catalogue_explore, "read_programme_directory", lambda *args, **kwargs: synthetic_directory()
    )
    service = DiscoveryService(None, catalogue=[], university_profiles=[profile])
    result = catalogue_explore.explore(
        service, tab="universities", language=language, degree="master", subject="CS"
    )
    assert set(result["facets"]["languages"]) == set(LANGUAGES)
    assert result["total"] == 1
    assert result["items"][0]["matching_programme_count"] == (
        2 if language in {"chinese", "japanese"} else 1
    )
    assert all(row["levels"] == ["master"] for row in result["items"][0]["matching_programmes"])
    assert (
        catalogue_explore.explore(
            service, tab="universities", language=language, degree="bachelor"
        )["total"]
        == 0
    )
    combined = catalogue_explore.explore(service, tab="universities", language="chinese,japanese")
    assert combined["items"][0]["matching_programme_count"] == 3


@pytest.mark.parametrize(
    "failure",
    [OSError("Unreadable synthetic directory"), ValueError("Invalid synthetic directory")],
)
@pytest.mark.parametrize("tab", ["universities", "scholarships"])
def test_directory_failure_returns_labelled_partial_results_and_recovers(
    monkeypatch, tmp_path, failure, tab
):
    profiles = universities()[:2]
    service = DiscoveryService(None, catalogue=[], university_profiles=profiles)
    monkeypatch.setattr(discovery_api, "DiscoveryService", lambda workspace: service)
    monkeypatch.setattr(
        catalogue_explore, "read_programme_directory", lambda *args, **kwargs: synthetic_directory()
    )
    monkeypatch.setattr(catalogue_explore, "read_scholarship_directory", lambda profile: None)
    attribute = (
        "read_programme_directory" if tab == "universities" else "read_scholarship_directory"
    )
    original = getattr(catalogue_explore, attribute)
    damaged = True

    def read(profile, **kwargs):
        if damaged and profile.university_id == profiles[0].university_id:
            raise failure
        return original(profile, **kwargs)

    monkeypatch.setattr(catalogue_explore, attribute, read)
    app = FastAPI()
    runtime = SimpleNamespace(applications=SimpleNamespace(path=tmp_path / "workflow.sqlite3"))
    app.include_router(discovery_api.create_discovery_router(runtime))
    with TestClient(app) as api:
        response = api.get("/api/catalogue/explore", params={"tab": tab, "language": "english"})
        assert response.status_code == 200, response.text
        result = response.json()["data"]
        assert result["coverage"] == {
            "complete": False,
            "unavailable_sources": [
                {
                    "university_id": str(profiles[0].university_id),
                    "university_name": profiles[0].name,
                    "directory": "programmes" if tab == "universities" else "scholarships",
                }
            ],
        }
        if tab == "universities":
            assert result["total"] == 1
            assert result["items"][0]["university"]["university_id"] == str(
                profiles[1].university_id
            )
        damaged = False
        recovered = api.get("/api/catalogue/explore", params={"tab": tab, "language": "english"})
        assert recovered.status_code == 200
        assert recovered.json()["data"]["coverage"] == {"complete": True, "unavailable_sources": []}
        if tab == "universities":
            assert recovered.json()["data"]["total"] == 2
