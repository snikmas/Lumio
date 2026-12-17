"""Directory research leads are durable, private and separate from linked opportunities."""

import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from test_browser_workspace import client, runtime

from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.domain.json_data import JsonObject

PATH = "/api/source-bookmarks"
EXPLORE = "/api/catalogue/explore"


def manchester(browser: TestClient) -> list[JsonObject]:
    results = browser.get(
        EXPLORE,
        params={
            "tab": "universities",
            "query": "Manchester Computer Science",
            "degree": "bachelor",
        },
    ).json()["data"]["items"]
    university = next(item for item in results if "Manchester" in item["university"]["name"])
    names = {"Computer Science (BSc)", "Computer Science with Industrial Experience (BSc)"}
    return [
        {
            "kind": "programme",
            "university_id": university["university"]["university_id"],
            "title": row["name"],
            "url": row["url"],
            "source_url": row["source_url"],
            "source_key": row["source_key"],
            "campus": row["campus"],
            "levels": row["levels"],
            "unit": row["unit"],
            "languages": row["languages"],
        }
        for row in university["matching_programmes"]
        if row["name"] in names
    ]


def test_save_reopen_and_restore_separate_sources(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    with client(runtime(workspace)) as browser:
        assert browser.get(PATH).json()["data"] == []
        courses = manchester(browser)
        assert len(courses) == 2
        awards = browser.get(EXPLORE, params={"tab": "scholarships"}).json()["data"]
        assert awards["facets"]["indexed_amount_count"] == 0
        award = next(item for item in awards["items"] if not item["opportunity_id"])
        payload = {
            "kind": "scholarship",
            "title": award["title"],
            "university_id": award["university_id"],
            "url": award["url"],
            "source_url": award["source_url"],
        }
        for selection in [*courses, payload]:
            receipt = browser.post(PATH, json=selection).json()["data"]
            assert "note" not in receipt
            assert browser.post(PATH, json=selection).json()["data"] == receipt
            assert receipt["snapshot"]["selection"]["url"] == selection["url"]
            assert receipt["snapshot"]["institution"]
        assert receipt["snapshot"]["checked_on"] == award["checked_on"]
        target = f"{PATH}/{receipt['bookmark_id']}"
        change = {"expected_revision": 1, "note": "private sentinel"}
        updated = browser.put(target + "/note", json=change).json()["data"]
        assert updated["revision"] == 2
        assert browser.put(target + "/note", json={**change, "note": ""}).status_code == 409
        assert browser.delete(target + "?expected_revision=1").status_code == 409
        assert browser.get(PATH + "/counts").json()["data"] == {"programme": 2, "scholarship": 1}
        assert "private sentinel" not in browser.get(PATH).text
        assert "private sentinel" not in browser.post(PATH, json=payload).text
        assert browser.get("/api/saved").json()["data"] == []
        assert browser.get("/api/funding-comparisons").json()["data"] == []
        assert browser.get("/api/deadline-notifications").json()["data"]["watched_saved_ids"] == []

    with client(runtime(workspace)) as fresh:
        saved = fresh.get(PATH + "?include_notes=true").json()["data"]
        assert len(saved) == 3
        assert updated in saved
        assert {item["snapshot"]["selection"]["url"] for item in saved} == {
            course["url"] for course in courses
        } | {award["url"]}

    archive = tmp_path / "archive.zip"
    backup(workspace, archive, stopped=True)
    restored = tmp_path / "restored"
    restore(archive, restored)
    with client(runtime(restored)) as fresh:
        assert fresh.get(PATH + "?include_notes=true").json()["data"] == saved
        assert fresh.delete(target + "?expected_revision=2").json() == {"ok": True, "data": None}
        assert len(fresh.get(PATH).json()["data"]) == 2
        assert (
            fresh.post(PATH, json=payload).json()["data"]["bookmark_id"] != receipt["bookmark_id"]
        )
        assert fresh.delete(target + "?expected_revision=2").status_code == 409


def test_reject_forged_source_and_damaged_archive(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    with client(runtime(workspace)) as browser:
        course = manchester(browser)[0]
        for patch in [
            {"url": "javascript:alert(1)"},
            {"checked_on": "2027-03-01"},
            {"note": "private"},
        ]:
            assert browser.post(PATH, json={**course, **patch}).status_code == 422
        for patch in [{"url": "https://example.invalid/"}, {"campus": "Other"}, {"title": "Fake"}]:
            assert browser.post(PATH, json={**course, **patch}).status_code == 404
        assert browser.get(PATH).json()["data"] == []
        assert browser.post(PATH, json=course).status_code == 200
    database = workspace / "applications.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    with pytest.raises(RuntimeError, match="Saved source bookmarks exist"):
        command.downgrade(config, "0021_funding_comparisons")
    with sqlite3.connect(database) as db:
        db.execute("UPDATE source_bookmarks SET source_id = ?", ("0" * 64,))
    with pytest.raises(ArchiveError):
        backup(workspace, tmp_path / "bad.zip", stopped=True)
