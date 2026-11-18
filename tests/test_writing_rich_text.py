"""Synthetic structured writing, historic-schema recovery, and export routing."""

import json
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from threading import Barrier
from types import ModuleType
from uuid import uuid4

import pytest
from pydantic import ValidationError
from test_browser_workspace import client, runtime
from test_writing import ORIGINAL, decision, propose

from study_abroad.application.workspace_archive import backup, restore
from study_abroad.application.writing import Writing, local_feedback, normalization
from study_abroad.domain.writing_rich_text import RichText
from study_abroad.infrastructure.browser_actions import BrowserActions


def rich_create(c, content):
    body = {
        "action_id": str(uuid4()),
        "title": "Synthetic formatted draft",
        "text": RichText.model_validate(content).as_text(),
        "rich_text": content,
    }
    response = c.post("/api/writing", json=body)
    assert response.status_code == 200, response.text
    return body, response.json()["data"]


@pytest.mark.parametrize("layout", ["single_run", "mixed_marks", "many_blocks"])
def test_create_and_revise_at_the_unicode_text_limit(tmp_path, layout):
    if layout == "single_run":
        text = "𠀀" * 20_000
        blocks = [{"type": "paragraph", "runs": [{"text": text}]}]
    elif layout == "mixed_marks":
        text = "中🙂" * 10_000
        blocks = [
            {
                "type": "paragraph",
                "runs": [
                    {"text": char, "bold": index % 2 == 0, "italic": index % 2 != 0}
                    for index, char in enumerate(text)
                ],
            }
        ]
    else:
        text = "中" + "\n" * 19_999
        blocks = [{"type": "paragraph", "runs": [{"text": "中"}]}] + [
            {"type": "paragraph", "runs": []}
        ] * 19_999
    rich_text = {"schema_version": 1, "blocks": blocks}
    payload = {"action_id": str(uuid4()), "text": text, "rich_text": rich_text}
    create = json.dumps({**payload, "title": "Synthetic Unicode"}, ensure_ascii=False).encode()
    assert len(text) == 20_000 and len(create) > 128_000
    headers = {"Content-Type": "application/json"}
    with client(runtime(tmp_path)) as c:
        response = c.post("/api/writing", content=create, headers=headers)
        assert response.status_code == 200, response.text[:500]
        first = response.json()["data"]
        assert first["text"] == text and first["rich_text"] == rich_text

        # A formatting-only change also exercises escaped supplementary-plane characters.
        blocks[0]["type"] = "heading1"
        revised = json.dumps({**payload, "action_id": str(uuid4()), "expected_version": 1})
        path = f"/api/writing/{first['draft_id']}"
        response = c.put(path, content=revised, headers=headers)
        assert response.status_code == 200, response.text[:500]
        second = response.json()["data"]
        assert second["version"] == 2 and second["rich_text"] == rich_text
        assert c.get(f"{path}/export?version=original").content == text.encode()
        if layout == "many_blocks":
            _, proposed = propose(c, second)
            _, _, accepted = decision(c, proposed)
            assert accepted.status_code == 200, accepted.text[:500]
            assert accepted.json()["data"]["rich_text"]["blocks"] == [blocks[0]]


@pytest.mark.parametrize("layout", ["empty_runs", "empty_blocks"])
def test_oversized_empty_structure_is_rejected_within_the_writing_body_limit(tmp_path, layout):
    if layout == "empty_runs":
        text = "A\nB"
        blocks = [
            {"type": "paragraph", "runs": [{"text": char}, *([{"text": ""}] * 10_000)]}
            for char in ("A", "B")
        ]
    else:
        text = "A"
        blocks = [{"type": "paragraph", "runs": [{"text": text}]}] + [
            {"type": "paragraph", "runs": []}
        ] * 20_001
    payload = {
        "action_id": str(uuid4()),
        "title": "Synthetic malformed draft",
        "text": text,
        "rich_text": {"schema_version": 1, "blocks": blocks},
    }
    with pytest.raises(ValidationError) as invalid:
        RichText.model_validate(payload["rich_text"])
    error = invalid.value.errors(include_input=False)[0]
    if layout == "empty_blocks":
        assert error["type"] == "too_long" and error["loc"] == ("blocks",)
    else:
        assert error["msg"] == "Value error, Too many writing blocks and runs."
    with client(runtime(tmp_path)) as c:
        response = c.post("/api/writing", json=payload)
        assert response.status_code == 422
        assert c.get("/api/writing").json()["data"]["total_count"] == 0


def test_body_limits_remain_route_specific_and_uploads_keep_their_own_limit(tmp_path):
    identifier = uuid4()
    with client(runtime(tmp_path)) as c:
        for method, path in [
            ("POST", f"/api/writing/{identifier}/proposals"),
            ("POST", f"/api/writing/{identifier}/proposals/{uuid4()}/decision"),
            ("POST", f"/api/writing/{identifier}/library"),
            ("POST", f"/api/chats/{identifier}/actions"),
            ("POST", f"/api/writing/{identifier}"),
            ("PUT", "/api/writing/not-a-draft-id"),
        ]:
            denied = c.request(method, path, content=b" " * 128_001)
            assert denied.status_code == 413, (method, path)
        for method, path in [("POST", "/api/writing"), ("PUT", f"/api/writing/{identifier}")]:
            denied = c.request(
                method, path, content=b" " * 2_000_000, headers={"Content-Length": "1"}
            )
            assert denied.status_code == 413, (method, path)

        synthetic_pdf = b"%PDF-1.4\n%" + b"A" * 128_001 + b"\n%%EOF\n"
        upload = c.post(
            "/api/documents",
            content=synthetic_pdf,
            headers={
                "X-Action-ID": str(uuid4()),
                "X-Document-Name": "synthetic-size-check.pdf",
                "Content-Type": "application/pdf",
            },
        )
        assert upload.status_code == 200, upload.text
        path = f"/api/documents/{upload.json()['data']['document_id']}/download"
        assert c.get(path).content == synthetic_pdf


def test_format_only_revision_and_accepted_normalization_keep_marks(tmp_path):
    original = {
        "schema_version": 1,
        "blocks": [
            {"type": "paragraph", "runs": [{"text": "  标题  "}]},
            {"type": "paragraph", "runs": []},
            {"type": "paragraph", "runs": [{"text": "\t", "italic": True}]},
            {
                "type": "bullet",
                "runs": [
                    {"text": "证据 \r", "bold": True},
                    {"text": "\n细节", "bold": True, "italic": True},
                    {"text": "  "},
                ],
            },
            {"type": "ordered", "runs": [{"text": "Aim", "italic": True}]},
            {"type": "heading2", "runs": [{"text": "目标"}]},
            {"type": "paragraph", "runs": []},
        ],
    }
    edited = deepcopy(original)
    edited["blocks"][0] = {
        "type": "heading1",
        "runs": [{"text": "  标题  ", "bold": True}],
    }
    with client(runtime(tmp_path)) as c:
        body, draft = rich_create(c, original)
        path = f"/api/writing/{draft['draft_id']}"
        assert draft["rich_text"] == draft["original"]["rich_text"] == original
        revision = {
            "action_id": str(uuid4()),
            "text": body["text"],
            "expected_version": 1,
            "rich_text": edited,
        }
        response = c.put(path, json=revision)
        assert response.status_code == 200, response.text
        saved = response.json()["data"]
        assert saved["version"] == 2 and saved["text"] == body["text"]
        assert saved["rich_text"] == edited
        assert c.put(path, json=revision).json() == response.json()
        conflict = c.put(path, json={**revision, "rich_text": original})
        assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "action_conflict"
        same = c.put(
            path,
            json={k: v for k, v in revision.items() if k != "rich_text"}
            | {"action_id": str(uuid4()), "expected_version": 2},
        )
        assert same.json()["error"]["code"] == "writing_no_changes"
        _, proposed = propose(c, saved)
        assert proposed["proposal"]["text"] == "标题\n\n证据\n细节\nAim\n目标"
        _, _, accepted = decision(c, proposed)
        assert accepted.status_code == 200, accepted.text
        current = accepted.json()["data"]
        assert current["version"] == 3 and current["text"] == normalization(body["text"])
        assert current["rich_text"]["blocks"] == [
            {"type": "heading1", "runs": [{"text": "标题", "bold": True}]},
            {"type": "paragraph", "runs": []},
            {
                "type": "bullet",
                "runs": [
                    {"text": "证据", "bold": True},
                    {"text": "\n细节", "bold": True, "italic": True},
                ],
            },
            {"type": "ordered", "runs": [{"text": "Aim", "italic": True}]},
            {"type": "heading2", "runs": [{"text": "目标"}]},
        ]
        assert c.get(path).json()["data"] == current
        assert c.get(f"{path}/versions/1").json()["data"]["rich_text"] == original
        assert c.get(f"{path}/versions/2").json()["data"]["rich_text"] == edited
        assert c.get(f"{path}/export?version=original").content == body["text"].encode()


@pytest.mark.parametrize(
    ("location", "key", "value"),
    [
        ("body", "debug", "synthetic-private-value"),
        ("document", "metadata", "synthetic-private-value"),
        ("block", "html", "synthetic-private-value"),
        ("run", "href", "synthetic-private-value"),
        ("document", "schema_version", True),
        ("document", "schema_version", 2),
        ("block", "type", "quote"),
        ("run", "bold", "true"),
        ("run", "italic", None),
    ],
)
def test_strict_input_rejects_unknown_fields_and_invalid_types(tmp_path, location, key, value):
    run = {"text": "Synthetic draft"}
    block = {"type": "paragraph", "runs": [run]}
    document = {"schema_version": 1, "blocks": [block]}
    body = {"action_id": str(uuid4()), "title": "Draft", "text": run["text"], "rich_text": document}
    {"body": body, "document": document, "block": block, "run": run}[location][key] = value
    with client(runtime(tmp_path)) as c:
        response = c.post("/api/writing", json=body)
        assert response.status_code == 422
        assert "synthetic-private-value" not in response.text
        assert c.get("/api/writing").json()["data"]["total_count"] == 0


def test_mismatched_projection_cannot_create_or_revise_a_draft(tmp_path):
    content = {
        "schema_version": 1,
        "blocks": [
            {"type": "heading1", "runs": [{"text": "Title"}]},
            {"type": "paragraph", "runs": [{"text": "Body"}]},
        ],
    }
    with client(runtime(tmp_path)) as c:
        body, draft = rich_create(c, content)
        mismatched = {**body, "action_id": str(uuid4()), "text": "Title\n\nBody"}
        create = c.post("/api/writing", json=mismatched)
        assert create.status_code == 422
        path = f"/api/writing/{draft['draft_id']}"
        del mismatched["title"]
        revise = c.put(path, json={**mismatched, "action_id": str(uuid4()), "expected_version": 1})
        assert revise.status_code == 422
        assert c.get(path).json()["data"] == draft
        assert c.get("/api/writing").json()["data"]["total_count"] == 1


def test_backup_from_legacy_schema_restores_then_migrates_on_concurrent_reads(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    identifier, proposal, action_id = (str(uuid4()) for _ in range(3))
    now = "2026-11-18T00:00:00+00:00"
    with closing(sqlite3.connect(source / "writing.sqlite3")) as db, db:
        db.executescript("""
            CREATE TABLE drafts (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, version INTEGER NOT NULL,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE revisions (
                draft_id TEXT NOT NULL REFERENCES drafts(id), version INTEGER NOT NULL,
                text TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL,
                proposal_id TEXT, PRIMARY KEY(draft_id,version));
            CREATE TABLE proposals (
                id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id),
                base_version INTEGER NOT NULL, text TEXT NOT NULL, feedback TEXT NOT NULL,
                status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
        """)
        db.execute(
            "INSERT INTO drafts VALUES(?,'Synthetic legacy draft',1,?,?)", (identifier, now, now)
        )
        db.execute(
            "INSERT INTO revisions VALUES(?,1,?,'original',?,NULL)", (identifier, ORIGINAL, now)
        )
        db.execute(
            "INSERT INTO proposals VALUES(?,?,1,?,?,'proposed',?,NULL)",
            (
                proposal,
                identifier,
                normalization(ORIGINAL),
                json.dumps(local_feedback(ORIGINAL)),
                now,
            ),
        )
    payload = {"title": "Synthetic legacy draft", "text": ORIGINAL}
    receipt = {"ok": True, "data": {"draft_id": identifier, "text": ORIGINAL, "version": 1}}
    BrowserActions(source).perform(action_id, "writing", "create", payload, lambda: receipt)
    archive, target = tmp_path / "legacy.zip", tmp_path / "restored"
    backup(source, archive, stopped=True)
    restore(archive, target)

    def load(_):
        barrier.wait(timeout=5)
        return Writing(target).detail(identifier)

    barrier = Barrier(6)
    with ThreadPoolExecutor(max_workers=6) as pool:
        copies = list(pool.map(load, range(6)))
    legacy = copies[0]
    assert all(draft == legacy for draft in copies)
    assert legacy["text"] == ORIGINAL and legacy["proposal"]["proposal_id"] == proposal
    assert RichText.model_validate(legacy["rich_text"]).as_text() == ORIGINAL
    assert len(legacy["rich_text"]["blocks"]) == len(ORIGINAL.split("\n"))
    with client(runtime(target)) as c:
        path = f"/api/writing/{identifier}"
        assert c.post("/api/writing", json={"action_id": action_id, **payload}).json() == receipt
        _, _, accepted = decision(c, legacy)
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["data"]["text"] == normalization(ORIGINAL)
        assert c.get(f"{path}/export?version=1").content == ORIGINAL.encode()
    with closing(sqlite3.connect(target / "writing.sqlite3")) as db:
        assert db.execute(
            "SELECT text,rich_text,created_at FROM revisions WHERE draft_id=? AND version=1",
            (identifier,),
        ).fetchone() == (ORIGINAL, None, now)


def test_rich_backup_restore_preserves_all_versions_and_pending_proposal(tmp_path):
    source = tmp_path / "source"
    original = {
        "schema_version": 1,
        "blocks": [{"type": "heading1", "runs": [{"text": "Synthetic heading", "bold": True}]}],
    }
    with client(runtime(source)) as c:
        _, first = rich_create(c, original)
        path = f"/api/writing/{first['draft_id']}"
        new = deepcopy(original)
        new["blocks"].append(
            {"type": "bullet", "runs": [{"text": "Synthetic item ", "italic": True}]}
        )
        response = c.put(
            path,
            json={
                "action_id": str(uuid4()),
                "expected_version": 1,
                "text": "Synthetic heading\nSynthetic item ",
                "rich_text": new,
            },
        )
        assert response.status_code == 200, response.text
        _, pending = propose(c, response.json()["data"])
    archive, target = tmp_path / "rich.zip", tmp_path / "restored"
    backup(source, archive, stopped=True)
    restore(archive, target)
    with client(runtime(target)) as c:
        assert c.get(path).json()["data"] == pending
        assert c.get(f"{path}/versions/1").json()["data"] == first["original"]
        assert c.get(f"{path}/versions/2").json()["data"]["rich_text"] == new
        _, _, accepted = decision(c, pending)
        assert accepted.status_code == 200, accepted.text
        new["blocks"][1]["runs"][0]["text"] = "Synthetic item"
        assert accepted.json()["data"]["rich_text"] == new


def test_exports_delegate_binary_formats_with_the_requested_saved_revision(tmp_path, monkeypatch):
    calls = []
    renderer = ModuleType("study_abroad.application.writing_render")

    def render(saved, format):
        calls.append((saved, format))
        return b"synthetic rendered artifact"

    monkeypatch.setattr(renderer, "render_revision", render, raising=False)
    monkeypatch.setitem(sys.modules, renderer.__name__, renderer)
    with client(runtime(tmp_path)) as c:
        _, first = rich_create(
            c,
            {
                "schema_version": 1,
                "blocks": [{"type": "heading1", "runs": [{"text": "标题", "italic": True}]}],
            },
        )
        path = f"/api/writing/{first['draft_id']}"
        revised = c.put(
            path, json={"action_id": str(uuid4()), "expected_version": 1, "text": ORIGINAL}
        )
        assert revised.status_code == 200, revised.text
        for selector, version, format, mime in [
            (
                "original",
                1,
                "docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            ("current", 2, "pdf", "application/pdf"),
            ("1", 1, "pdf", "application/pdf"),
        ]:
            response = c.get(f"{path}/export", params={"version": selector, "format": format})
            assert (
                response.status_code == 200 and response.content == b"synthetic rendered artifact"
            )
            assert response.headers["content-type"] == mime
            assert response.headers["content-disposition"] == (
                f'attachment; filename="draft-{first["draft_id"]}-v{version}.{format}"'
            )
            assert calls[-1] == (c.get(f"{path}/versions/{version}").json()["data"], format)
        for query in ("", "?format=txt&version=2"):
            assert c.get(f"{path}/export{query}").content == ORIGINAL.encode()
        assert c.get(f"{path}/export?format=html").status_code == 422
        assert c.get(f"{path}/export?format=docx&version=3").status_code == 404
        assert len(calls) == 3
