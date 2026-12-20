"""Workspace comparisons use protected HTTP, persistent storage and scripted Wren reads."""

import json
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from test_browser_workspace import act, client, create, runtime, view
from test_catalogue_memory_tools import send

from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.domain.json_data import JsonObject, json_object

PATH = "/api/funding-comparisons"


def comparison(campus: str = "Shanghai", award: str = "University Award") -> JsonObject:
    url = "https://school.example.invalid/science"
    return {
        "route": {
            "id": json.dumps(
                ["college", None, "Science", "bachelor", campus, "", "directory", url]
            ),
            "universityId": "college",
            "university": "College A",
            "country": "China",
            "aliases": [],
            "title": "Science",
            "url": url,
            "level": "bachelor",
            "campus": campus,
            "intake": "",
            "location": "Shanghai",
            "checked": "2026-11-11",
            "deadline": "2027-03-01",
            "terms": ["English required"],
            "linked": [],
            "hasDirectory": True,
            "tuition": [],
            "supportedTuition": False,
        },
        "intake": "September 2027",
        "programmeOffset": 20,
        "award": {
            "title": award,
            "id": award,
            "url": "https://school.example.invalid/award",
            "checked": "2026-11-12",
            "deadline": "2027-02-01",
            "linked": False,
            "terms": ["Requires nomination"],
        },
        "openQuestions": ["Is this campus eligible?"],
        "nextCheck": "Check nomination by 2027-02-01",
    }


def estimate() -> JsonObject:
    return {
        "currency": "CNY",
        "years": "",
        "later": "",
        "renewed": "",
        "upfront": "",
        "prerequisite": "",
        "decision": "",
        "deposit": "",
        "payment": "",
        "lines": {
            kind: {
                "cost": "45000" if kind == "tuition" else "",
                "coverage": "unknown",
                "benefit": "",
            }
            for kind in ("tuition", "housing", "food", "travel", "insurance", "other")
        },
    }


def test_explicit_save_reopens_on_another_client_in_restored_workspace_and_wren(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    rt = runtime(workspace)
    with client(rt) as browser:
        assert browser.get(PATH).json()["data"] == []
        assert browser.get(PATH + "/dates").json()["data"] == []
        assert browser.get(PATH + "/count").json() == {"ok": True, "data": 0}
        payload = {"snapshot": comparison()}
        saved = browser.post(PATH, json=payload).json()["data"]
        assert browser.post(PATH, json=payload).json()["data"] == saved
        assert saved["snapshot"] == {
            **comparison(),
            "estimate": None,
            "estimateNeedsReview": False,
            "note": None,
        }
        assert browser.get("/api/saved").json()["data"] == []
        assert browser.get("/api/saved/universities").json()["data"] == []
        assert rt.applications.list() == []
    with client(runtime(workspace)) as second:
        assert second.get(PATH).json()["data"] == [saved]
        assert second.get(PATH + "/count").json() == {"ok": True, "data": 1}
        for change in [comparison("Beijing"), comparison(award="Second Award")]:
            assert second.post(PATH, json={"snapshot": change}).status_code == 200
        assert len(second.get(PATH).json()["data"]) == 3
    archive = tmp_path / "archive.zip"
    backup(workspace, archive, stopped=True)
    restored = tmp_path / "restored"
    restore(archive, restored)
    fresh = runtime(restored)
    with client(fresh) as browser:
        records = browser.get(PATH).json()["data"]
        assert saved in records
        assert browser.get(PATH + "/count").json() == {"ok": True, "data": 3}
    chat = fresh.create()["session_id"]
    data = send(
        fresh, chat, "Find my comparison", "list_saved_catalogue", {"scope": "funding_comparisons"}
    )["data"]
    assert data["total_count"] == 3
    assert [item["saved_at"] for item in data["entries"]] == [item["saved_at"] for item in records]
    lead = next(
        item["snapshot"]
        for item in data["entries"]
        if item["snapshot"]["route"]["campus"] == "Shanghai"
        and item["snapshot"]["award"]["title"] == "University Award"
    )
    for field in ("award", "intake", "openQuestions", "nextCheck"):
        assert lead[field] == comparison()[field]
    for field in ("title", "university", "url", "checked", "deadline", "campus", "level"):
        assert lead["route"][field] == json_object(comparison()["route"])[field]


@pytest.mark.parametrize(("note", "costs"), [(True, False), (False, True), (True, True)])
def test_each_private_field_requires_its_own_choice(
    tmp_path: Path, note: bool, costs: bool
) -> None:
    with client(runtime(tmp_path)) as browser:
        snapshot = comparison()
        if note:
            snapshot["note"] = "Private reason"
        if costs:
            snapshot["estimate"] = estimate()
        rejected = browser.post(PATH, json={"snapshot": snapshot})
        assert rejected.status_code == 422
        assert "Private reason" not in rejected.text and "45000" not in rejected.text
        assert browser.get(PATH).json()["data"] == []
        response = browser.post(
            PATH, json={"snapshot": snapshot, "includeCosts": costs, "includeNote": note}
        )
        assert response.status_code == 200, response.text
        assert browser.get(PATH + "/count").json() == {"ok": True, "data": 1}
        saved = browser.get(PATH).json()["data"][0]["snapshot"]
        assert saved["estimate"] == snapshot.get("estimate")
        assert saved["note"] == snapshot.get("note")


def reviewed_comparison() -> JsonObject:
    snapshot = comparison()
    route = json_object(snapshot["route"])
    route["intake"] = snapshot["intake"]
    route["id"] = json.dumps(
        [
            "college",
            None,
            "Science",
            "bachelor",
            "Shanghai",
            route["intake"],
            "directory",
            route["url"],
        ]
    )
    route["review"] = {
        "course": route["url"],
        "awardUrl": "https://school.example.invalid/award",
        "alternateName": "理学",
        "awardZh": "学费减免",
        "nextCheck": "Check application dates",
        "nextCheckZh": "核实申请日期",
        "terms": "Competitive",
        "termsZh": "竞争评选",
        "timeZone": "Asia/Shanghai",
        "batches": ["2026-12-31", "2027-02-28"],
    }
    snapshot["route"] = route
    return snapshot


def test_home_receives_original_reviewed_batches_even_without_an_award(tmp_path: Path) -> None:
    snapshot = reviewed_comparison()
    snapshot["award"] = None
    with client(runtime(tmp_path)) as browser:
        saved = browser.post(PATH, json={"snapshot": snapshot}).json()["data"]
        assert browser.get(PATH + "/dates").json()["data"] == [
            {
                "comparison_id": saved["comparison_id"],
                "university": "College A",
                "title": "Science",
                "title_zh": "理学",
                "intake": "September 2027",
                "award": None,
                "admission": "2027-03-01",
                "funding": None,
                "batches": ["2026-12-31", "2027-02-28"],
                "time_zone": "Asia/Shanghai",
            }
        ]


@pytest.mark.parametrize(("linked", "same_url"), [(False, True), (True, False), (True, True)])
def test_home_clock_is_scoped_to_the_reviewed_award(
    tmp_path: Path, linked: bool, same_url: bool
) -> None:
    snapshot = reviewed_comparison()
    award = json_object(snapshot["award"])
    award["linked"] = linked
    if not same_url:
        award["url"] = "https://school.example.invalid/other"
    snapshot["award"] = award
    with client(runtime(tmp_path)) as browser:
        saved = browser.post(PATH, json={"snapshot": snapshot})
        assert saved.status_code == 200
        [dates] = browser.get(PATH + "/dates").json()["data"]
        assert dates["time_zone"] == "Asia/Shanghai"
        assert dates.get("reviewed_award", False) is (linked and same_url)
        assert dates["title_zh"] == "理学"
        assert dates.get("award_zh") == ("学费减免" if linked and same_url else None)
        assert "url" not in dates


def test_home_receives_only_private_tasks_and_wren_cannot_read_them(tmp_path: Path) -> None:
    rt = runtime(tmp_path)
    dates = {"prerequisite": "2027-01-10", "deposit": "2027-01-12"}
    costs = {
        **estimate(),
        **dates,
        "upfront": "3000",
        "decision": "2027-03-10",
        "payment": "2027-04-10",
    }
    with client(rt) as browser:
        payload = {"snapshot": {**comparison(), "estimate": costs}, "includeCosts": True}
        assert browser.post(PATH, json=payload).status_code == 200
        [home] = browser.get(PATH + "/dates").json()["data"]
        assert {key: home[key] for key in dates} == dates
        assert {"estimate", "upfront", "decision", "payment", "note"}.isdisjoint(home)
    result = send(
        rt,
        rt.create()["session_id"],
        "Compare",
        "list_saved_catalogue",
        {"scope": "funding_comparisons"},
    )
    assert result["data"]["total_count"] == 1
    assert all(value not in str(result) for value in dates.values())


def test_wren_does_not_receive_private_workspace_fields(tmp_path: Path) -> None:
    rt = runtime(tmp_path)
    with client(rt) as browser:
        snapshot = {**comparison(), "estimate": estimate(), "note": "Private reason"}
        snapshot["route"] = {
            **json_object(snapshot["route"]),
            "tuition": [{"currency": "CNY", "amount": "45000"}],
        }
        saved = browser.post(
            PATH, json={"snapshot": snapshot, "includeNote": True, "includeCosts": True}
        )
        assert saved.status_code == 200
        assert browser.get(PATH + "/dates").json()["data"] == [
            {
                "comparison_id": saved.json()["data"]["comparison_id"],
                "university": "College A",
                "title": "Science",
                "intake": "September 2027",
                "award": "University Award",
                "admission": "2027-03-01",
                "funding": "2027-02-01",
                "batches": None,
                "time_zone": None,
            }
        ]
    chat = rt.create()["session_id"]
    result = send(
        rt,
        chat,
        "My saved funding comparison",
        "list_saved_catalogue",
        {"scope": "funding_comparisons"},
    )
    assert result["data"]["entries"][0]["snapshot"]["award"]["title"] == "University Award"
    projected = result["data"]["entries"][0]["snapshot"]
    assert "45000" not in str(projected) and "Private reason" not in str(result)


def test_invalid_snapshot_and_undeclared_data_never_persist(tmp_path: Path) -> None:
    with client(runtime(tmp_path)) as browser:
        for extra in [
            {"budget": 30000},
            {"sourceHistory": [{"note": "private"}]},
            {"openQuestions": []},
        ]:
            assert (
                browser.post(PATH, json={"snapshot": {**comparison(), **extra}}).status_code == 422
            )
        for patch in [
            {"checked": "2026-02-30"},
            {"campus": "other"},
            {"url": "javascript:alert(0)"},
            {"tuition": [{"currency": "CNY", "amount": "45000"}]},
        ]:
            snapshot = comparison()
            snapshot["route"] = {**json_object(snapshot["route"]), **patch}
            assert browser.post(PATH, json={"snapshot": snapshot}).status_code == 422
        assert browser.get(PATH).json()["data"] == []


def test_downgrade_and_archive_guard_comparison_history(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    with client(runtime(workspace)) as browser:
        assert browser.post(PATH, json={"snapshot": comparison()}).status_code == 200
    database = workspace / "applications.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    with pytest.raises(RuntimeError, match="Saved funding comparisons exist"):
        command.downgrade(config, "0020_gmail_pilot")
    with sqlite3.connect(database) as db:
        db.execute("UPDATE funding_comparisons SET comparison_id = ?", ("a" * 64,))
    with pytest.raises(ArchiveError):
        backup(workspace, tmp_path / "bad.zip", stopped=True)


@pytest.mark.parametrize(
    ("language", "question", "heading"),
    [
        ("en", "Show my saved funding comparisons.", "Saved funding comparisons"),
        ("zh-CN", "查看我的资助比较。", "已保存的资助比较"),
    ],
)
def test_offline_comparison_recall(
    tmp_path: Path, language: str, question: str, heading: str
) -> None:
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        act(c, chat, "message", message=question, reply_language=language)
        assert heading + " · 0" in view(c, chat)["messages"][-1]["text"]
        sample = comparison()
        sample.update(note="HIDDEN-DETAIL", estimate=estimate())
        result = c.post(PATH, json={"snapshot": sample, "includeNote": True, "includeCosts": True})
        assert result.status_code == 200
        act(c, chat, "message", message=question, reply_language=language)
        messages = view(c, chat)["messages"]
        answer = messages[-1]["text"]
        assert heading + " · 1" in answer
        assert "Shanghai · September 2027 · University Award" in answer
        assert sample["nextCheck"] in answer
        assert "HIDDEN-DETAIL" not in str(messages) and "45000" not in answer
        assert '"45000"' not in messages[-2]["text"]


def test_reviewed_batches_round_trip_without_estimates_or_changing_legacy_ids(
    tmp_path: Path,
) -> None:
    from hashlib import sha256

    from study_abroad.domain.funding_comparison import FundingSnapshot

    older = FundingSnapshot.model_validate(comparison())
    canonical = older.model_dump(mode="json")
    assert "review" not in canonical["route"]
    assert (
        older.identity()
        == sha256(json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    )

    snapshot = comparison()
    route = json_object(snapshot["route"])
    route["intake"] = snapshot["intake"]
    key = json.loads(str(route["id"]))
    key[5] = snapshot["intake"]
    route["id"] = json.dumps(key)
    facts: JsonObject = {
        "course": route["url"],
        "awardUrl": "https://school.example.invalid/award",
        "alternateName": "科学",
        "awardZh": "奖学金",
        "nextCheck": "Check places",
        "nextCheckZh": "确认名额",
        "terms": "Confirm the room type",
        "termsZh": "核实房型",
        "timeZone": "Asia/Shanghai",
        "batches": ["2026-12-31", "2027-03-01"],
    }
    route["review"] = facts
    snapshot["route"] = route
    with client(runtime(tmp_path)) as browser:
        saved = browser.post(PATH, json={"snapshot": snapshot})
        assert saved.status_code == 200
        assert browser.get(PATH).json()["data"][0]["snapshot"]["route"]["review"] == facts
        for invalid in (["2026-12-31", "2026-12-31"], ["2027-03-02"], ["2026-02-29"], [""]):
            facts["batches"] = invalid
            assert browser.post(PATH, json={"snapshot": snapshot}).status_code == 422
        assert len(browser.get(PATH).json()["data"]) == 1


def test_comparison_source_clocks_survive_reload_and_home_projection(tmp_path: Path) -> None:
    snapshot = comparison()
    admission: JsonObject = {"time": "12:00:00", "timezone": "Asia/Shanghai"}
    funding: JsonObject = {"time": "08:30", "timezone": "CET"}
    snapshot["route"] = {**json_object(snapshot["route"]), "closing": admission}
    snapshot["award"] = {**json_object(snapshot["award"]), "closing": funding}
    snapshot["note"] = "Private note"
    snapshot["estimate"] = estimate()
    with client(runtime(tmp_path)) as browser:
        saved = browser.post(
            PATH, json={"snapshot": snapshot, "includeCosts": True, "includeNote": True}
        )
        assert saved.status_code == 200
        for invalid in [
            {"time": "24:00", "timezone": "UTC"},
            {"time": "15:30:72", "timezone": "UTC"},
            {"time": None, "timezone": None},
            {"time": "11:30", "timezone": "UTC", "note": "private"},
        ]:
            bad = {**json_object(snapshot["route"]), "closing": invalid}
            body = {**snapshot, "route": bad}
            assert (
                browser.post(
                    PATH, json={"snapshot": body, "includeCosts": True, "includeNote": True}
                ).status_code
                == 422
            )
    with client(runtime(tmp_path)) as browser:
        saved_item = browser.get(PATH).json()["data"][0]
        assert saved_item == saved.json()["data"]
        assert saved_item["snapshot"]["route"]["closing"] == admission
        assert saved_item["snapshot"]["award"]["closing"] == funding
        dates = browser.get(PATH + "/dates").json()["data"]
        assert len(dates) == 1
        assert dates[0]["admission_clock"] == admission
        assert dates[0]["funding_clock"] == funding
        assert "Private note" not in str(dates) and "45000" not in str(dates)


def test_comparison_retains_course_context_and_validates_edition(tmp_path: Path) -> None:
    snapshot = comparison()
    route = json_object(snapshot["route"])
    route.update(
        {
            "titleZh": "科学",
            "universityZh": "甲大学",
            "languages": ["Dutch", "English"],
            "referenceDate": "2026-12-20",
        }
    )
    snapshot["route"] = route
    award = json_object(snapshot["award"])
    award["titleZh"] = "工程学院奖学金"
    snapshot["award"] = award
    with client(runtime(tmp_path)) as browser:
        result = browser.post(PATH, json={"snapshot": snapshot})
        assert result.status_code == 200
        saved = browser.get(PATH).json()["data"][0]["snapshot"]
        assert saved["route"] == route
        assert saved["award"] == award
        dates = browser.get(PATH + "/dates").json()["data"][0]
        assert dates["title_zh"] == "科学"
        assert dates["award_zh"] == "工程学院奖学金"
        for invalid in ("", "2026-02-31", "today"):
            route["referenceDate"] = invalid
            assert browser.post(PATH, json={"snapshot": snapshot}).status_code == 422
        assert len(browser.get(PATH).json()["data"]) == 1
