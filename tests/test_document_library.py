"""Real local HTTP, SQLite, and archive flows with synthetic file bytes only."""

import hashlib
import json
import sqlite3
import struct
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from io import BytesIO
from threading import Event
from uuid import UUID, uuid4
from zipfile import ZipFile
from zlib import compress, crc32

import pytest
from test_application_documents import request_body
from test_browser_profile import application
from test_browser_workspace import client, runtime
from test_workspace_archive import rewrite

from study_abroad.agent.chat import ChatError
from study_abroad.application import document_library
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.document_library import DocumentLibrary
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.documents import LocalDocumentStore, export_document_id

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def png_chunk(kind, content):
    return (
        struct.pack(">I", len(content)) + kind + content + struct.pack(">I", crc32(kind + content))
    )


PNG = (
    PNG_SIGNATURE
    + png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    + png_chunk(b"tEXt", b"Comment\x00Ignored synthetic metadata")
    + png_chunk(b"IDAT", compress(b"\x00\xff\x00\x00"))
    + png_chunk(b"IEND", b"")
)


def upload(browser, name, content, *, action_id=None):
    response = browser.post(
        "/api/documents",
        content=content,
        headers={"x-action-id": action_id or str(uuid4()), "x-document-name": name},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def draft(browser, title="Synthetic draft", text="Synthetic saved revision one."):
    response = browser.post(
        "/api/writing", json={"action_id": str(uuid4()), "title": title, "text": text}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]["draft_id"]


def export_body(version=1, format="txt"):
    return {"action_id": str(uuid4()), "version": version, "format": format}


def rename_body(display_name, version=1):
    return {
        "action_id": str(uuid4()),
        "display_name": display_name,
        "expected_metadata_version": version,
    }


def writing_fixture(saved, format):
    return saved["text"].encode() if format == "txt" else f"{format}:{saved['text']}".encode()


@pytest.fixture
def renderer(monkeypatch):
    monkeypatch.setattr(document_library, "render_revision", writing_fixture)


def test_duplicate_originals_keep_their_upload_times_on_retry_and_reload(tmp_path):
    with client(runtime(tmp_path)) as browser:
        action_id = str(uuid4())
        first = upload(browser, "synthetic.png", PNG, action_id=action_id)
        second = upload(browser, "synthetic.png", PNG)
        assert first == upload(browser, "synthetic.png", PNG, action_id=action_id)
        assert first["document_id"] != second["document_id"]
        assert datetime.fromisoformat(first["uploaded_at"]) <= datetime.fromisoformat(
            second["uploaded_at"]
        )
    with client(runtime(tmp_path)) as browser:
        rows = browser.get("/api/library").json()["data"]["entries"]
        assert {row["document_id"]: row["uploaded_at"] for row in rows} == {
            original["document_id"]: original["uploaded_at"] for original in [first, second]
        }


def test_rename_legacy_metadata_preserves_bytes_versions_associations_and_restart(tmp_path):
    source = tmp_path / "source"
    rt = runtime(source)
    app_id = application(rt)
    with client(rt) as browser:
        original = upload(browser, "synthetic.png", PNG)
        identifier = original["document_id"]
        path = f"/api/documents/{identifier}"
        assert (
            browser.post(
                f"/api/applications/{app_id}/documents", json=request_body(original)
            ).status_code
            == 200
        )
        assert (
            browser.post(
                "/api/profile/documents",
                json={
                    "action_id": str(uuid4()),
                    "expected_version": 0,
                    "document_id": identifier,
                    "document_version": 1,
                },
            ).status_code
            == 200
        )
        with sqlite3.connect(source / "applications.sqlite3") as db:
            db.execute(
                "UPDATE workflow_records SET payload=json_remove(payload, '$.display_name', "
                "'$.metadata_version', '$.draft_id', '$.draft_version', '$.format', "
                "'$.renderer_edition') "
                "WHERE kind='document'"
            )
            old = json.loads(
                db.execute("SELECT payload FROM workflow_records WHERE kind='document'").fetchone()[
                    0
                ]
            )
        assert original["display_name"] == original["filename"] == "synthetic.png"
        assert original["metadata_version"] == 1
        assert browser.get("/api/documents").json()["data"][0]["metadata_version"] == 1
    archive = tmp_path / "legacy.zip"
    restored = tmp_path / "legacy-restored"
    backup(source, archive, stopped=True)
    restore(archive, restored)
    with client(runtime(restored)) as browser:
        legacy = browser.get("/api/documents").json()["data"][0]
        assert (legacy["display_name"], legacy["metadata_version"]) == ("synthetic.png", 1)
        assert browser.get(f"{path}/download").content == PNG
    with client(rt) as browser:
        LocalDocumentStore(source).keep_registration_for_recovery(Document.model_validate(old))
        body = rename_body("  Synthetic display 名稱  ")
        renamed = browser.put(f"{path}/display-name", json=body)
        assert renamed.status_code == 200, renamed.text
        row = renamed.json()["data"]
        assert row["display_name"] == "Synthetic display 名稱"
        assert row["metadata_version"] == 2
        assert row["version"] == 1 and row["filename"] == "synthetic.png"
        assert row["application_ids"] == [app_id] and row["profile_associated"] is True
        assert {"relative_path", "sha256", "renderer_edition"}.isdisjoint(row)
        assert (
            browser.put(f"{path}/display-name", json=rename_body(row["display_name"], 2)).json()[
                "data"
            ]
            == row
        )
        for bad in (True, 0):
            assert (
                browser.put(f"{path}/display-name", json=rename_body("New", bad)).status_code == 422
            )
        stale = browser.put(f"{path}/display-name", json=rename_body("Stale"))
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "document_metadata_conflict"
        changed = browser.put(f"{path}/display-name", json={**body, "display_name": "Changed"})
        assert changed.json()["error"]["code"] == "action_conflict"
        with sqlite3.connect(source / "applications.sqlite3") as db:
            new = json.loads(
                db.execute("SELECT payload FROM workflow_records WHERE kind='document'").fetchone()[
                    0
                ]
            )
        assert {key: new[key] for key in old} == old
    with client(runtime(source)) as browser:
        assert browser.put(f"{path}/display-name", json=body).json() == renamed.json()
        assert browser.get("/api/documents").json()["data"] == [row]
        download = browser.get(f"{path}/download")
        assert (
            download.content == PNG
            and 'filename="synthetic.png"' in download.headers["content-disposition"]
        )
        upload(browser, "another.png", PNG)
    assert not LocalDocumentStore(source).registrations_to_recover()


def word_package(body, *, doctype=""):
    result = BytesIO()
    with ZipFile(result, "w") as output:
        namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        output.writestr(
            "word/document.xml",
            f'{doctype}<w:document xmlns:w="{namespace}"><w:body>{body}</w:body></w:document>',
        )
        output.writestr("word/_rels/document.xml.rels", "https://example.invalid/external-resource")
        output.writestr("word/media/image1.png", b"synthetic ignored embedded content")
    return result.getvalue()


def test_preview_rejects_invalid_bytes_and_preserves_fallback_download(tmp_path):
    with client(runtime(tmp_path)) as browser:
        assert browser.get(f"/api/documents/{uuid4()}/preview").status_code == 404
        html = b"<html><script>fetch('https://example.invalid')</script></html>"
        malicious_docx = word_package(
            "<w:p><w:r><w:t>&external;</w:t></w:r></w:p>",
            doctype='<!DOCTYPE document [<!ENTITY external SYSTEM "https://example.invalid/">]>',
        )
        active_pdf = b"%PDF-1.7 /OpenAction << /S /JavaScript /JS (synthetic) >>"
        for name, content in (
            ("fake.png", html),
            ("unsafe.docx", malicious_docx),
            ("active.pdf", active_pdf),
        ):
            identifier = upload(browser, name, content)["document_id"]
            response = browser.get(f"/api/documents/{identifier}/preview")
            assert response.status_code == 415, response.text
            assert response.json()["error"]["code"] == "document_preview_unavailable"
            assert browser.get(f"/api/documents/{identifier}/download").content == content
        identifier = upload(browser, "tampered.png", PNG)["document_id"]
        (tmp_path / "originals" / f"{identifier}.png").write_bytes(html)
        rejected = browser.get(f"/api/documents/{identifier}/preview")
        assert rejected.status_code == 409
        assert rejected.json()["error"]["code"] == "document_unverifiable"
        assert html not in rejected.content


def test_preview_passes_verified_suffix_and_page_and_handles_unavailable_renderer(
    tmp_path, monkeypatch
):
    calls = []

    def preview(content, suffix, page):
        calls.append((content, suffix, page))
        return (PNG, "image/png", 2) if page <= 2 else None

    monkeypatch.setattr(document_library, "preview_document", preview)
    with client(runtime(tmp_path)) as browser:
        original = b"Synthetic preview integration bytes"
        identifier = upload(browser, "uppercase.PDF", original)["document_id"]
        path = f"/api/documents/{identifier}"
        first = browser.get(f"{path}/preview")
        second = browser.get(f"{path}/preview?page=2")
        assert calls == [(original, ".pdf", 1), (original, ".pdf", 2)]
        for result in (first, second):
            assert result.content == PNG and result.headers["content-type"] == "image/png"
            assert result.headers["content-disposition"] == "inline"
            assert "default-src 'none'" in result.headers["content-security-policy"]
            assert "no-store" in result.headers["cache-control"]
            assert (
                result.headers["x-preview-pages"] == result.headers["x-preview-page-count"] == "2"
            )
        assert browser.get(f"{path}/preview?page=3").status_code == 415
        for invalid in ("0", "101", "1.5", "true"):
            assert browser.get(f"{path}/preview?page={invalid}").status_code == 422
        monkeypatch.setattr(document_library, "preview_document", lambda *_: None)
        assert browser.get(f"{path}/preview").status_code == 415
        assert browser.get(f"{path}/download").content == original


@pytest.mark.parametrize("format", ["png", "docx"])
def test_real_safe_preview_rasterizes_and_keeps_download(tmp_path, format):
    original = (
        PNG
        if format == "png"
        else word_package(
            '<w:p><w:r><w:t>First synthetic page</w:t><w:br w:type="page"/>'
            "<w:t>Another synthetic second page</w:t></w:r></w:p>"
        )
    )
    page_count = 1 if format == "png" else 2
    with client(runtime(tmp_path)) as browser:
        identifier = upload(browser, f"synthetic.{format}", original)["document_id"]
        path = f"/api/documents/{identifier}"
        first = browser.get(f"{path}/preview")
        assert browser.get(f"{path}/download").content == original
        if first.status_code == 415:
            pytest.skip(f"Optional confined {format.upper()} preview tools unavailable")
        assert first.status_code == 200, first.text
        assert first.content.startswith(PNG_SIGNATURE) and first.content != original
        assert first.headers["x-preview-pages"] == str(page_count)
        assert first.headers["x-preview-page-count"] == str(page_count)
        if page_count == 2:
            second = browser.get(f"{path}/preview?page=2")
            assert second.status_code == 200 and second.content.startswith(PNG_SIGNATURE)
            assert second.content != first.content
        assert browser.get(f"{path}/preview?page={page_count + 1}").status_code == 415


def test_fixed_library_uses_exact_saved_revision_and_no_editable_body(tmp_path, monkeypatch):
    source = tmp_path / "source"
    with client(runtime(source)) as browser:
        assert browser.get("/api/library").json()["data"]["entries"] == []
        identifier = draft(browser)
        original = upload(browser, "evidence.png", PNG)
        path = f"/api/writing/{identifier}"
        edited = browser.put(
            path,
            json={
                "action_id": str(uuid4()),
                "expected_version": 1,
                "text": "Synthetic new editor text.",
            },
        )
        assert edited.status_code == 200, edited.text
        body = export_body()
        saved = browser.post(f"{path}/library", json=body)
        assert saved.status_code == 200, saved.text
        fixed = saved.json()["data"]
        assert (fixed["entry_type"], fixed["kind"], fixed["draft_version"], fixed["format"]) == (
            "export",
            "statement",
            1,
            "txt",
        )
        assert fixed["draft_id"] == identifier and fixed["metadata_version"] == 1
        assert fixed["application_ids"] == [] and fixed["profile_associated"] is False
        assert fixed["renderer_edition"] == document_library.RENDERER_EDITION
        document_path = f"/api/documents/{fixed['document_id']}"
        content = browser.get(f"{document_path}/download").content
        assert content == b"Synthetic saved revision one."
        monkeypatch.setattr(document_library, "RENDERER_EDITION", "lumio-writing-v2")
        assert browser.post(f"{path}/library", json=body).json() == saved.json()
        assert browser.post(f"{path}/library", json=export_body()).json() == saved.json()
        assert browser.get(f"{document_path}/download").content == content
        assert browser.post(f"{path}/library", json=export_body(99)).status_code == 404
        assert browser.post(f"{path}/library", json=export_body(True)).status_code == 422
        other = browser.post(f"{path}/library", json=export_body(2, "docx")).json()["data"]
        assert other["document_id"] != fixed["document_id"]
        assert other["renderer_edition"] == "lumio-writing-v2"
        assert browser.get(f"/api/documents/{other['document_id']}/download").content.startswith(
            b"PK"
        )
        alias = browser.put(f"{document_path}/display-name", json=rename_body("Fixed alias"))
        assert alias.status_code == 200
        assert alias.json()["data"]["renderer_edition"] == fixed["renderer_edition"]
        assert alias.json()["data"]["filename"] == fixed["filename"]
        assert alias.json()["data"]["version"] == fixed["version"]
        data = browser.get("/api/library").json()["data"]
        assert data["total_count"] == 4
        entries = data["entries"]
        assert set(entries[0]) == {"entry_type", "draft_id", "title", "version", "updated_at"}
        assert entries[0]["version"] == 2
        assert {entry["kind"] for entry in entries if entry["entry_type"] == "original"} == {
            "other"
        }
        assert not any(
            {"text", "rich_text", "relative_path", "sha256"} & entry.keys() for entry in entries
        )
        assert [row["document_id"] for row in browser.get("/api/documents").json()["data"]] == [
            original["document_id"]
        ]
        assert len(list((source / "originals").iterdir())) == 1
    archive = tmp_path / "fixed.zip"
    restored = tmp_path / "fixed-restored"
    backup(source, archive, stopped=True)
    restore(archive, restored)
    with client(runtime(restored)) as browser:
        reread = browser.post(f"{path}/library", json=export_body()).json()["data"]
        assert reread["renderer_edition"] == fixed["renderer_edition"]
        assert (reread["display_name"], reread["metadata_version"]) == ("Fixed alias", 2)
        assert browser.get(f"{document_path}/download").content == content
    with sqlite3.connect(restored / "applications.sqlite3") as db:
        (digest,) = db.execute(
            "SELECT json_extract(payload, '$.sha256') FROM workflow_records "
            "WHERE kind='document' AND record_id=?",
            (UUID(fixed["document_id"]).hex,),
        ).fetchone()
        assert digest == hashlib.sha256(content).hexdigest()


def test_real_fixed_pdf_rendition_preserves_exact_bytes_across_action_ids(tmp_path, monkeypatch):
    with client(runtime(tmp_path)) as browser:
        identifier = draft(browser, text="Synthetic PDF rendition")
        path = f"/api/writing/{identifier}/library"
        first = browser.post(path, json=export_body(format="pdf"))
        if (
            first.status_code == 409
            and first.json()["error"]["code"] == "writing_export_unavailable"
        ):
            pytest.skip("Optional confined PDF export tools unavailable")
        assert first.status_code == 200, first.text
        row = first.json()["data"]
        document = f"/api/documents/{row['document_id']}"
        original = browser.get(f"{document}/download").content
        assert original.startswith(b"%PDF-")

        def unexpected_render(*args):
            pytest.fail("A fixed rendition was rendered again")

        monkeypatch.setattr(document_library, "render_revision", unexpected_render)
        assert browser.post(path, json=export_body(format="pdf")).json() == first.json()
        assert browser.get(f"{document}/download").content == original


@pytest.mark.parametrize("crash", ["before_file", "after_file", "after_commit"])
def test_export_crash_windows_restore_and_exact_replay(tmp_path, monkeypatch, renderer, crash):
    source = tmp_path / "source"
    rt = runtime(source)
    with client(rt) as browser:
        draft_id = UUID(draft(browser))
    action_id = uuid4()
    service = DocumentLibrary(BrowserWorkspace(rt))
    path = f"exports/{export_document_id(draft_id, 1, 'txt')}.txt"
    publish = LocalDocumentStore.publish_export
    apply = service._apply

    def interrupted_publish(self, *args):
        if crash == "after_file":
            publish(self, *args)
        raise RuntimeError("synthetic stop with pending browser receipt")

    def interrupted_receipt(*args, **kwargs):
        apply(*args, **kwargs)
        raise RuntimeError("synthetic stop after workflow commit")

    with monkeypatch.context() as patch:
        if crash == "after_commit":
            patch.setattr(service, "_apply", interrupted_receipt)
        else:
            patch.setattr(LocalDocumentStore, "publish_export", interrupted_publish)
        with pytest.raises(RuntimeError, match="synthetic stop"):
            service.save_export(draft_id, action_id, 1, "txt")
    assert (source / path).exists() is (crash != "before_file")
    archive_path = tmp_path / "backup.zip"
    backup(source, archive_path, stopped=True)
    recovered = tmp_path / "restored"
    restore(archive_path, recovered)
    assert (recovered / path).exists() is (crash == "after_commit")
    attempts = []

    def count_render(saved, format):
        attempts.append(format)
        return writing_fixture(saved, format)

    monkeypatch.setattr(document_library, "render_revision", count_render)
    for location in (source, recovered):
        reopened = DocumentLibrary(BrowserWorkspace(runtime(location)))
        first = reopened.save_export(draft_id, action_id, 1, "txt")
        assert first["ok"]
        assert reopened.save_export(draft_id, uuid4(), 1, "txt") == first
        assert len([item for item in (location / "exports").iterdir() if item.is_file()]) == 1
    assert attempts == ([] if crash == "after_commit" else ["txt", "txt"])


def test_alias_receipt_survives_crash_and_a_subsequent_rename(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        identifier = UUID(upload(browser, "synthetic.png", PNG)["document_id"])
    service = DocumentLibrary(BrowserWorkspace(rt))
    action_id = uuid4()
    apply = service._apply

    def stop(*args, **kwargs):
        apply(*args, **kwargs)
        raise RuntimeError("synthetic stop")

    with monkeypatch.context() as patch:
        patch.setattr(service, "_apply", stop)
        with pytest.raises(RuntimeError, match="synthetic stop"):
            service.rename(identifier, action_id, "Second", 1)
    reopened = DocumentLibrary(BrowserWorkspace(runtime(tmp_path)))
    assert reopened.rename(identifier, uuid4(), "Third", 2)["data"]["metadata_version"] == 3
    original_receipt = reopened.rename(identifier, action_id, "Second", 1)["data"]
    assert (
        original_receipt["display_name"] == "Second" and original_receipt["metadata_version"] == 2
    )
    assert reopened.listing()["entries"][0]["display_name"] == "Third"


def test_concurrent_first_fixed_registration_uses_one_renderer_and_file(tmp_path, monkeypatch):
    with client(runtime(tmp_path)) as browser:
        identifier = UUID(draft(browser))
    render_calls = []

    def render(saved, format):
        render_calls.append(format)
        return writing_fixture(saved, format)

    def register(_):
        service = DocumentLibrary(BrowserWorkspace(runtime(tmp_path)))
        return service.save_export(identifier, uuid4(), 1, "txt")

    monkeypatch.setattr(document_library, "render_revision", render)
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(register, range(4)))
    assert all(result["ok"] and result == results[0] for result in results), results
    assert render_calls == ["txt"]
    assert len(list((tmp_path / "exports").glob("*.txt"))) == 1


def test_export_retry_keeps_same_action_after_unavailable_renderer(tmp_path, monkeypatch):
    with client(runtime(tmp_path)) as browser:
        identifier = draft(browser)
        path, body = f"/api/writing/{identifier}/library", export_body()

        def unavailable(*args):
            raise ChatError("writing_export_unavailable", "Synthetic renderer unavailable.")

        with monkeypatch.context() as patch:
            patch.setattr(document_library, "render_revision", unavailable)
            failed = browser.post(path, json=body)
            assert failed.status_code == 409
            assert failed.json()["error"]["code"] == "writing_export_unavailable"
        completed = browser.post(path, json=body)
        assert completed.status_code == 200, completed.text


def test_concurrent_same_action_recovers_completed_receipt(tmp_path, monkeypatch):
    with client(runtime(tmp_path)) as browser:
        identifier = UUID(draft(browser))
    began, finish = Event(), Event()

    def render(saved, format):
        began.set()
        assert finish.wait(5)
        return writing_fixture(saved, format)

    service = DocumentLibrary(BrowserWorkspace(runtime(tmp_path)))
    action_id = uuid4()
    monkeypatch.setattr(document_library, "render_revision", render)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(service.save_export, identifier, action_id, 1, "txt")
        try:
            assert began.wait(5)
            with pytest.raises(ChatError) as ongoing:
                service.save_export(identifier, action_id, 1, "txt")
            assert ongoing.value.code == "outcome_unknown"
        finally:
            finish.set()
        saved = pending.result(timeout=5)
    assert saved["ok"]
    assert service.save_export(identifier, action_id, 1, "txt") == saved


@pytest.mark.parametrize(
    "broken", ["missing_file", "changed_file", "missing_revision", "bad_link", "missing_edition"]
)
def test_backup_refuses_broken_export_links_and_files(tmp_path, renderer, broken):
    source = tmp_path / "source"
    with client(runtime(source)) as browser:
        identifier = draft(browser)
        row = browser.post(f"/api/writing/{identifier}/library", json=export_body()).json()["data"]
    export = source / "exports" / f"{row['document_id']}.txt"
    if broken == "missing_file":
        export.unlink()
    elif broken == "changed_file":
        export.write_bytes(b"synthetic changed bytes")
    elif broken == "missing_revision":
        with sqlite3.connect(source / "writing.sqlite3") as db:
            db.execute("DELETE FROM revisions")
    elif broken == "bad_link":
        with sqlite3.connect(source / "applications.sqlite3") as db:
            db.execute(
                "UPDATE workflow_records SET payload=json_set(payload, '$.draft_version', 2)"
            )
    else:
        with sqlite3.connect(source / "applications.sqlite3") as db:
            db.execute(
                "UPDATE workflow_records SET payload=json_remove(payload, '$.renderer_edition')"
            )
    with pytest.raises(ArchiveError, match="export"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    assert not (tmp_path / "invalid.zip").exists()


@pytest.mark.parametrize("tampering", ["unlinked", "checksum"])
def test_restore_verifies_export_metadata_even_with_valid_manifest(tmp_path, renderer, tampering):
    source = tmp_path / "source"
    with client(runtime(source)) as browser:
        identifier = draft(browser)
        row = browser.post(f"/api/writing/{identifier}/library", json=export_body()).json()["data"]
    target = tmp_path / "backup.zip"
    backup(source, target, stopped=True)

    def tamper(entries):
        manifest = json.loads(entries["manifest.json"])
        linked = f"exports/{row['document_id']}.txt"
        name, content = (
            (f"exports/{uuid4()}.txt", entries[linked])
            if tampering == "unlinked"
            else (linked, b"Synthetic tampered export bytes")
        )
        entries[name] = content
        manifest["files"][name] = {
            "kind": "export",
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
        }
        entries["manifest.json"] = json.dumps(manifest).encode()

    rewrite(target, modify=tamper)
    pattern = "without a committed export row" if tampering == "unlinked" else "checksum"
    with pytest.raises(ArchiveError, match=pattern):
        restore(target, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()


def test_backup_refuses_workspace_containing_only_unpublished_bytes(tmp_path):
    exports = tmp_path / "workspace" / "exports"
    exports.mkdir(parents=True)
    (exports / f"{uuid4()}.txt").write_bytes(b"Synthetic unpublished export")
    target = tmp_path / "backup.zip"
    with pytest.raises(ArchiveError, match="no committed state"):
        backup(exports.parent, target, stopped=True)
    assert not target.exists()


def test_stalled_pdf_does_not_block_profile_save_and_exact_replay(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    workspace = BrowserWorkspace(rt)
    library = DocumentLibrary(workspace)
    identifier = UUID(library.writing.create("Synthetic", "Saved first revision.")["draft_id"])
    action = uuid4()
    began, finish = Event(), Event()
    calls = []

    def render(saved, format):
        calls.append((saved["text"], format))
        began.set()
        assert finish.wait(10)
        return b"%PDF synthetic rendition"

    monkeypatch.setattr(document_library, "render_revision", render)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = pool.submit(library.save_export, identifier, action, 1, "pdf")
        try:
            assert began.wait(5)
            profile = pool.submit(workspace.profile.save, {"education": "Synthetic MSc"}, 0)
            committed = profile.result(timeout=3)
            assert committed["version"] == 1
            assert not pending.done()
        finally:
            finish.set()
        saved = pending.result(timeout=5)
    reopened = BrowserWorkspace(runtime(tmp_path))
    assert reopened.profile.get() == committed
    assert DocumentLibrary(reopened).save_export(identifier, action, 1, "pdf") == saved
    assert calls == [("Saved first revision.", "pdf")]
    assert len(reopened.actions.list(f"writing:{identifier}")) == 1
    assert len(reopened.document_list(include_exports=True)) == 1


def test_storage_contention_is_recoverable_and_safe(tmp_path, monkeypatch):
    from study_abroad.application.errors import ApplicationStorageBusy
    from study_abroad.application.profile import BrowserProfile

    def busy(*args, **kwargs):
        raise ApplicationStorageBusy("Synthetic internal detail")

    with client(runtime(tmp_path)) as browser:
        body = {
            "action_id": str(uuid4()),
            "fields": {"education": "Synthetic MSc"},
            "confirmed": True,
            "expected_version": 0,
        }
        with monkeypatch.context() as patch:
            patch.setattr(BrowserProfile, "save", busy)
            failed = browser.put("/api/profile", json=body)
        assert failed.status_code == 503
        assert failed.json()["error"]["code"] == "storage_busy"
        assert "Synthetic internal detail" not in failed.text
        body["action_id"] = str(uuid4())
        assert browser.put("/api/profile", json=body).json()["data"]["version"] == 1
