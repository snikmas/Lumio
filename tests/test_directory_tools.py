"""Shared Explore discovery through Wren's actual chat tools; no live model or research."""

from datetime import date
from pathlib import Path

import pytest
from test_catalogue_memory_tools import configure_catalogue, runtime, send

from study_abroad.agent import directory_tools
from study_abroad.agent.catalogue_tools import build_catalogue_tools
from study_abroad.application import catalogue_explore
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.programme_directory import (
    DirectoryProgramme,
    DirectorySource,
    ProgrammeDirectory,
)


def synthetic_directory(monkeypatch, tmp_path):
    rt = runtime(tmp_path)
    default = DiscoveryService(BrowserWorkspace(rt))
    profile = next(iter(default.university_profiles.values()))
    source = DirectorySource(
        key="courses",
        url=str(profile.programme_directory_url),
        label="Programmes",
        checked_on=date(2026, 12, 2),
        coverage="partial",
        scope="Synthetic bachelor listing",
    )
    directory = ProgrammeDirectory(
        sources=[source],
        programmes=[
            DirectoryProgramme(
                name=f"Synthetic Cartography {index:02}",
                level="bachelor",
                url=f"https://example.edu/course/{index}",
                source_key="courses",
                unit=None,
                languages=["English"],
                applicant_scope="domestic_only" if index == 0 else None,
                admissions_note="Intake not verified" if index == 0 else None,
            )
            for index in range(23)
        ],
    )
    monkeypatch.setattr(catalogue_explore, "read_programme_directory", lambda *a, **kw: directory)
    monkeypatch.setattr(directory_tools, "read_programme_directory", lambda *a, **kw: directory)
    shared = configure_catalogue(rt, [], [profile])
    return rt, shared, profile, directory


def test_country_only_bachelor_chat_matches_explore_and_pages_programmes(monkeypatch, tmp_path):
    rt, shared, profile, _ = synthetic_directory(monkeypatch, tmp_path)
    chat = rt.create()["session_id"]
    request = {"tab": "universities", "country": profile.country}
    broad = send(rt, chat, "I only know the country", "explore_catalogue", {"request": request})
    expected = catalogue_explore.explore(
        shared, tab="universities", country=profile.country, limit=5
    )
    assert broad["ok"] and broad["data"]["items"] == expected["items"]
    assert broad["data"]["catalogue_coverage"] == expected["coverage"]
    first = send(
        rt,
        chat,
        "Show bachelor programmes",
        "explore_catalogue",
        {
            "request": {**request, "degrees": ["bachelor"], "languages": ["english"]},
        },
    )["data"]
    group = first["items"][0]
    assert group["matching_programme_count"] == 23
    assert len(group["matching_programmes"]) == 20
    row = group["matching_programmes"][0]
    assert row["opportunity_id"] is None
    assert row["applicant_scope"] == "domestic_only"
    assert row["admissions_note"] == "Intake not verified"
    page = send(
        rt,
        chat,
        "Next programmes",
        "explore_catalogue",
        {
            "request": {
                **request,
                "degrees": ["bachelor"],
                "university_id": str(profile.university_id),
                "programme_offset": 20,
            }
        },
    )["data"]
    assert len(page["items"][0]["matching_programmes"]) == 3
    beyond = send(
        rt,
        chat,
        "Beyond end",
        "explore_catalogue",
        {
            "request": {
                **request,
                "offset": 100_000,
            }
        },
    )["data"]
    assert beyond["items"] == [] and beyond["total"] == 1
    assert beyond["next_offset"] is None
    assert "not an exhaustive or live search" in first["coverage"]
    assert rt.applications.list() == [] and shared.saved_catalogue() == []


def test_exact_directory_detail_retains_restrictions_and_sources(monkeypatch, tmp_path):
    rt, _, profile, directory = synthetic_directory(monkeypatch, tmp_path)
    chat = rt.create()["session_id"]
    row = directory.programmes[0]
    detail = send(
        rt,
        chat,
        "Can I apply to this?",
        "get_directory_detail",
        {
            "university_id": str(profile.university_id),
            "kind": "programme",
            "name": row.name,
            "url": str(row.url),
        },
    )
    assert detail["ok"]
    assert detail["data"]["record"] == row.model_dump(mode="json")
    assert detail["data"]["sources"] == [directory.sources[0].model_dump(mode="json")]
    missing = send(
        rt,
        chat,
        "Read missing",
        "get_directory_detail",
        {
            "university_id": str(profile.university_id),
            "kind": "programme",
            "name": "missing",
        },
    )
    assert not missing["ok"]
    assert rt.applications.list() == []


def test_award_discovery_uses_same_directory_filters_and_pagination(tmp_path):
    rt = runtime(tmp_path)
    shared = DiscoveryService(BrowserWorkspace(rt))
    chat = rt.create()["session_id"]
    baseline = send(
        rt,
        chat,
        "Show awards in China",
        "explore_catalogue",
        {
            "request": {"tab": "scholarships", "country": "China", "limit": 1},
        },
    )["data"]
    baseline_expected = catalogue_explore.explore(
        shared,
        tab="scholarships",
        country="China",
        limit=1,
    )
    assert baseline["items"] == baseline_expected["items"]
    assert baseline["total"] == baseline_expected["total"]
    request = {
        "tab": "scholarships",
        "country": "China",
        "award_levels": ["bachelor"],
        "award_international": True,
        "award_methods": ["unknown"],
        "limit": 1,
    }
    result = send(
        rt,
        chat,
        "Help me find a bachelor award",
        "explore_catalogue",
        {
            "request": request,
        },
    )["data"]
    expected = catalogue_explore.explore(
        shared,
        tab="scholarships",
        country="China",
        limit=1,
        award_filters=catalogue_explore.AwardFilters(
            levels=frozenset({"bachelor"}),
            international=True,
            methods=frozenset({"unknown"}),
        ),
    )
    assert result["items"] == expected["items"] and result["total"] == expected["total"]
    assert result["total"] > 1 and result["next_offset"] == 1
    row = result["items"][0]
    assert row["source_url"] and row["checked_on"]
    assert "do not establish eligibility" in result["coverage"]
    second = send(
        rt,
        chat,
        "Next award",
        "explore_catalogue",
        {
            "request": {**request, "offset": 1},
        },
    )["data"]
    assert second["items"][0]["id"] != row["id"]
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    "patch",
    [
        {"limit": 26},
        {"offset": -1},
        {"degrees": ["fake"]},
        {"award_days": 366},
        {"award_known_level": "false"},
        {"limit": True},
        {"tab": "unknown"},
        {"university_id": "fake"},
        {"extra": 1},
    ],
)
def test_discovery_argument_boundaries_reject_invalid_filters(tmp_path, patch):
    rt = runtime(tmp_path)
    tools = build_catalogue_tools(BrowserWorkspace(rt), DiscoveryService(BrowserWorkspace(rt)))
    tool = next(item for item in tools if item.name == "explore_catalogue")
    result = tool.invoke({"request": {"tab": "universities", **patch}})
    assert result["ok"] is False


def test_directory_ambiguity_requires_exact_target_and_unavailable_data_is_visible(
    monkeypatch,
    tmp_path,
):
    rt, _, profile, directory = synthetic_directory(monkeypatch, tmp_path)
    original = directory.programmes[0]
    directory.programmes.append(original.model_copy(update={"level": "master"}))
    chat = rt.create()["session_id"]
    args = {
        "university_id": str(profile.university_id),
        "kind": "programme",
        "name": original.name,
        "url": str(original.url),
    }
    ambiguous = send(rt, chat, "Tell me about this programme", "get_directory_detail", args)
    assert ambiguous["error"]["code"] == "directory_choice_required"
    chosen = send(
        rt,
        chat,
        "Read bachelor route",
        "get_directory_detail",
        {
            **args,
            "level": "bachelor",
        },
    )
    assert chosen["ok"] and chosen["data"]["record"]["level"] == "bachelor"

    def unavailable(*args, **kwargs):
        raise OSError("private filesystem details must not leak")

    monkeypatch.setattr(directory_tools, "read_programme_directory", unavailable)
    failure = send(rt, chat, "Read again", "get_directory_detail", args)
    assert failure["error"]["code"] == "directory_unavailable"
    assert "private filesystem" not in str(failure)
    assert rt.applications.list() == []


def test_directory_detail_requires_exact_campus_for_ambiguous_programmes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    rt, shared, profile, directory = synthetic_directory(monkeypatch, tmp_path)
    first = directory.programmes[0].model_copy(update={"campus": "北京校区"})
    second = first.model_copy(update={"campus": "深圳校区", "applicant_scope": None})
    directory.programmes[0] = first
    directory.programmes.append(second)
    chat = rt.create()["session_id"]
    args = {
        "university_id": str(profile.university_id),
        "kind": "programme",
        "name": first.name,
        "url": str(first.url),
        "level": first.level,
    }
    ambiguous = send(rt, chat, "Read this listing", "get_directory_detail", args)
    assert ambiguous["error"]["code"] == "directory_choice_required"
    assert "campus" in ambiguous["error"]["message"]
    for selected in [first, second]:
        detail = send(
            rt,
            chat,
            "Read this campus",
            "get_directory_detail",
            {**args, "campus": selected.campus},
        )
        assert detail["ok"]
        assert detail["data"]["record"] == selected.model_dump(mode="json")
        assert detail["data"]["sources"] == [directory.sources[0].model_dump(mode="json")]
    alias = send(rt, chat, "Read an alias", "get_directory_detail", {**args, "campus": "Shenzhen"})
    assert alias["error"]["code"] == "opportunity_not_found"
    assert rt.applications.list() == [] and shared.saved_catalogue() == []


def test_wren_accepts_every_explore_language_together():
    languages = [
        "chinese", "dutch", "english", "finnish", "french", "german",
        "italian", "japanese", "portuguese", "spanish", "swedish",
    ]
    query = directory_tools.DirectoryQuery(tab="universities", languages=languages)
    assert query.languages == languages
