from datetime import date

import pytest

from study_abroad.application import catalogue_explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.programme_filters import programme_languages
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.programme_directory import (
    DirectoryProgramme,
    DirectorySource,
    ProgrammeDirectory,
)


@pytest.mark.parametrize(
    ("recorded", "expected"),
    [
        (["English"], {"english"}),
        (["英文 / 中文 English/Chinese"], {"english", "chinese"}),
        (["中文 /英文CN/EN"], {"english", "chinese"}),
        (["中英双语"], {"english", "chinese"}),
        (["中日双语"], {"chinese", "japanese"}),
        (["中文（HSK5）"], {"chinese"}),
        (["博士学位：学制 4年 Doctor's degree: 4 years education"], set()),
        ([], set()),
    ],
)
def test_only_recorded_language_tags_establish_a_language(recorded, expected):
    assert programme_languages(recorded) == expected


def test_programme_filters_apply_before_preview_and_university_pagination(monkeypatch):
    profiles = [
        profile.model_copy(update={"country": country, "name": name})
        for profile, country, name in zip(
            universities()[:3],
            ["China", "Canada", "Germany"],
            ["Alpha", "Beta", "Gamma"],
            strict=True,
        )
    ]
    source = DirectorySource(
        key="courses",
        url="https://example.edu/courses",
        label="Courses",
        checked_on=date(2026, 12, 12),
        coverage="partial",
        scope="Synthetic test routes",
    )

    def row(name, level, languages):
        return DirectoryProgramme(
            name=name,
            level=level,
            languages=languages,
            unit=None,
            source_key="courses",
            url="https://example.edu/course",
        )

    directory = ProgrammeDirectory(
        sources=[source],
        programmes=[
            *[row(f"Route {index}", "bachelor", ["Chinese"]) for index in range(25)],
            row("Computer Science", "master", ["英文 English"]),
            row("History", "bachelor", ["Chinese"]),
            row("Computer Science", "phd", []),
        ],
    )
    monkeypatch.setattr(
        catalogue_explore, "read_programme_directory", lambda *args, **kw: directory
    )
    service = DiscoveryService(None, catalogue=[], university_profiles=profiles)
    params = {
        "tab": "universities",
        "country": "China,Canada",
        "subject": "CS,History",
        "degree": "master,phd",
        "language": "english",
    }
    result = catalogue_explore.explore(service, **params)
    assert result["total"] == 2
    assert [item["university"]["name"] for item in result["items"]] == ["Alpha", "Beta"]
    for group in result["items"]:
        assert group["matching_programme_count"] == 1
        assert group["matching_programmes"][0]["name"] == "Computer Science"
        assert group["matching_programmes"][0]["levels"] == ["master"]
    assert catalogue_explore.explore(service, **{**params, "degree": "bachelor"})["total"] == 0
    assert catalogue_explore.explore(service, **{**params, "subject": "History"})["total"] == 0
    assert catalogue_explore.explore(service, **{**params, "degree": "phd"})["total"] == 0
    page = catalogue_explore.explore(service, offset=1, limit=1, **params)
    assert page["total"] == 2 and page["items"] == result["items"][1:]
    assert result["total"] == sum(
        catalogue_explore.explore(service, **{**params, "country": country})["total"]
        for country in ["China", "Canada"]
    )


def test_comma_in_reviewed_subject_is_not_a_second_filter() -> None:
    subject = "Arts, Humanities and Social Sciences"
    assert catalogue_explore.subject_choices(subject) == (subject,)
    assert catalogue_explore.subject_choices(subject + "|History") == (subject, "History")
    assert catalogue_explore.subject_choices("CS,History") == ("CS", "History")
