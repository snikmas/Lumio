"""Saved brief contracts using isolated SQLite and synthetic HTTP clients."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.application.writing import Writing

BRIEF = {
    "opportunity_id": None,
    "target_label": "Synthetic course",
    "kind": "custom",
    "prompt": "  Explain your motivation.\nUse evidence.  ",
    "word_limit": 650,
    "source_url": "https://example.edu/application",
}


def create(c, **values):
    response = c.post(
        "/api/writing",
        json={
            "action_id": str(uuid4()),
            "title": "Synthetic",
            "text": "",
            "brief": BRIEF,
            **values,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_empty_document_with_real_brief_roundtrips_and_legacy_empty_still_rejected(tmp_path):
    with client(runtime(tmp_path)) as c:
        saved = create(c)
        assert saved["brief"] == BRIEF and saved["brief_version"] == 1
        assert saved["text"] == "" and saved["english_words"] == 0
        assert c.get(f"/api/writing/{saved['draft_id']}").json()["data"] == saved
        assert c.get("/api/writing").json()["data"]["entries"][0]["brief"] == BRIEF
        for text in ("", "   "):
            response = c.post(
                "/api/writing", json={"action_id": str(uuid4()), "title": "Empty", "text": text}
            )
            assert response.status_code >= 400
    assert Writing(tmp_path).detail(saved["draft_id"])["brief"] == BRIEF


def test_metadata_save_is_idempotent_and_does_not_change_document_or_proposal(tmp_path):
    with client(runtime(tmp_path)) as c:
        saved = create(c, text="  My true work.  ")
        path = f"/api/writing/{saved['draft_id']}"
        before = c.post(
            path + "/proposals", json={"action_id": str(uuid4()), "expected_version": 1}
        ).json()["data"]
        body = {
            "action_id": str(uuid4()),
            "expected_brief_version": 1,
            "brief": {**BRIEF, "prompt": "New exact prompt"},
        }
        response = c.put(path + "/brief", json=body)
        assert response.status_code == 200, response.text
        after = response.json()["data"]
        assert c.put(path + "/brief", json=body).json()["data"] == after
        for key in ("text", "rich_text", "versions", "version", "original", "proposal"):
            assert after[key] == before[key]
        assert after["brief_version"] == 2
        assert c.put(path + "/brief", json={**body, "action_id": str(uuid4())}).status_code == 409
        assert c.put(path + "/brief", json={**body, "brief": BRIEF}).status_code == 409
    with sqlite3.connect(tmp_path / "writing.sqlite3") as db:
        assert db.execute("SELECT COUNT(*) FROM writing_briefs").fetchone()[0] == 2


def test_concurrent_brief_updates_allow_one_writer(tmp_path):
    service = Writing(tmp_path)
    saved = service.create("Synthetic", "Text", brief=BRIEF)

    def update(_):
        try:
            return service.update_brief(saved["draft_id"], BRIEF, 1)["brief_version"]
        except Exception as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(update, range(2)))
    assert outcomes.count(2) == 1 and outcomes.count("writing_conflict") == 1


def test_catalogue_target_is_resolved_server_side(tmp_path):
    with client(runtime(tmp_path)) as c:
        item = c.get("/api/catalogue?kind=scholarship&limit=1").json()["data"]["entries"][0]
        saved = create(
            c,
            brief={
                **BRIEF,
                "opportunity_id": item["opportunity_id"],
                "kind": "programme",
                "target_label": "Forged",
            },
        )
        assert saved["brief"]["kind"] == "scholarship"
        assert saved["brief"]["target_label"] == item["name"][:200]
        response = c.post(
            "/api/writing",
            json={
                "action_id": str(uuid4()),
                "title": "Bad",
                "text": "",
                "brief": {**BRIEF, "opportunity_id": str(uuid4())},
            },
        )
        assert response.json()["error"]["code"] == "opportunity_not_found"


@pytest.mark.parametrize(
    "changes",
    [
        {"prompt": " "},
        {"prompt": "x" * 8001},
        {"target_label": "x" * 201},
        {"word_limit": True},
        {"word_limit": 1.5},
        {"word_limit": 0},
        {"word_limit": 20001},
        {"source_url": "javascript:alert(1)"},
        {"source_url": "https://user:pass@example.edu/"},
        {"source_url": "https://example.edu/\\bad"},
        {"kind": "programme"},
    ],
)
def test_invalid_briefs_are_rejected(tmp_path, changes):
    from pydantic import ValidationError

    from study_abroad.domain.writing_brief import WritingBrief

    with pytest.raises(ValidationError):
        WritingBrief.model_validate({**BRIEF, **changes})


def test_additive_migration_preserves_legacy_revisions_and_proposals(tmp_path):
    identifier = str(uuid4())
    with sqlite3.connect(tmp_path / "writing.sqlite3") as db:
        db.executescript("""
            CREATE TABLE drafts (id TEXT PRIMARY KEY, title TEXT, version INTEGER,
                created_at TEXT, updated_at TEXT);
            CREATE TABLE revisions (draft_id TEXT, version INTEGER, text TEXT, kind TEXT,
                created_at TEXT, proposal_id TEXT, rich_text TEXT, PRIMARY KEY(draft_id,version));
            CREATE TABLE proposals (id TEXT PRIMARY KEY, draft_id TEXT, base_version INTEGER,
                text TEXT, feedback TEXT, status TEXT, created_at TEXT, decided_at TEXT);
        """)
        db.execute(
            "INSERT INTO drafts VALUES(?, 'Legacy', 1, '2026-01-01', '2026-01-01')", (identifier,)
        )
        db.execute(
            "INSERT INTO revisions VALUES(?, 1, 'Original text', 'original', "
            "'2026-01-01', NULL, NULL)",
            (identifier,),
        )
    saved = Writing(tmp_path).detail(identifier)
    assert saved["brief"] is None and saved["brief_version"] == 0
    updated = Writing(tmp_path).update_brief(identifier, BRIEF, 0)
    assert updated["brief"] == BRIEF
    assert updated["original"] == saved["original"] and updated["versions"] == saved["versions"]
