"""Real SQLite and protected HTTP tests, using only synthetic temporary workspaces."""

from datetime import timedelta
from uuid import uuid4

import pytest
from test_browser_workspace import client, create, inspect, runtime, save_payload

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.maintained_catalogue import (
    AWARD_ID,
    CHECKED_AT,
    PROGRAMME_ID,
    UNIVERSITY_ID,
    entries,
)


def write(c, identifier=PROGRAMME_ID, *, revision=0, note="", action_id=None):
    return c.put(
        f"/api/saved/{identifier}",
        json={
            "action_id": str(action_id or uuid4()),
            "expected_revision": revision,
            "note": note,
        },
    )


def test_every_programme_prefill_is_valid_or_requires_an_explicit_intake_choice(tmp_path):
    from study_abroad.application.preparation_contracts import InspectProgrammeRequest

    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)))
    programmes = [item for item in service.catalogue.values() if item.kind == "programme"]
    assert len(programmes) == 50
    for item in programmes:
        hint = service.preparation_capability(item.opportunity_id)
        request = InspectProgrammeRequest(
            source_url=item.target.candidate_url, intake=hint["intake"]
        )
        if hint["intake"] is None:
            assert request.intake is None and hint["intake_note"] == item.target.intake
        else:
            assert request.intake == hint["intake"] and hint["intake_note"] is None
    southampton = next(item for item in programmes if item.name == "Nursing (Adult) BSc")
    assert service.preparation_capability(southampton.opportunity_id)["intake"] == "2027/2028 entry"
    monash = next(item for item in programmes if item.name == "Doctor of Philosophy in Law")
    hint = service.preparation_capability(monash.opportunity_id)
    assert hint["intake"] is None and "July–December" in hint["intake_note"]


def test_official_catalogue_exact_coverage_funding_costs_and_filters(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        data = c.get("/api/catalogue").json()["data"]
        assert len(data["entries"]) == 25
        assert data["total_count"] >= 56
        assert data["next_offset"] == 25
        assert "Chinese 985/211 institution identities" in data["coverage"]
        assert not data["preparation"]["available"]
        assert data["preparation"]["mode"] == "fixture"
        programme = c.get(f"/api/catalogue/{PROGRAMME_ID}").json()["data"]
        assert programme["mode"] == "maintained"
        assert programme["target"]["intake"] == "September 2027"
        assert programme["target"]["qualification"] == "master"
        assert programme["catalogue"]["funding_ids"] == [str(AWARD_ID)]
        costs = programme["catalogue"]["costs"]
        assert costs[0]["money"] == {"amount": "41400", "currency": "GBP"}
        assert costs[0]["period"] == "academic_year"
        application_fee = next(cost for cost in costs if cost["fee_category"] == "application")
        assert application_fee["money"] == {"amount": "0", "currency": "GBP"}
        assert application_fee["evidence_state"] == "supported"
        assert all(
            cost["money"]["amount"] is None
            for cost in costs
            if cost["fee_category"] not in {"tuition", "application"}
        )
        award = c.get(f"/api/catalogue/{AWARD_ID}").json()["data"]
        assert award["catalogue"]["scope"] == "university"
        assert award["catalogue"]["funding_state"] == "partial_tuition"
        assert award["scholarship"]["benefits"][0]["tuition_percent"] == "10"
        assert award["scholarship"]["consideration_state"] == "unassessed"
        tuition_only = c.get("/api/catalogue?funding=full_tuition").json()["data"]["entries"]
        assert [item["name"] for item in tuition_only] == ["KTH Scholarship"]
        assert c.get("/api/catalogue?country=Australia").json()["data"]["entries"]
        assert c.get("/api/catalogue?qualification=bachelor").json()["data"]["entries"]
        assert len(c.get("/api/catalogue?q=Alumni").json()["data"]["entries"]) == 2
        assert (
            len(c.get("/api/catalogue?kind=programme&subject=Computer").json()["data"]["entries"])
            >= 1
        )
        universities = c.get("/api/catalogue/universities").json()["data"]
        assert len(universities) == len({row["university_id"] for row in universities}) == 165
        manchester = next(row for row in universities if row["university_id"] == str(UNIVERSITY_ID))
        assert manchester["name"] == "The University of Manchester"
        assert manchester["name_zh"] == "曼彻斯特大学"
        assert manchester["programme_ids"] == [str(PROGRAMME_ID)]
        assert manchester["award_ids"] == [str(AWARD_ID)]
        university = c.get(f"/api/catalogue/universities/{UNIVERSITY_ID}").json()["data"]
        assert {
            key: value for key, value in university.items()
            if key not in {"entries", "enrichment", "enrichment_status"}
        } == manchester
        assert university["enrichment_status"] == "available"
        assert university["enrichment"]["key"] == "manchester"
        assert {item["opportunity_id"] for item in university["entries"]} == {
            str(PROGRAMME_ID),
            str(AWARD_ID),
        }
        assert c.get(f"/api/catalogue/{uuid4()}").status_code == 404
        assert c.get("/api/catalogue?funding=fully_funded").status_code == 422
        assert not rt.applications.path.exists()  # Browsing does not require personal data/storage.


def test_save_note_restart_replay_conflict_unsave_preserves_applications_and_documents(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        assert c.get("/api/saved").json()["data"] == []
        action_id = uuid4()
        first = write(c, note="Personal synthetic note", action_id=action_id)
        assert first.status_code == 200, first.text
        saved = first.json()["data"]
        assert write(c, note="Personal synthetic note", action_id=action_id).json() == first.json()
        revision = saved["revision"]
        assert revision > 0
        assert saved["status"] == "current"
        assert saved["note"] == "Personal synthetic note"
        assert write(c, note="stale tab").status_code == 409
        changed = c.put(
            f"/api/saved/{PROGRAMME_ID}/note",
            json={
                "action_id": str(uuid4()),
                "expected_revision": revision,
                "note": "Updated synthetic note",
            },
        )
        assert changed.status_code == 200, changed.text
        revision = changed.json()["data"]["revision"]
        assert c.get("/api/saved").json()["data"][0]["note"] == "Updated synthetic note"
        # Populate an independent synthetic application and original, not a real workspace.
        chat = create(c)
        inspect(c, chat)
        assert c.post(f"/api/chats/{chat}/actions", json=save_payload(c, chat)).json()["ok"]
        uploaded = c.post(
            "/api/documents",
            content=b"%PDF-1.7 synthetic original",
            headers={
                "X-Action-ID": str(uuid4()),
                "X-Document-Name": "synthetic.pdf",
                "X-Document-Kind": "other",
                "Content-Type": "application/octet-stream",
            },
        )
        assert uploaded.json()["ok"], uploaded.text
        applications = c.get("/api/applications").json()["data"]
        documents = c.get("/api/documents").json()["data"]
    with client(runtime(tmp_path)) as reopened:
        result = reopened.get("/api/saved").json()["data"][0]
        assert result["note"] == "Updated synthetic note"
        assert result["revision"] == revision
        assert (
            reopened.delete(
                f"/api/saved/{PROGRAMME_ID}?action_id={uuid4()}&expected_revision=0"
            ).status_code
            == 409
        )
        removal_id = uuid4()
        path = f"/api/saved/{PROGRAMME_ID}?action_id={removal_id}&expected_revision={revision}"
        removed = reopened.delete(path)
        assert removed.status_code == 200
        assert reopened.delete(path).json() == removed.json()
        assert reopened.get("/api/saved").json()["data"] == []
        assert reopened.get("/api/applications").json()["data"] == applications
        assert reopened.get("/api/documents").json()["data"] == documents
        assert write(reopened, identifier=uuid4()).status_code == 404


def test_saved_snapshot_retained_on_catalogue_change_removal_and_legacy(tmp_path):
    workspace = BrowserWorkspace(runtime(tmp_path))
    service = DiscoveryService(workspace, clock=lambda: CHECKED_AT)
    saved = service.save(PROGRAMME_ID, expected_revision=0, note="Keep across updates")
    original = service.get(PROGRAMME_ID)
    changed = original.model_copy(update={"name": "Updated sourced title"})
    updated = DiscoveryService(workspace, catalogue=[changed], clock=lambda: CHECKED_AT)
    result = updated.saved()[0]
    assert result["status"] == "changed" and result["stale"]
    assert result["snapshot"]["name"] == original.name
    assert result["current"]["name"] == changed.name
    # Saving again with a new request does not refresh the snapshot or erase a note.
    again = updated.save(PROGRAMME_ID, expected_revision=saved["revision"])
    assert again["note"] == saved["note"]
    assert again["snapshot"] == saved["snapshot"]
    removed = DiscoveryService(workspace, catalogue=[], clock=lambda: CHECKED_AT)
    result = removed.saved()[0]
    assert result["status"] == "unavailable" and result["current"] is None
    edited = removed.save(
        PROGRAMME_ID, expected_revision=result["revision"], note="Still editable", note_only=True
    )
    assert edited["note"] == "Still editable"
    old = DiscoveryService(workspace, clock=lambda: CHECKED_AT + timedelta(days=31))
    assert old.saved()[0]["stale"]
    future = DiscoveryService(workspace, clock=lambda: CHECKED_AT - timedelta(days=1))
    assert future.saved()[0]["stale"]
    # Pre-upgrade Opportunity JSON without new metadata remains readable.
    legacy = original.model_dump(
        exclude={"catalogue", "bookmark_note", "bookmark_saved_at", "bookmark_revision"}
    )
    legacy["mode"] = "fixture"
    assert Opportunity.model_validate(legacy).bookmark_note == ""
    assert entries()[0].opportunity_id == original.opportunity_id


def test_catalogue_and_saved_are_protected_and_notes_bounded(tmp_path):
    from fastapi.testclient import TestClient

    from study_abroad.api.browser import create_browser_app

    rt = runtime(tmp_path)
    with TestClient(
        create_browser_app(rt, origins={"http://127.0.0.1:3000"}), base_url="http://127.0.0.1:8769"
    ) as c:
        assert c.get("/api/catalogue").status_code == 401
        assert c.get("/api/saved").status_code == 401
    with client(rt) as c:
        assert write(c, note="x" * 5001).status_code == 422
        assert (
            c.put(
                f"/api/saved/{PROGRAMME_ID}/note",
                json={
                    "action_id": str(uuid4()),
                    "expected_revision": 0,
                    "note": "no saved record",
                },
            ).status_code
            == 404
        )
        c.headers.pop("X-CSRF-Token")
        assert write(c).status_code == 403


def test_concurrent_note_edits_and_unsave_resave_reject_old_revision(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    from study_abroad.agent.chat import ChatError

    workspace = BrowserWorkspace(runtime(tmp_path))
    service = DiscoveryService(workspace)
    initial = service.save(PROGRAMME_ID, expected_revision=0)

    def edit(note):
        try:
            return service.save(PROGRAMME_ID, expected_revision=initial["revision"], note=note)
        except ChatError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(edit, ["First tab", "Second tab"]))
    assert sum(isinstance(item, dict) for item in results) == 1
    assert results.count("saved_conflict") == 1
    current = service.saved()[0]
    service.unsave(PROGRAMME_ID, expected_revision=current["revision"])
    recreated = service.save(PROGRAMME_ID, expected_revision=0, note="New saved record")
    assert recreated["revision"] != current["revision"]
    with pytest.raises(ChatError, match="another tab"):
        service.save(PROGRAMME_ID, expected_revision=current["revision"], note="Old tab edit")
    assert service.saved()[0]["note"] == "New saved record"


def test_undo_removal_atomically_restores_note_watch_and_new_revision_across_restart(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as api:
        original = write(api, note="Synthetic saved note").json()["data"]
        assert (
            api.patch(
                f"/api/deadline-notifications/watch/{PROGRAMME_ID}", json={"watch": True}
            ).status_code
            == 200
        )
        removed = api.delete(
            f"/api/saved/{PROGRAMME_ID}",
            params={"action_id": str(uuid4()), "expected_revision": original["revision"]},
        ).json()["data"]
        assert api.get("/api/deadline-notifications").json()["data"]["watched_saved_ids"] == []
    with client(runtime(tmp_path)) as api:
        body = {"action_id": str(uuid4()), "undo_id": removed["undo_id"]}
        assert (
            api.post(
                f"/api/saved/{PROGRAMME_ID}/undo", json=body, headers={"X-CSRF-Token": "bad"}
            ).status_code
            == 403
        )
        response = api.post(f"/api/saved/{PROGRAMME_ID}/undo", json=body)
        assert response.status_code == 200
        restored = response.json()["data"]
        assert restored["note"] == original["note"] and restored["snapshot"] == original["snapshot"]
        assert restored["revision"] != original["revision"]
        assert api.post(f"/api/saved/{PROGRAMME_ID}/undo", json=body).json() == response.json()
        assert api.get("/api/deadline-notifications").json()["data"]["watched_saved_ids"] == [
            str(PROGRAMME_ID)
        ]
        assert write(api, revision=original["revision"], note="Stale edit").status_code == 409


def test_undo_never_overwrites_a_later_save_or_accepts_a_superseded_token(tmp_path):
    with client(runtime(tmp_path)) as api:
        initial = write(api, note="Old").json()["data"]
        old = api.delete(
            f"/api/saved/{PROGRAMME_ID}",
            params={"action_id": str(uuid4()), "expected_revision": initial["revision"]},
        ).json()["data"]
        latest = write(api, note="Newer tab").json()["data"]

        def undo(token):
            return api.post(
                f"/api/saved/{PROGRAMME_ID}/undo",
                json={"action_id": str(uuid4()), "undo_id": token},
            )

        assert undo(old["undo_id"]).status_code == 409
        assert api.get("/api/saved").json()["data"][0]["note"] == "Newer tab"
        recent = api.delete(
            f"/api/saved/{PROGRAMME_ID}",
            params={"action_id": str(uuid4()), "expected_revision": latest["revision"]},
        ).json()["data"]
        assert undo(old["undo_id"]).status_code == 409
        assert undo(recent["undo_id"]).json()["data"]["note"] == "Newer tab"


def test_undo_expiry_and_concurrent_restore_preserve_latest_state(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    from study_abroad.agent.chat import ChatError

    now = [CHECKED_AT]
    service = DiscoveryService(BrowserWorkspace(runtime(tmp_path)), clock=lambda: now[0])
    saved = service.save(PROGRAMME_ID, expected_revision=0, note="Keep")
    removed = service.unsave(PROGRAMME_ID, expected_revision=saved["revision"])
    from uuid import UUID

    token = UUID(removed["undo_id"])

    def restore():
        try:
            return service.undo_unsave(PROGRAMME_ID, undo_id=token)
        except ChatError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _: restore(), range(2)))
    assert sum(isinstance(item, dict) for item in outcomes) == 1
    assert outcomes.count("saved_conflict") == 1
    saved = service.saved()[0]
    removed = service.unsave(PROGRAMME_ID, expected_revision=saved["revision"])
    now[0] += timedelta(minutes=5)
    with pytest.raises(ChatError, match="no longer be undone"):
        service.undo_unsave(PROGRAMME_ID, undo_id=UUID(removed["undo_id"]))
    assert service.saved() == []
    with service.workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
        from study_abroad.domain.workflow import BookmarkRemoval

        assert tx.list("bookmark_undo", BookmarkRemoval) == []


def test_bookmark_undo_migration_preserves_existing_records_and_guards_downgrade(tmp_path):
    import sqlite3
    from pathlib import Path
    from uuid import uuid4

    from alembic import command
    from alembic.config import Config

    rt = runtime(tmp_path)
    service = DiscoveryService(BrowserWorkspace(rt))
    saved = service.save(PROGRAMME_ID, expected_revision=0, note="Preserve through upgrade")
    config = Config()
    config.set_main_option(
        "script_location",
        str(
            Path(__file__).resolve().parents[1]
            / "src/study_abroad/infrastructure/persistence/migrations"
        ),
    )
    config.set_main_option("sqlalchemy.url", f"sqlite:///{rt.applications.path}")
    command.downgrade(config, "0014")
    command.upgrade(config, "0016")
    review_id = uuid4().hex
    review_payload = '{"evidence":"official programme page"}'
    with sqlite3.connect(rt.applications.path) as db:
        db.execute(
            "INSERT INTO workflow_records (kind, record_id, payload) VALUES (?, ?, ?)",
            ("manual_source_review", review_id, review_payload),
        )
    command.upgrade(config, "head")
    assert service.saved()[0]["note"] == saved["note"]
    with sqlite3.connect(rt.applications.path) as db:
        assert db.execute(
            "SELECT payload FROM workflow_records WHERE kind = ? AND record_id = ?",
            ("manual_source_review", review_id),
        ).fetchone() == (review_payload,)
    command.downgrade(config, "0016")
    command.upgrade(config, "head")
    service.unsave(PROGRAMME_ID, expected_revision=saved["revision"])
    with pytest.raises(RuntimeError, match="refusing to discard restorable notes"):
        command.downgrade(config, "0016")


def test_legacy_bookmark_writes_invalidate_old_undo_receipts(tmp_path):
    from uuid import UUID

    from study_abroad.agent.chat import ChatError

    workspace = BrowserWorkspace(runtime(tmp_path))
    service = DiscoveryService(workspace)
    saved = service.save(PROGRAMME_ID, expected_revision=0, note="Old personal note")
    removal = service.unsave(PROGRAMME_ID, expected_revision=saved["revision"])
    # Legacy workflow callers share this persistence seam without the browser service.
    with workspace.workflow() as workflow, workflow.records.transaction() as tx:
        tx.put("bookmark", PROGRAMME_ID, service.get(PROGRAMME_ID))
        tx.remove_bookmark(PROGRAMME_ID)
    with pytest.raises(ChatError, match="no longer be undone"):
        service.undo_unsave(PROGRAMME_ID, undo_id=UUID(removal["undo_id"]))
    assert service.saved() == []


def test_university_bookmarks_are_idempotent_and_survive_browser_restart(tmp_path):
    workspace = tmp_path / "applicant"
    workspace.mkdir()
    url = f"/api/saved/universities/{UNIVERSITY_ID}"
    with client(runtime(workspace)) as c:
        assert c.get("/api/saved/universities").json() == {"ok": True, "data": []}
        assert c.put(f"/api/saved/universities/{uuid4()}").status_code == 404
        saved = c.put(url)
        assert saved.status_code == 200
        assert saved.json() == c.put(url).json()
        university = saved.json()["data"]
        assert university["saved"] is True
        assert university["university_id"] == str(UNIVERSITY_ID)
        assert write(c, note="Keep the programme note").status_code == 200

    with client(runtime(tmp_path / "other-applicant")) as other:
        assert other.get("/api/saved/universities").json() == {"ok": True, "data": []}

    with client(runtime(workspace)) as restarted:
        assert restarted.get("/api/saved/universities").json()["data"] == [
            {"university_id": str(UNIVERSITY_ID), "saved_at": university["saved_at"]}
        ]
        assert restarted.get(f"/api/catalogue/universities/{UNIVERSITY_ID}").status_code == 200
        removed = restarted.delete(url)
        assert removed.status_code == 200
        assert removed.json() == restarted.delete(url).json()
        assert removed.json()["data"] == {"university_id": str(UNIVERSITY_ID), "saved": False}
        assert restarted.get("/api/saved/universities").json()["data"] == []
        assert restarted.get("/api/saved").json()["data"][0]["note"] == "Keep the programme note"
