"""Recovery rejects stores their normal local readers cannot reopen."""

import hashlib
import json
import sqlite3
import zipfile
from contextlib import closing, contextmanager
from uuid import UUID, uuid4

import pytest
from test_preparation_graph import FIXTURES
from test_workspace_archive import replace_archive_database

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_workflows import PreparationWorkflow
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.application.writing import Writing
from study_abroad.infrastructure.persistence.preparation_workflows import (
    WorkspacePreparationRepository,
)
from study_abroad.infrastructure.persistence.sessions import SessionStore


def synthetic_workspace(path):
    runtime = create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)
    runtime.create("Synthetic recovery chat")
    Writing(path).create("Synthetic recovery draft", "An original synthetic statement.")
    return path


@pytest.mark.parametrize("store", ["chats/sessions.sqlite3", "writing.sqlite3"])
def test_unsupported_store_cannot_be_backed_up_or_published_from_archive(tmp_path, store):
    source = synthetic_workspace(tmp_path / "source")
    valid = tmp_path / "valid.zip"
    backup(source, valid, stopped=True)
    database = source / store
    with closing(sqlite3.connect(database)) as db, db:
        if store == "chats/sessions.sqlite3":
            db.execute("PRAGMA user_version=99")
        else:
            # Keep brief_version and every old allowlisted column: this disables
            # the writer's migration yet leaves its listing contract unusable.
            db.execute("ALTER TABLE drafts DROP COLUMN brief")
    corrupted = database.read_bytes()
    before = hashlib.sha256(corrupted).hexdigest()
    with pytest.raises(ArchiveError, match="invalid saved records"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    assert not (tmp_path / "invalid.zip").exists()
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before

    with zipfile.ZipFile(valid) as archive:
        files = {entry.filename: archive.read(entry) for entry in archive.infolist()}
    metadata = json.loads(files["manifest.json"])
    metadata["files"][store].update(size=len(corrupted), sha256=before)
    files[store] = corrupted
    files["manifest.json"] = json.dumps(metadata).encode()
    invalid = tmp_path / "forged.zip"
    with zipfile.ZipFile(invalid, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    with pytest.raises(ArchiveError, match="invalid saved records"):
        restore(invalid, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before


def test_supported_store_migrations_run_only_on_validation_copy(tmp_path):
    source = synthetic_workspace(tmp_path / "source")
    database = source / "chats/sessions.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("PRAGMA user_version=3")
    before = hashlib.sha256(database.read_bytes()).hexdigest()
    archive = tmp_path / "legacy.zip"
    backup(source, archive, stopped=True)
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before
    destination = tmp_path / "restored"
    restore(archive, destination)
    with zipfile.ZipFile(archive) as saved:
        assert (destination / "chats/sessions.sqlite3").read_bytes() == saved.read(
            "chats/sessions.sqlite3"
        )
    with closing(sqlite3.connect(destination / "chats/sessions.sqlite3")) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == 3
    assert len(SessionStore(destination / "chats").list()) == 1
    assert Writing(destination).listing()["total_count"] == 1


def test_invalid_document_kind_rejected_before_publishing_restore(tmp_path):
    from test_browser_profile import application

    from study_abroad.application.browser import BrowserWorkspace

    source = tmp_path / "source"
    runtime = create_chat_runtime(workspace=source, provider="fixture", fixtures=FIXTURES)
    browser = BrowserWorkspace(runtime)
    owner = application(runtime)
    document = browser.register_upload(
        str(uuid4()), b"%PDF synthetic content", "example.pdf", "transcript"
    )["data"]
    with browser.workflow() as service:
        service.attach_document(owner, document["document_id"], expected_version=1)
    archive, destination = tmp_path / "workspace.zip", tmp_path / "destination"
    backup(source, archive, stopped=True)
    database = source / "applications.sqlite3"
    before = database.read_bytes()
    invalid = tmp_path / "unsupported.sqlite3"
    invalid.write_bytes(before)
    with closing(sqlite3.connect(invalid)) as db, db:
        db.execute(
            "UPDATE workflow_records SET payload=json_set(payload, '$.kind', ?) "
            "WHERE kind='document'",
            ("private-invalid-type",),
        )

    replace_archive_database(archive, invalid)
    with pytest.raises(ArchiveError, match="document " + document["document_id"]) as error:
        restore(archive, destination)
    assert "private-invalid-type" not in str(error.value)
    assert "example.pdf" not in str(error.value)
    assert not destination.exists()
    assert database.read_bytes() == before
    assert (
        browser.application_detail(owner)["documents"][0]["document_id"] == document["document_id"]
    )
    with closing(sqlite3.connect(database)) as db, db:
        db.execute(
            "UPDATE workflow_records SET payload=json_set(payload,'$.kind','invalid') "
            "WHERE kind='document'"
        )
    target = tmp_path / "unsupported.zip"
    with pytest.raises(ArchiveError, match="document " + document["document_id"]):
        backup(source, target, stopped=True)
    assert not target.exists()


def test_workflow_validation_covers_the_entire_record_kind_constraint(tmp_path):
    import re

    from study_abroad.application.workspace_validation import (
        RECORDS,
        InvalidRecord,
        validate_database,
    )
    from study_abroad.infrastructure.persistence.database import initialize_database

    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    with closing(sqlite3.connect(database)) as db, db:
        schema = db.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'workflow_records'"
        ).fetchone()[0]
        kinds = set(re.findall(r"'([a-z_]+)'", schema))
        assert kinds == set(RECORDS)
        for kind in kinds:
            identifier = uuid4()
            db.execute(
                "INSERT INTO workflow_records(kind,record_id,payload) VALUES(?,?,?)",
                (kind, identifier.hex, json.dumps({"unsupported_private_input": "not for logs"})),
            )
            db.commit()
            with pytest.raises(InvalidRecord, match=f"{kind} {identifier}") as error:
                validate_database(database, database.name)
            assert "private_input" not in str(error.value)
            db.execute("DELETE FROM workflow_records WHERE record_id=?", (identifier.hex,))


@pytest.mark.parametrize(
    "record,expected",
    [
        ("binding", "active task for chat"),
        ("action", "task action for chat"),
        ("mail", "saved mail record"),
    ],
)
def test_staging_rejects_unreadable_task_ownership_or_mail(tmp_path, record, expected):
    root = tmp_path / "source"
    runtime = create_chat_runtime(workspace=root, provider="fixture", fixtures=FIXTURES)
    chats = [UUID(runtime.create()["session_id"]) for _ in range(2)]
    workflows = [uuid4(), uuid4()]
    with WorkspacePreparationRepository(runtime.applications).transaction() as tx:
        for chat, workflow in zip(chats, workflows, strict=True):
            tx.put_workflow(
                PreparationWorkflow(
                    workflow_id=workflow,
                    chat_id=chat,
                    request={"source_url": "https://example.invalid/"},
                    source_mode="fixture",
                ),
                expected_revision=None,
            )
            tx.activate(chat, workflow, 0)
            tx.put_action(chat, "private-test-input", "a" * 64, workflow)
    archive = tmp_path / "valid.zip"
    backup(root, archive, stopped=True)
    database = root / "applications.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        if record == "binding":
            db.execute(
                "UPDATE preparation_bindings SET workflow_id=? WHERE chat_id=?",
                (workflows[1].hex, chats[0].hex),
            )
        elif record == "action":
            db.execute(
                "UPDATE preparation_actions SET workflow_id=? WHERE chat_id=?",
                (workflows[1].hex, chats[0].hex),
            )
        else:
            db.execute("INSERT INTO gmail_pilot(key,payload) VALUES('connection', '{}')")
    with pytest.raises(ArchiveError, match=expected):
        backup(root, tmp_path / "invalid.zip", stopped=True)
    replace_archive_database(archive, database)
    destination = tmp_path / "restored"
    with pytest.raises(ArchiveError, match=expected) as exc:
        restore(archive, destination)
    assert "private-test-input" not in str(exc.value)
    assert not destination.exists()


@pytest.fixture(scope="module")
def mail_archive(tmp_path_factory):
    from test_gmail_pilot import body, connected, mail, other_application, review, runtime
    from test_gmail_review_fixes import correction

    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.gmail import GmailPilot

    root = tmp_path_factory.mktemp("mail-archive")
    source = root / "source"
    rt, owner, pilot, provider, _, _ = connected(source)
    other = other_application(rt)
    chat = rt.create()["session_id"]
    rt.select(chat, owner)
    request = body()
    request["application_id"] = owner
    request["expected_application_version"] = request.pop("application_version")
    inquiry = rt.applications.prepare_inquiry_draft(
        request,
        action_id="synthetic-inquiry",
        chat_id=chat,
        selected_application_id=owner,
        expected_binding_revision=rt.preparation_tasks.context(chat)["workflow_binding_revision"],
        permission_check=lambda: None,
    )
    assert inquiry["ok"]
    [local] = pilot.application_view(owner)["drafts"]
    reviewed = pilot.review_draft(owner, local["draft_id"], review(local))
    draft = pilot.approve(owner, local["draft_id"], review(reviewed))
    assert pilot.send(owner, draft["draft_id"], review(draft))["state"] == "sent"
    provider.messages["thread1"] = {
        "id": "thread1",
        "messages": [mail("reply1", thread="thread1")],
        "historyId": "synthetic-history",
    }
    pilot.poll()
    pilot.correct_association(other, correction(pilot, owner, other))
    archive = root / "valid.zip"
    backup(source, archive, stopped=True)
    restored = root / "restored"
    restore(archive, restored)
    reopened = GmailPilot(BrowserWorkspace(runtime(restored)), None, None)
    assert reopened.status()["restore_notice"]
    assert reopened.notifications()[0]["application_id"] == other
    assert reopened.application_view(owner)["attempts"][0]["draft_id"] == draft["draft_id"]
    return archive


@contextmanager
def rejected_mail_archive(tmp_path, mail_archive):
    archive = tmp_path / "broken.zip"
    archive.write_bytes(mail_archive.read_bytes())
    source = tmp_path / "source"
    restore(archive, source)
    database = source / "applications.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        yield db
    with pytest.raises(ArchiveError, match="saved mail record"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    replace_archive_database(archive, database)
    destination = tmp_path / "destination"
    with pytest.raises(ArchiveError, match="saved mail record") as exc:
        restore(archive, destination)
    assert "private change" not in str(exc.value)
    assert "example.invalid" not in str(exc.value)
    assert not destination.exists()


@pytest.mark.parametrize(
    "kind,field",
    [
        ("thread", "application_id"),
        ("message", "application_id"),
        ("association", "application_id"),
        ("draft", "application_id"),
        ("attempt", "application_id"),
        ("correction", "old_application_id"),
        ("correction", "new_application_id"),
        ("correction", "previous_threads[0].application_id"),
        ("inquiry_action", "result.data.application_id"),
    ],
)
def test_staging_rejects_missing_mail_owners(tmp_path, mail_archive, kind, field):
    with rejected_mail_archive(tmp_path, mail_archive) as db:
        changed = db.execute(
            "UPDATE gmail_pilot SET payload=json_set(payload,?,?) WHERE key LIKE ?",
            ("$." + field, str(uuid4()), kind + ":%"),
        )
        assert changed.rowcount == 1


@pytest.mark.parametrize(
    "corruption",
    [
        "unsupported_state",
        "missing_draft",
        "wrong_draft_key",
        "wrong_attempt_key",
        "changed_body",
        "application_id",
        "account",
        "generation",
        "message_id",
        "digest",
    ],
)
def test_staging_rejects_unreadable_delivery_or_mismatched_draft(
    tmp_path, mail_archive, corruption
):
    with rejected_mail_archive(tmp_path, mail_archive) as db:
        if corruption == "missing_draft":
            changed = db.execute("DELETE FROM gmail_pilot WHERE key LIKE 'draft:%'")
        elif corruption in {"wrong_draft_key", "wrong_attempt_key"}:
            prefix = "draft:" if corruption == "wrong_draft_key" else "attempt:"
            changed = db.execute(
                "UPDATE gmail_pilot SET key=? WHERE key LIKE ?",
                (prefix + str(uuid4()), prefix + "%"),
            )
        elif corruption == "changed_body":
            changed = db.execute(
                "UPDATE gmail_pilot SET payload=json_set(payload, '$.body', 'private change') "
                "WHERE key LIKE 'draft:%'"
            )
        else:
            field = "state" if corruption == "unsupported_state" else corruption
            replacement = "private change"
            if field == "application_id":
                # Both applications exist, so a simple owner-existence check cannot detect this.
                replacement = db.execute(
                    "SELECT json_extract(payload,'$.new_application_id') FROM gmail_pilot "
                    "WHERE key LIKE 'correction:%'"
                ).fetchone()[0]
            changed = db.execute(
                "UPDATE gmail_pilot SET payload=json_set(payload,?,?) WHERE key LIKE 'attempt:%'",
                ("$." + field, replacement),
            )
        assert changed.rowcount == 1


@pytest.mark.parametrize("record", ["portal_action", "application_lifecycle"])
def test_restored_action_receipts_cannot_replay_for_another_application(tmp_path, record):
    from study_abroad.application.home_journey import update_lifecycle
    from study_abroad.application.portal_pilot import PortalPilot, StartPreparation
    from study_abroad.application.runtime import open_workflow

    source = tmp_path / "source"
    request = StartPreparation(
        action_id=uuid4(),
        application_kind="admission",
        instruction_language="English",
        confirmed_exact_route=True,
    )
    with open_workflow(source, FIXTURES) as service:
        portal = PortalPilot(service).start(request)
        owner = UUID(portal["application_id"])
        edit = (owner, str(uuid4()), 1, "applicant_reported", True, "synthetic-fingerprint")
        saved = update_lifecycle(service, *edit)
    archive = tmp_path / "valid.zip"
    backup(source, archive, stopped=True)
    control = tmp_path / "control"
    restore(archive, control)
    with open_workflow(control, FIXTURES) as service:
        assert PortalPilot(service).start(request) == portal
        assert update_lifecycle(service, *edit) == saved
    database = source / "applications.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        if record == "portal_action":
            changed = db.execute(
                "UPDATE workflow_records SET payload=json_set(payload,'$.result.application_id',?) "
                "WHERE kind='portal_action'",
                (str(uuid4()),),
            )
        else:
            changed = db.execute(
                "UPDATE saved_preparation_actions "
                "SET payload=json_set(payload,'$.result.application_id',?) "
                "WHERE operation='application_lifecycle'",
                (str(uuid4()),),
            )
        assert changed.rowcount == 1
    replace_archive_database(archive, database)
    destination = tmp_path / "destination"
    with pytest.raises(ArchiveError, match="invalid saved records"):
        restore(archive, destination)
    assert not destination.exists()
