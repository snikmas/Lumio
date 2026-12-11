from datetime import UTC, date, datetime, time, timedelta
from uuid import uuid4

import pytest
from deadline_notification_fixtures import (
    BASE,
    NOW,
    confirm,
    data,
    freshen_catalogue,
    save_opportunity,
)
from deadline_notification_fixtures import clock as clock
from test_applications import fixture_data
from test_browser_workspace import client, runtime

from study_abroad.application import discovery
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.preparation import preview_preparation
from study_abroad.domain.models import EvidenceState, SourceMode
from study_abroad.infrastructure.sources.maintained_catalogue import entries


@pytest.mark.parametrize("confirmed", [False, True])
def test_princeton_catalogue_date_does_not_confirm_or_replace_personal_deadline(
    tmp_path, clock, monkeypatch, confirmed
):
    rt = runtime(tmp_path)
    current = next(o for o in entries() if o.name == "PhD Mathematics")
    assert current.catalogue.deadlines[0].date == date(2026, 12, 15)
    draft = preview_preparation(fixture_data("manchester"))
    draft.target = current.target.model_copy(deep=True)
    source = draft.evidence[0]
    source.checked_at = clock[0]
    source.mode = SourceMode.LIVE
    application_id = rt.applications.save(draft)
    workspace = BrowserWorkspace(rt)
    personal_deadline = NOW + timedelta(days=3)
    if confirmed:
        confirm(workspace, application_id, source, personal_deadline)
    before = rt.applications.get(application_id).model_dump(mode="json")
    monkeypatch.setattr(discovery, "entries", lambda: [current])
    with client(rt) as api:
        save_opportunity(api, str(current.opportunity_id))
        # Merely saving or viewing public route evidence never opts into reminders.
        notices = data(api.get(BASE))["items"]
        assert all(row["application_id"] == str(application_id) for row in notices)
        if confirmed:
            assert notices and all(
                row["due_at"] == personal_deadline.isoformat() for row in notices
            )
        else:
            assert notices == []
        (plan,) = data(api.get("/api/plan"))
        assert plan["deadline"] == (personal_deadline.isoformat() if confirmed else None)
        assert rt.applications.get(application_id).model_dump(mode="json") == before


def test_existing_monash_watch_survives_faculty_evidence_refresh(tmp_path, clock, monkeypatch):
    rt = runtime(tmp_path)
    current = next(o for o in entries() if o.target.institution == "Monash University")
    assert current.target.intake == "2027 R1: July–December commencement window"
    previous = current.model_copy(deep=True)
    cutoff = previous.catalogue.deadlines[0]
    cutoff.label = "InternationalR1scholarship application closes"
    cutoff.source_text = "28 February 2027 — international R1; faculty commencement to confirm."
    cutoff.evidence_ids = [
        row.evidence_id
        for row in previous.evidence
        if str(row.url) == "https://www.monash.edu/graduate-research/study/apply"
    ]
    clock[0] = datetime(2027, 2, 26, 12, tzinfo=UTC)
    # Only advance source dates here to isolate watch identity from source ageing.
    freshen_catalogue(previous, clock[0])
    freshen_catalogue(current, clock[0])
    monkeypatch.setattr(discovery, "entries", lambda: [previous])
    identifier = str(current.opportunity_id)
    with client(rt) as api:
        saved = save_opportunity(api, identifier)
        old_inbox = data(api.patch(f"{BASE}/watch/{identifier}", json={"watch": True}))
        assert old_inbox["items"][0]["due_at"] == "2027-02-28"
    monkeypatch.setattr(discovery, "entries", lambda: [current])
    with client(runtime(tmp_path)) as api:
        inbox = data(api.get(BASE))
        (notice,) = inbox["items"]
        assert inbox["watched_saved_ids"] == [identifier]
        assert notice["saved_id"] == identifier and notice["application_id"] is None
        assert notice["event"] == "funding_application" and notice["due_at"] == "2027-02-28"
        assert notice["source_url"] == (
            "https://www.monash.edu/law/future-students/research-degrees/scholarships"
        )
        (history,) = data(api.get("/api/saved"))
        assert history["status"] == "changed"
        assert history["snapshot"] == saved["snapshot"]
        assert history["revision"] == saved["revision"]


def test_programme_funding_dates_distinguish_admission_and_require_fresh_sources(
    tmp_path, clock, monkeypatch
):
    rt = runtime(tmp_path)
    monash = next(o for o in entries() if o.target.institution == "Monash University")
    (funding,) = monash.catalogue.deadlines
    primary, supporting = funding.evidence_ids
    assert funding.event == "funding_application" and funding.date == date(2027, 2, 28)
    clock[0] = datetime(2027, 2, 26, 12, tzinfo=UTC)
    freshen_catalogue(monash, clock[0])
    monkeypatch.setattr(discovery, "entries", lambda: [monash])
    admission_opening = funding.model_copy(
        update={
            "date": date(2027, 2, 25),
            "label": "Synthetic admissions opening",
            "phase": "opening",
            "event": "application",
            "evidence_ids": [primary],
        }
    )
    monash.catalogue.deadlines += [
        admission_opening,
        funding.model_copy(
            update={"date": date(2027, 2, 27), "applicable_scope": "Different round"}
        ),
        funding.model_copy(update={"date": date(2027, 2, 27), "evidence_ids": [uuid4()]}),
    ]
    opportunity_id = str(monash.opportunity_id)
    support = next(source for source in monash.evidence if source.evidence_id == supporting)
    with client(rt) as api:
        save_opportunity(api, opportunity_id)
        inbox = data(api.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))
        by_event = {item["event"]: item for item in inbox["items"]}
        opened, due = by_event["application"], by_event["funding_application"]
        assert len(inbox["items"]) == 2 and opened["kind"] == "opportunity_opened"
        assert due["kind"] == "deadline_due" and due["due_at"] == "2027-02-28"
        assert due["saved_id"] == opportunity_id and due["application_id"] is None
        for checked_at in (clock[0] - timedelta(days=31), clock[0] + timedelta(seconds=1)):
            # A fresh catalogue snapshot and a fresh first citation do not refresh this citation.
            support.checked_at = checked_at
            still_open, review = data(api.get(BASE))["items"]
            assert still_open == opened
            assert review["kind"] == "source_review" and review["days_remaining"] is None
            assert review["event"] == "funding_application" and review["due_at"] == due["due_at"]
            assert review["source_url"] == due["source_url"]
        support.checked_at = clock[0]
        clock[0] = datetime(2027, 3, 1, 12, tzinfo=UTC)
        by_event = {item["event"]: item for item in data(api.get(BASE))["items"]}
        assert by_event["application"]["kind"] == "opportunity_opened"
        assert by_event["funding_application"]["kind"] == "opportunity_closed"


def test_stale_saved_award_reminders_keep_7_3_1_day_and_passed_date_buckets(
    tmp_path, clock, monkeypatch
):
    rt = runtime(tmp_path)
    award = next(o for o in entries() if o.name.startswith("Copernicus"))
    award.catalogue.deadlines = [d for d in award.catalogue.deadlines if d.time == time(23, 59)]
    monkeypatch.setattr(discovery, "entries", lambda: [award])
    opportunity_id = str(award.opportunity_id)
    clock[0] = datetime(2027, 1, 15, 12, tzinfo=UTC)
    # Even freshly checked individual sources cannot make a stale record current.
    for source in award.evidence:
        source.checked_at = clock[0]
    ids = set()
    with client(rt) as api:
        save_opportunity(api, opportunity_id)
        data(api.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))
        for day in (15, 19, 21, 23):
            clock[0] = clock[0].replace(day=day)
            (notice,) = data(api.get(BASE))["items"]
            assert notice["id"] not in ids and notice["read"] is False
            ids.add(notice["id"])
            assert notice["kind"] == "source_review" and notice["event"] == "funding_application"
            assert (
                notice["due_at"] == "2027-01-22T23:59:00+01:00" and notice["days_remaining"] is None
            )
            assert notice["saved_id"] == opportunity_id and notice["source_url"].startswith(
                "https://"
            )
            assert (
                data(api.patch(f"{BASE}/{notice['id']}", json={"action": "read"}))["unread_count"]
                == 0
            )
            assert (
                data(api.patch(f"{BASE}/{notice['id']}", json={"action": "dismiss"}))["items"] == []
            )


def test_stale_opening_yields_to_its_last_recorded_close(tmp_path, clock, monkeypatch):
    award = next(o for o in entries() if o.name.startswith("Copernicus"))
    monkeypatch.setattr(discovery, "entries", lambda: [award])
    clock[0] = datetime(2027, 1, 23, 12, tzinfo=UTC)
    opportunity_id = str(award.opportunity_id)
    with client(runtime(tmp_path)) as api:
        save_opportunity(api, opportunity_id)
        inbox = data(api.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))
        (notice,) = inbox["items"]
        assert notice["kind"] == "source_review" and notice["days_remaining"] is None
        assert notice["due_at"] == "2027-01-22T23:59:00+01:00"
        data(api.patch(f"{BASE}/{notice['id']}", json={"action": "dismiss"}))
    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.get(BASE))["items"] == []


def test_saved_open_close_excludes_unknown_and_irrelevant_dates(tmp_path, clock, monkeypatch):
    rt = runtime(tmp_path)
    helsinki = next(o for o in entries() if o.target.institution == "University of Helsinki")
    opening, closing = helsinki.catalogue.deadlines
    source = next(e for e in helsinki.evidence if e.evidence_id == closing.evidence_ids[0])
    helsinki.catalogue.deadlines += [
        closing.model_copy(update={"date": None, "label": "Year unverified"}),
        closing.model_copy(
            update={"evidence_state": EvidenceState.UNCERTAIN, "label": "Unconfirmed"}
        ),
        closing.model_copy(update={"time": time(20), "label": "Time zone unknown"}),
        closing.model_copy(
            update={"time": time(20), "timezone": "Unspecified", "label": "Time zone ambiguous"}
        ),
        closing.model_copy(
            update={
                "date": date(2026, 11, 1),
                "time": time(1, 30),
                "timezone": "America/New_York",
                "label": "Repeated DST clock time without offset",
            }
        ),
        closing.model_copy(update={"evidence_ids": [uuid4()], "label": "Missing source"}),
        closing.model_copy(update={"event": "document", "label": "Offer document"}),
        closing.model_copy(update={"applicable_scope": "Different intake", "label": "Other route"}),
    ]
    monkeypatch.setattr(discovery, "entries", lambda: [helsinki])
    opportunity_id = str(helsinki.opportunity_id)
    watch = f"{BASE}/watch/{opportunity_id}"
    clock[0] = datetime(2027, 1, 4, 15, 59, tzinfo=UTC)
    freshen_catalogue(helsinki, clock[0])
    with client(rt) as api:
        saved = save_opportunity(api, opportunity_id)
        assert data(api.get(BASE))["watched_saved_ids"] == []
        assert data(api.patch(watch, json={"watch": True}))["items"] == []
        assert data(api.patch(f"{BASE}/settings", json={"timezone": "Asia/Shanghai"}))[
            "watched_saved_ids"
        ] == [opportunity_id]
        assert data(api.get(BASE))["items"] == []
        clock[0] += timedelta(minutes=1)  # Midnight in the reminder zone.
        assert data(api.get(BASE))["items"] == []
        clock[0] = datetime(2027, 1, 5, 11, 59, tzinfo=UTC)
        assert data(api.get(BASE))["items"] == []
        clock[0] += timedelta(minutes=1)  # The opening date has reached UTC−12.
        (opened,) = data(api.get(BASE))["items"]
        assert opened["kind"] == "opportunity_opened" and opened["application_id"] is None
        assert opened["saved_id"] == opportunity_id and opened["due_at"] == opening.date.isoformat()
        assert opened["source_url"] == str(source.url)
        assert opened["source_calendar_timezone"] is None
        clock[0] = datetime(2027, 1, 11, 9, 59, tzinfo=UTC)
        assert data(api.get(BASE))["items"] == [opened | {"days_remaining": -5}]
        clock[0] += timedelta(minutes=1)  # UTC+14 begins the seven-day reminder.
        due = next(item for item in data(api.get(BASE))["items"] if item["kind"] == "deadline_due")
        assert due["days_remaining"] == 7
        clock[0] = datetime(2027, 1, 19, 15, 59, tzinfo=UTC)
        by_kind = {item["kind"]: item for item in data(api.get(BASE))["items"]}
        assert set(by_kind) == {"opportunity_opened", "deadline_due"}
        assert by_kind["deadline_due"]["due_at"] == closing.date.isoformat()
        clock[0] += timedelta(minutes=1)  # The reminder zone has passed the date.
        assert {item["kind"]: item for item in data(api.get(BASE))["items"]} == by_kind
        clock[0] = datetime(2027, 1, 20, 11, 59, tzinfo=UTC)
        assert {item["kind"] for item in data(api.get(BASE))["items"]} == set(by_kind)
        clock[0] += timedelta(minutes=1)  # The date has now passed in UTC−12.
        (closed,) = data(api.get(BASE))["items"]
        assert closed["kind"] == "opportunity_closed" and closed["days_remaining"] == -1
    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.get(BASE))["items"] == [closed]
        removal = data(
            restarted.delete(
                f"/api/saved/{opportunity_id}",
                params={
                    "action_id": str(uuid4()),
                    "expected_revision": saved["revision"],
                },
            )
        )
        assert restarted.patch(watch, json={"watch": True}).status_code == 404
        restored = data(
            restarted.post(
                f"/api/saved/{opportunity_id}/undo",
                json={"action_id": str(uuid4()), "undo_id": removal["undo_id"]},
            )
        )
        # Undo restores the watch, then derives current events again; it must not
        # resurrect the superseded opening or seven-day reminder after closing.
        assert data(restarted.get(BASE))["items"] == [closed]
        data(
            restarted.delete(
                f"/api/saved/{opportunity_id}",
                params={"action_id": str(uuid4()), "expected_revision": restored["revision"]},
            )
        )
        save_opportunity(restarted, opportunity_id)
        inbox = data(restarted.get(BASE))
        assert inbox["items"] == [] and inbox["watched_saved_ids"] == []


def test_date_only_known_zone_uses_source_midnight(tmp_path, clock, monkeypatch):
    rt = runtime(tmp_path)
    helsinki = next(o for o in entries() if o.target.institution == "University of Helsinki")
    for detail in helsinki.catalogue.deadlines:
        detail.timezone = "Europe/Helsinki"
    monkeypatch.setattr(discovery, "entries", lambda: [helsinki])
    opportunity_id = str(helsinki.opportunity_id)
    clock[0] = datetime(2027, 1, 4, 21, 59, tzinfo=UTC)
    freshen_catalogue(helsinki, clock[0])
    with client(rt) as api:
        save_opportunity(api, opportunity_id)
        data(api.patch(f"{BASE}/settings", json={"timezone": "Asia/Shanghai"}))
        assert (
            data(api.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))["items"] == []
        )
        clock[0] += timedelta(minutes=1)
        (opened,) = data(api.get(BASE))["items"]
        assert opened["kind"] == "opportunity_opened" and opened["days_remaining"] == 0
        assert opened["source_calendar_timezone"] == "Europe/Helsinki"
        clock[0] = datetime(2027, 1, 19, 21, 59, tzinfo=UTC)
        due = next(item for item in data(api.get(BASE))["items"] if item["kind"] == "deadline_due")
        assert due["days_remaining"] == 0 and due["source_calendar_timezone"] == "Europe/Helsinki"
        clock[0] += timedelta(minutes=1)
        (closed,) = data(api.get(BASE))["items"]
        assert closed["kind"] == "opportunity_closed" and closed["days_remaining"] == -1


def test_active_funding_keeps_one_current_reminder_without_saved(tmp_path, clock, monkeypatch):
    from study_abroad.api import discovery as discovery_api

    # Funding route validation must use the same simulated date as this reminder journey.
    monkeypatch.setattr(
        discovery_api,
        "DiscoveryService",
        lambda workspace: discovery.DiscoveryService(workspace, clock=lambda: clock[0]),
    )
    rt = runtime(tmp_path)
    award = next(o for o in entries() if o.name.startswith("Copernicus"))
    cutoff = next(d for d in award.catalogue.deadlines if d.time == time(23, 59))
    award.catalogue.deadlines = [
        cutoff,
        cutoff.model_copy(update={"event": "reference", "date": date(2027, 1, 21)}),
    ]
    catalogue = [award]
    monkeypatch.setattr(discovery, "entries", lambda: catalogue)
    opportunity_id = str(award.opportunity_id)
    funding_path = f"/api/funding-preparations/{opportunity_id}"
    watch = f"{BASE}/watch/{opportunity_id}"
    clock[0] = datetime(2027, 1, 22, 22, 58, tzinfo=UTC)
    freshen_catalogue(award, clock[0])
    with client(rt) as api:
        assert data(api.get(BASE))["items"] == []
        started = data(api.put(funding_path, json={"action_id": str(uuid4())}))
        assert started["funding_preparation_id"] != opportunity_id
        (due,) = data(api.get(BASE))["items"]
        assert due["funding_opportunity_id"] == opportunity_id
        assert due["application_id"] is None and due["saved_id"] is None
        assert due["kind"] == "deadline_due" and due["due_at"] == "2027-01-22T23:59:00+01:00"
        assert due["source_calendar_timezone"] is None
        saved = save_opportunity(api, opportunity_id)
        inbox = data(api.patch(watch, json={"watch": True}))
        assert inbox["watched_saved_ids"] == [opportunity_id] and inbox["items"] == [due]
        data(api.patch(f"{BASE}/{due['id']}", json={"action": "read"}))
        data(
            api.delete(
                f"/api/saved/{opportunity_id}",
                params={"action_id": str(uuid4()), "expected_revision": saved["revision"]},
            )
        )
        inbox = data(api.get(BASE))
        assert inbox["watched_saved_ids"] == [] and inbox["items"] == [due | {"read": True}]

    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.get(BASE))["items"] == [due | {"read": True}]
        clock[0] += timedelta(minutes=1)
        assert data(restarted.get(BASE))["items"] == [due | {"read": True}]
        clock[0] += timedelta(minutes=1)
        (closed,) = data(restarted.get(BASE))["items"]
        assert closed["kind"] == "opportunity_closed" and closed["id"] != due["id"]
        assert closed["funding_opportunity_id"] == opportunity_id

    revised = award.model_copy(deep=True)
    revised.catalogue.deadlines[0].date = date(2027, 1, 23)
    catalogue[0] = revised
    with client(runtime(tmp_path)) as restarted:
        (updated,) = data(restarted.get(BASE))["items"]
        assert (
            updated["kind"] == "deadline_due" and updated["due_at"] == "2027-01-23T23:59:00+01:00"
        )
        assert updated["id"] != closed["id"]

    revised.catalogue.applicable_scope = "Different funding category"
    revised.catalogue.deadlines[0].applicable_scope = revised.catalogue.applicable_scope
    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.get(BASE))["items"] == []


def test_saved_current_catalogue_date_supersedes_snapshot_and_unavailable_stops(
    tmp_path, clock, monkeypatch
):
    rt = runtime(tmp_path)
    award = next(o for o in entries() if o.name.startswith("Copernicus"))
    award.catalogue.deadlines = [d for d in award.catalogue.deadlines if d.time == time(23, 59)]
    catalogue = [award]
    monkeypatch.setattr(discovery, "entries", lambda: catalogue)
    opportunity_id = str(award.opportunity_id)
    clock[0] = datetime(2027, 1, 20, 12, tzinfo=UTC)
    with client(rt) as api:
        save_opportunity(api, opportunity_id)
        (original,) = data(api.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))[
            "items"
        ]
        assert original["due_at"] == "2027-01-22T23:59:00+01:00"
        data(api.patch(f"{BASE}/{original['id']}", json={"action": "dismiss"}))
    revised = award.model_copy(deep=True)
    revised.catalogue.deadlines[0].date = date(2027, 1, 21)
    catalogue[0] = revised
    with client(runtime(tmp_path)) as restarted:
        (item,) = data(restarted.get(BASE))["items"]
        assert item["due_at"] == "2027-01-21T23:59:00+01:00" and item["id"] != original["id"]
        assert (
            restarted.patch(f"{BASE}/{original['id']}", json={"action": "read"}).status_code == 404
        )
        assert (
            data(restarted.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": False}))["items"]
            == []
        )
        data(restarted.patch(f"{BASE}/watch/{opportunity_id}", json={"watch": True}))
    catalogue.clear()
    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.get(BASE))["items"] == []
