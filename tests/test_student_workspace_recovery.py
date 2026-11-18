"""Recover a synthetic application, chat, applicant profile, and versioned writing together."""

import hashlib
import sqlite3
from contextlib import closing
from io import BytesIO
from uuid import UUID, uuid4
from zipfile import ZipFile

from test_browser_workspace import act, client, create, inspect, runtime, save_payload, view
from test_writing import create as create_draft

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.workspace_archive import backup, restore

SCHOOL_TEXT = "示例大学\nSynthetic BSc, 2019–2023"
ORIGINAL = b"%PDF-1.4 synthetic original for the recovery test"
DRAFT_V1 = "原稿\nMy initial synthetic statement."
DRAFT_V2 = "复核版本\nThe revision saved to the document library."


def data(response):
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["ok"], result
    return result["data"]


def mutate(request, path, **fields):
    return data(request(path, json={"action_id": str(uuid4()), **fields}))


def apply_snapshot(browser, application):
    path = f"/api/applications/{application}/profile-snapshot"
    preview = data(browser.get(path))
    return mutate(
        browser.post,
        path,
        confirmed=True,
        expected_profile_version=preview["expected_profile_version"],
        expected_application_version=preview["expected_application_version"],
    )["profile_snapshot"]


def writing_columns(workspace):
    with closing(sqlite3.connect(workspace / "writing.sqlite3")) as db:
        return {row[1] for row in db.execute("PRAGMA table_info(revisions)")}


def test_application_chat_and_fixed_export_survive_legacy_workspace_recovery(tmp_path):
    source = tmp_path / "older-workspace"
    with client(runtime(source)) as browser:
        chat = create(browser)
        assert inspect(browser, chat)["result"]["kind"] == "preview"
        assert data(browser.get("/api/applications")) == []
        saved = data(browser.post(f"/api/chats/{chat}/actions", json=save_payload(browser, chat)))
        application = saved["result"]["data"]["application_id"]
        app_path = f"/api/applications/{application}"
        act(browser, chat, "message", message="status")
        old_chat = view(browser, chat)
        assert old_chat["messages"] and old_chat["selected_application_id"] == application

        document = data(
            browser.post(
                "/api/documents",
                content=ORIGINAL,
                headers={
                    "X-Action-ID": str(uuid4()),
                    "X-Document-Name": "synthetic-transcript.pdf",
                    "X-Document-Kind": "transcript",
                },
            )
        )
        document_id = document["document_id"]
        document_path = f"/api/documents/{document_id}"
        mutate(
            browser.put,
            "/api/profile",
            expected_version=0,
            confirmed=True,
            fields={"education": SCHOOL_TEXT, "subject_goal": "Synthetic science"},
        )
        mutate(
            browser.post,
            "/api/profile/documents",
            expected_version=1,
            document_id=document_id,
            document_version=document["version"],
        )
        old_snapshot = apply_snapshot(browser, application)
        old_application = data(browser.get(app_path))
        assert old_snapshot["fields"]["education"] == SCHOOL_TEXT
        assert old_snapshot["documents"] == [
            {"document_id": document_id, "document_version": document["version"]}
        ]
        assert old_application["documents"][0]["document_id"] == document_id
        _, draft = create_draft(browser, text=DRAFT_V1)
        draft_id = draft["draft_id"]
        draft_path = f"/api/writing/{draft_id}"

    # The former schema differs by this one nullable column. All rows above use normal APIs.
    assert "rich_text" in writing_columns(source)
    with closing(sqlite3.connect(source / "writing.sqlite3")) as db, db:
        db.execute("ALTER TABLE revisions DROP COLUMN rich_text")
    original_file = f"originals/{document_id}.pdf"
    original_hash = hashlib.sha256(ORIGINAL).hexdigest()
    assert hashlib.sha256((source / original_file).read_bytes()).hexdigest() == original_hash
    legacy_archive, migrated = tmp_path / "legacy.zip", tmp_path / "migrated"
    backup(source, legacy_archive, stopped=True)
    restore(legacy_archive, migrated)
    assert "rich_text" not in writing_columns(migrated)

    with client(runtime(migrated)) as browser:
        assert data(browser.get(app_path)) == old_application
        assert view(browser, chat)["messages"] == old_chat["messages"]
        assert data(browser.get("/api/profile"))["fields"]["education"] == SCHOOL_TEXT
        migrated_draft = data(browser.get(draft_path))
        assert migrated_draft["version"] == 1 and migrated_draft["text"] == DRAFT_V1
        v1 = migrated_draft["original"]
        assert "rich_text" in writing_columns(migrated)

        mutate(
            browser.put,
            "/api/profile",
            expected_version=old_snapshot["profile_version"],
            confirmed=True,
            fields={"education": SCHOOL_TEXT, "school": {"kind": "custom", "label": "示例大学"}},
        )
        assert data(browser.get(app_path))["profile_snapshot"] == old_snapshot
        new_snapshot = apply_snapshot(browser, application)
        assert new_snapshot["fields"]["school"]["label"] == "示例大学"
        mutate(
            browser.put,
            f"{document_path}/display-name",
            expected_metadata_version=1,
            display_name="复核后的成绩单",
        )

        heading, paragraph = DRAFT_V2.split("\n")
        formatted = {
            "schema_version": 1,
            "blocks": [
                {"type": "heading1", "runs": [{"text": heading, "bold": True}]},
                {"type": "paragraph", "runs": [{"text": paragraph}]},
            ],
        }
        version_two = mutate(
            browser.put, draft_path, expected_version=1, text=DRAFT_V2, rich_text=formatted
        )
        assert version_two["version"] == 2 and version_two["rich_text"] == formatted
        export_payload = {"action_id": str(uuid4()), "version": 2, "format": "docx"}
        export = data(browser.post(f"{draft_path}/library", json=export_payload))
        assert (export["draft_id"], export["draft_version"], export["format"]) == (
            draft_id,
            2,
            "docx",
        )
        export_path = f"/api/documents/{export['document_id']}"
        downloaded = browser.get(f"{export_path}/download")
        assert downloaded.status_code == 200
        export_hash = hashlib.sha256(downloaded.content).hexdigest()
        with ZipFile(BytesIO(downloaded.content)) as document_file:
            xml = document_file.read("word/document.xml").decode("utf-8")
            assert heading in xml and paragraph in xml

        latest = mutate(browser.put, draft_path, expected_version=2, text="A later edit.")
        assert latest["version"] == 3
        before_restore = data(browser.get(app_path))

    updated_archive, reopened = tmp_path / "updated.zip", tmp_path / "reopened"
    backup(migrated, updated_archive, stopped=True)
    restore(updated_archive, reopened)
    assert hashlib.sha256((reopened / original_file).read_bytes()).hexdigest() == original_hash
    export_file = reopened / "exports" / f"{export['document_id']}.docx"
    assert hashlib.sha256(export_file.read_bytes()).hexdigest() == export_hash

    reopened_runtime = runtime(reopened)
    with client(reopened_runtime) as browser:
        assert data(browser.get(app_path)) == before_restore
        assert before_restore["profile_snapshot"] == new_snapshot
        assert data(browser.get(draft_path)) == latest
        assert data(browser.get(f"{draft_path}/versions/1")) == v1
        assert data(browser.get(f"{draft_path}/versions/2"))["rich_text"] == formatted
        assert data(browser.post(f"{draft_path}/library", json=export_payload)) == export
        entries = data(browser.get("/api/library"))["entries"]
        assert sorted(entry["entry_type"] for entry in entries) == ["draft", "export", "original"]
        exported = next(entry for entry in entries if entry["entry_type"] == "export")
        assert (exported["draft_id"], exported["draft_version"]) == (draft_id, 2)
        renamed = next(entry for entry in entries if entry["entry_type"] == "original")
        assert renamed["display_name"] == "复核后的成绩单"
        assert renamed["version"] == document["version"] and renamed["metadata_version"] == 2
        assert browser.get(f"{document_path}/download").content == ORIGINAL
        assert hashlib.sha256(browser.get(f"{export_path}/download").content).hexdigest() == (
            export_hash
        )
        assert view(browser, chat)["messages"] == old_chat["messages"]
        assert view(browser, chat)["selected_application_id"] == application
        fresh = view(browser, create(browser))
        assert fresh["selected_application_id"] is None and fresh["messages"] == []
        act(browser, chat, "message", message="status")
        resumed = view(browser, chat)
        assert resumed["messages"][: len(old_chat["messages"])] == old_chat["messages"]
        assert len(resumed["messages"]) > len(old_chat["messages"])
        assert resumed["selected_application_id"] == application

    with (
        BrowserWorkspace(reopened_runtime).workflow() as service,
        service.records.transaction(write=False) as tx,
    ):
        history = tx.preparation(UUID(application)).history
        assert history[-1]["previous"]["profile_snapshot"] == old_snapshot
