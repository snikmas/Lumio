"""Hard interruption of synthetic uploads in isolated workspaces."""

import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from uuid import uuid4

import pytest
from test_browser_profile import application
from test_browser_workspace import client, runtime
from test_workspace_archive import replace_archive_database

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.infrastructure.documents import LocalDocumentStore

INTERRUPTED_UPLOAD = """
import os
import sys
from pathlib import Path
from study_abroad.application import document_registration
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.infrastructure.documents import LocalDocumentStore

root, action, window = sys.argv[1:]
browser = BrowserWorkspace(create_chat_runtime(
    workspace=Path(root), provider="fixture", fixtures=Path("tests/fixtures/programmes")
))

def stop_after(target, name):
    operation = getattr(target, name)
    def interrupt(*args, **kwargs):
        operation(*args, **kwargs)
        os._exit(44)
    setattr(target, name, interrupt)

if window == "journal":
    stop_after(LocalDocumentStore, "keep_registration_for_recovery")
elif window == "publication":
    stop_after(LocalDocumentStore, "register")
elif window == "commit":
    stop_after(document_registration, "_register")
else:
    LocalDocumentStore.clear_registration_recovery = lambda *args: os._exit(44)
browser.register_upload(action, b"%PDF synthetic original", "example.pdf", "transcript")
"""


@pytest.mark.parametrize("window", ["journal", "publication", "commit", "receipt"])
def test_upload_survives_a_hard_stop_and_reopens_once(tmp_path, window):
    root = tmp_path / "workspace"
    app_id = application(runtime(root))
    action = str(uuid4())
    result = subprocess.run(
        [sys.executable, "-c", INTERRUPTED_UPLOAD, str(root), action, window],
        timeout=20,
    )
    assert result.returncode == 44
    store = LocalDocumentStore(root)
    [(pending, action_id)] = store.pending_registrations()
    assert str(action_id) == action
    assert store.path_for(pending).exists() is (window != "journal")
    with closing(sqlite3.connect(root / "applications.sqlite3")) as db:
        count = db.execute("SELECT count(*) FROM workflow_records WHERE kind='document'").fetchone()
        assert count == (int(window in {"commit", "receipt"}),)
    if window != "journal":
        interrupted_archive = tmp_path / "interrupted.zip"
        backup(root, interrupted_archive, stopped=True)
        copy = tmp_path / "interrupted-restored"
        restore(interrupted_archive, copy)
        recovered = BrowserWorkspace(runtime(copy))
        assert recovered.actions.lookup(action, "documents")["state"] == "done"
        assert recovered.document_list()[0]["document_id"] == str(pending.document_id)
    reopened = BrowserWorkspace(runtime(root))
    assert store.pending_registrations() == []
    if window != "journal":
        assert reopened.actions.lookup(action, "documents")["state"] == "done"
        assert reopened.document_list()[0]["document_id"] == str(pending.document_id)
    args = (action, b"%PDF synthetic original", "example.pdf", "transcript")
    uploaded = reopened.register_upload(*args)
    assert uploaded["ok"]
    with pytest.raises(ChatError) as changed:
        reopened.register_upload(action, b"Different file", "example.pdf", "transcript")
    assert changed.value.code == "action_conflict"
    assert len(list(store.originals.iterdir())) == 1
    assert len(reopened.document_list()) == 1
    [receipt] = reopened.actions.list("documents")
    assert receipt["state"] == "done" and receipt["result"] == uploaded
    with reopened.workflow() as service:
        service.attach_document(app_id, uploaded["data"]["document_id"], expected_version=1)
    archive, destination = tmp_path / "saved.zip", tmp_path / "copy"
    backup(root, archive, stopped=True)
    restore(archive, destination)
    restored = BrowserWorkspace(runtime(destination))
    assert restored.application_detail(app_id) == reopened.application_detail(app_id)
    assert restored.register_upload(*args) == uploaded
    assert len(restored.document_list()) == 1
    assert len(restored.actions.list("documents")) == 1
    assert (restored.download(uploaded["data"]["document_id"])[0]).read_bytes() == args[1]


def test_recovery_preserves_unknown_copies_and_forged_registration_paths(tmp_path):
    root = tmp_path / "source"
    view = BrowserWorkspace(runtime(root))
    saved = view.register_upload(str(uuid4()), b"%PDF synthetic original", "example.pdf", "other")
    original = view.download(saved["data"]["document_id"])[0]
    unknown = original.parent / f"{uuid4()}.pdf"
    unknown.write_bytes(original.read_bytes())
    with pytest.raises(ArchiveError, match="Unreferenced originals"):
        backup(root, tmp_path / "bad.zip", stopped=True)
    with closing(sqlite3.connect(root / "applications.sqlite3")) as db:
        row = db.execute("SELECT payload FROM workflow_records WHERE kind='document'").fetchone()
    identifier = str(uuid4())
    forged = {
        **json.loads(row[0]),
        "document_id": identifier,
        "relative_path": "originals/" + unknown.name,
    }
    marker = root / ".registration-recovery" / f"{identifier}.json"
    marker.write_text(json.dumps(forged))
    with pytest.raises(ValueError, match="metadata does not match"):
        BrowserWorkspace(runtime(root))
    assert original.read_bytes() == unknown.read_bytes() == b"%PDF synthetic original"
    assert marker.exists()


def test_published_upload_reports_uncertainty_and_recovers_with_the_same_id(tmp_path, monkeypatch):
    from study_abroad.application import document_registration
    from study_abroad.application.errors import ApplicationStorageBusy

    root = tmp_path / "workspace"
    action = str(uuid4())
    headers = {"x-action-id": action, "x-document-name": "example.pdf", "x-document-kind": "cv"}
    content = b"%PDF synthetic original"

    def busy(*args):
        raise ApplicationStorageBusy("Synthetic database contention")

    with client(runtime(root)) as api:
        with monkeypatch.context() as patch:
            patch.setattr(document_registration, "_register", busy)
            response = api.post("/api/documents", content=content, headers=headers)
        assert response.json()["error"]["code"] == "outcome_unknown"
        [(pending, request)] = LocalDocumentStore(root).pending_registrations()
        assert str(request) == action
        retried = api.post("/api/documents", content=content, headers=headers)
        assert retried.json()["data"]["document_id"] == str(pending.document_id)
    reopened = BrowserWorkspace(runtime(root))
    assert len(reopened.document_list()) == len(list((root / "originals").iterdir())) == 1
    [receipt] = reopened.actions.list("documents")
    assert receipt["state"] == "done" and receipt["id"] == action


@pytest.mark.parametrize("legacy", [False, True])
def test_restore_checks_registration_against_committed_metadata(tmp_path, monkeypatch, legacy):
    root = tmp_path / "workspace"
    browser = BrowserWorkspace(runtime(root))
    with monkeypatch.context() as patch:
        patch.setattr(LocalDocumentStore, "clear_registration_recovery", lambda *_: None)
        browser.register_upload(str(uuid4()), b"%PDF synthetic", "example.pdf", "identity")
    [marker] = (root / ".registration-recovery").glob("*.json")
    if legacy:
        payload = json.loads(marker.read_bytes())
        del payload["upload_action_id"]
        marker.write_text(json.dumps(payload))
    database = root / "applications.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        db.execute(
            "UPDATE workflow_records SET payload=json_set(payload,'$.display_name','Alias',"
            "'$.metadata_version',2) WHERE kind='document'"
        )
    archive = tmp_path / "archive.zip"
    backup(root, archive, stopped=True)
    valid = tmp_path / "valid"
    restore(archive, valid)
    assert BrowserWorkspace(runtime(valid)).document_list()[0]["display_name"] == "Alias"
    with closing(sqlite3.connect(database)) as db, db:
        db.execute(
            "UPDATE workflow_records SET payload=json_set(payload,'$.kind','cv') "
            "WHERE kind='document'"
        )
    with pytest.raises(ArchiveError, match="Invalid document recovery record"):
        backup(root, tmp_path / "invalid.zip", stopped=True)

    replace_archive_database(archive, database)
    destination = tmp_path / "invalid"
    with pytest.raises(ArchiveError, match="Invalid document recovery record"):
        restore(archive, destination)
    assert not destination.exists()
