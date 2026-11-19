"""Applicant-confirmed CDE updates preserve prior terms and local originals."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime
from test_funding_document_links import (
    SYNTHETIC_PDF,
    assert_error,
    link_body,
    link_path,
    requirement_for,
    upload,
)
from test_funding_preparation import (
    CDE_AWARD_ID,
    FUNDING_PATH,
    REVIEWED_CALL_TIME,
    action,
    data,
)
from test_funding_preparation import reviewed_call_clock as reviewed_call_clock

from study_abroad.application import discovery

REFRESH = f"{FUNDING_PATH}/refresh"


@pytest.fixture
def catalogue(monkeypatch):
    award = next(item for item in discovery.entries() if item.opportunity_id == CDE_AWARD_ID)
    monkeypatch.setattr(discovery, "entries", lambda: [award])
    return award


def prepare_request(browser):
    view = data(browser.get(FUNDING_PATH))
    assert view["source_status"] == "changed" and view["handoff_url"] is None
    record, preview = view["record"], view["refresh"]
    return view, action(
        funding_preparation_id=record["funding_preparation_id"],
        expected_revision=record["revision"],
        review_token=preview["review_token"],
    )


def review(browser, record, key):
    return data(
        browser.put(
            f"{FUNDING_PATH}/checklist/{key}",
            json=action(expected_revision=record["revision"], reviewed=True),
        )
    )


def test_funding_history_list_and_guarded_handoff_recheck_withdrawal_and_cutoff(
    tmp_path, catalogue, monkeypatch
):
    clock = [datetime(2027, 1, 22, 22, tzinfo=UTC)]
    initialize = discovery.DiscoveryService.__init__

    def initialize_with_clock(service, *args, **kwargs):
        initialize(service, *args, **{**kwargs, "clock": lambda: clock[0]})

    monkeypatch.setattr(discovery.DiscoveryService, "__init__", initialize_with_clock)
    catalogue.catalogue.checked_at = clock[0]
    for source in catalogue.evidence:
        source.checked_at = clock[0]
    rt = runtime(tmp_path)
    path = "/api/funding-preparations"
    with client(rt) as browser:
        assert data(browser.get(path)) == []
        record = data(browser.put(FUNDING_PATH, json=action()))
        assert data(browser.get("/api/saved")) == []
        requirement = requirement_for(record, "transcript")
        original = upload(browser, "synthetic-funding-original.pdf", "transcript")
        linked = data(
            browser.put(
                link_path(requirement, original["document_id"]), json=link_body(record, original)
            )
        )
        params = {
            "funding_preparation_id": linked["funding_preparation_id"],
            "expected_revision": linked["revision"],
        }
        handoff = f"{FUNDING_PATH}/handoff"
        assert data(browser.get(handoff, params=params))["handoff_url"] == record["handoff_url"]
        assert (
            browser.get(
                handoff, params={**params, "expected_revision": record["revision"]}
            ).status_code
            == 409
        )
        assert (
            browser.get(
                handoff, params={**params, "funding_preparation_id": str(uuid4())}
            ).status_code
            == 409
        )

        # A browser can retain a current read as the source's closing minute passes.
        clock[0] += timedelta(hours=1)
        assert browser.get(handoff, params=params).status_code == 409
        assert data(browser.get(FUNDING_PATH))["source_status"] == "closed"

    monkeypatch.setattr(discovery, "entries", lambda: [])
    with client(runtime(tmp_path)) as fresh_browser:
        (summary,) = data(fresh_browser.get(path))
        assert summary == {
            "opportunity_id": str(CDE_AWARD_ID),
            "name": record["snapshot"]["name"],
            "intake": record["snapshot"]["target"]["intake"],
            "catalogue_present": False,
        }
        historical = data(fresh_browser.get(FUNDING_PATH))
        assert historical["record"] == linked and historical["catalogue_present"] is False
        assert historical["handoff_url"] is None
        assert fresh_browser.get(handoff, params=params).status_code == 409


def test_refresh_keeps_only_unchanged_progress_and_archives_prior_revision(tmp_path, catalogue):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        previous = data(browser.put(FUNDING_PATH, json=action()))
        transcript, language, cv, identity = (
            requirement_for(previous, kind)
            for kind in ("transcript", "language_test", "cv", "identity")
        )
        originals = {}
        for key, kind in zip(
            (transcript, language, cv, identity),
            ("transcript", "language_test", "cv", "identity"),
            strict=True,
        ):
            document = upload(browser, f"{kind}.pdf", kind)
            originals[key] = document
            previous = data(
                browser.put(
                    link_path(key, document["document_id"]), json=link_body(previous, document)
                )
            )
            previous = review(browser, previous, key)

        by_id = {str(row.requirement_id): row for row in catalogue.catalogue.requirements}
        by_id[cv].text = "Provide a CV in the new consortium template."
        catalogue.catalogue.requirements.remove(by_id[language])
        source_id = uuid4()
        source = next(
            row for row in catalogue.evidence if row.evidence_id in by_id[identity].evidence_ids
        )
        catalogue.evidence.append(
            source.model_copy(
                update={"evidence_id": source_id, "excerpt": "Updated passport evidence."}
            )
        )
        by_id[identity].evidence_ids = [source_id]
        catalogue.catalogue.funding_note = "Updated funding conditions."
        view, body = prepare_request(browser)
        assert view["record"] == previous
        assert transcript in view["refresh"]["retained_requirement_ids"]
        assert not {cv, language, identity} & set(view["refresh"]["retained_requirement_ids"])
        assert any(row["field"] == "funding_note" for row in view["refresh"]["changes"])
        assert any(
            row["current"]["excerpt"] == "Updated passport evidence."
            for row in view["refresh"]["evidence_changes"]
            if row["current"]
        )
        assert data(browser.put(FUNDING_PATH, json=action())) == previous
        assert data(browser.get(FUNDING_PATH))["record"] == previous

        receipt = data(browser.put(REFRESH, json=body))
        assert receipt == {
            "funding_preparation_id": previous["funding_preparation_id"],
            "revision": previous["revision"] + 1,
        }
        current = data(browser.get(FUNDING_PATH))
        assert current["source_status"] == "current" and current["handoff_url"]
        refreshed = current["record"]
        assert refreshed["reviewed_requirement_ids"] == [transcript]
        assert refreshed["document_links"] == [
            link for link in previous["document_links"] if link["requirement_id"] == transcript
        ]
        (archived,) = refreshed["history"]
        for field in (
            "snapshot",
            "revision",
            "handoff_url",
            "reviewed_requirement_ids",
            "document_links",
        ):
            assert archived[field] == previous[field]
        assert "action_id" not in archived and "review_token" not in archived

        # Now edit cited text without changing the requirement or the evidence ID.
        refreshed = review(browser, refreshed, identity)
        document = originals[identity]
        refreshed = data(
            browser.put(
                link_path(identity, document["document_id"]), json=link_body(refreshed, document)
            )
        )
        catalogue.evidence[-1].excerpt = "The same source now asks for a different passport copy."
        second, next_body = prepare_request(browser)
        assert identity not in second["refresh"]["retained_requirement_ids"]
        assert transcript in second["refresh"]["retained_requirement_ids"]
        assert second["refresh"]["evidence_changes"][0]["previous"]["evidence_id"] == str(source_id)
        assert data(browser.put(REFRESH, json=next_body))["revision"] == refreshed["revision"] + 1

    with client(runtime(tmp_path)) as restarted:
        result = data(restarted.get(FUNDING_PATH))["record"]
        assert result["reviewed_requirement_ids"] == [transcript]
        assert result["document_links"] == [
            link for link in refreshed["document_links"] if link["requirement_id"] == transcript
        ]
        assert result["history"][1]["document_links"] == refreshed["document_links"]
        assert result["history"][1]["snapshot"] == refreshed["snapshot"]
        assert data(restarted.put(REFRESH, json=body)) == receipt
        assert data(restarted.get(FUNDING_PATH))["record"] == result
        for document in originals.values():
            assert (
                restarted.get(f"/api/documents/{document['document_id']}/download").content
                == SYNTHETIC_PDF
            )
        assert data(restarted.get("/api/applications")) == []


def test_preview_binding_csrf_receipts_and_pending_recovery(tmp_path, catalogue):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        initial = data(browser.put(FUNDING_PATH, json=action()))
        catalogue.catalogue.requirements[0].text = "New requirement."
        _, body = prepare_request(browser)
        assert (
            browser.put(REFRESH, json=body, headers={"X-CSRF-Token": "invalid"}).status_code == 403
        )
        for patch in (
            {"expected_revision": initial["revision"] + 1},
            {"funding_preparation_id": str(uuid4())},
            {"review_token": "a" * 64},
        ):
            assert_error(
                browser.put(REFRESH, json={**body, **patch, **action()}), 409, "funding_conflict"
            )
        source = next(
            row
            for row in catalogue.evidence
            if row.evidence_id in catalogue.catalogue.requirements[0].evidence_ids
        )
        source.excerpt = "Terms changed again before confirmation."
        assert_error(browser.put(REFRESH, json=body), 409, "funding_conflict")
        view, next_body = prepare_request(browser)
        assert view["record"] == initial
        assert next_body["review_token"] != body["review_token"]
        assert_error(
            browser.put(REFRESH, json={**next_body, "action_id": body["action_id"]}),
            409,
            "action_conflict",
        )
        receipt = data(browser.put(REFRESH, json=next_body))
        saved = data(browser.get(FUNDING_PATH))["record"]
        reviewed = review(browser, saved, requirement_for(saved, "transcript"))

    # Recreate a process interruption between the workflow commit and browser receipt completion.
    with sqlite3.connect(tmp_path / "browser-actions.sqlite3") as db:
        db.execute(
            "UPDATE actions SET state='pending', result=NULL WHERE id=?", (next_body["action_id"],)
        )
    with client(runtime(tmp_path)) as restarted:
        assert data(restarted.put(REFRESH, json=next_body)) == receipt
        assert data(restarted.get(FUNDING_PATH))["record"] == reviewed
        assert len(reviewed["history"]) == 1


@pytest.mark.parametrize("state", ["stale", "closed", "withdrawn"])
def test_confirm_revalidates_route_after_preview(tmp_path, catalogue, state):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        original = data(browser.put(FUNDING_PATH, json=action()))
        catalogue.catalogue.requirements[0].text = "New published requirement."
        _, body = prepare_request(browser)
        if state == "stale":
            catalogue.evidence[0].checked_at = REVIEWED_CALL_TIME - timedelta(days=31)
        elif state == "closed":
            closing = next(row for row in catalogue.catalogue.deadlines if row.phase == "closing")
            closing.date = datetime(2026, 11, 17, tzinfo=UTC).date()
        else:
            catalogue.catalogue.application_evidence_ids = []
        view = data(browser.get(FUNDING_PATH))
        assert "refresh" not in view
        assert view["source_status"] == ("unavailable" if state == "withdrawn" else state)
        assert view["handoff_url"] is None
        assert_error(browser.put(REFRESH, json=body), 409, "funding_source_unavailable")
        assert data(browser.get(FUNDING_PATH))["record"] == original
        assert data(browser.put(FUNDING_PATH, json=action())) == original


def test_concurrent_confirmations_can_replace_the_snapshot_only_once(tmp_path, catalogue):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        data(browser.put(FUNDING_PATH, json=action()))
        catalogue.catalogue.requirements[0].text = "Changed transcript requirement."
        _, body = prepare_request(browser)

    ready = Barrier(2)

    def confirm():
        with client(rt) as browser:
            ready.wait(timeout=10)
            return browser.put(REFRESH, json={**body, **action()})

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = sorted(executor.map(lambda _: confirm(), range(2)), key=lambda r: r.status_code)
    assert data(responses[0])["revision"] == body["expected_revision"] + 1
    assert_error(responses[1], 409, "funding_conflict")
    with client(rt) as browser:
        assert len(data(browser.get(FUNDING_PATH))["record"]["history"]) == 1
