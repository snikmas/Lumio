"""Synthetic coverage for editable titles and explicit institution counting units."""

from pathlib import Path
from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.application.writing import Writing
from study_abroad.domain.writing_brief import WritingBrief


def test_title_revision_preserves_essay_history_and_stale_edit_fails(tmp_path: Path) -> None:
    service = Writing(tmp_path)
    saved = service.create("Automatic first line", "Exact original essay.")
    original = service.version(saved["draft_id"], 1)
    renamed = service.revise(saved["draft_id"], saved["text"], 1, title="Chosen title")
    assert renamed["title"] == "Chosen title"
    assert renamed["version"] == 2
    assert renamed["text"] == saved["text"]
    assert service.version(saved["draft_id"], 1) == original
    assert len(renamed["versions"]) == 2
    with pytest.raises(ChatError, match="saved draft changed"):
        service.revise(saved["draft_id"], "Late old essay", 1, title="Stale title")
    assert service.detail(saved["draft_id"])["title"] == "Chosen title"


def test_title_api_replays_one_revision_and_rejects_changed_action(tmp_path: Path) -> None:
    with client(runtime(tmp_path)) as c:
        draft = c.post(
            "/api/writing",
            json={
                "action_id": str(uuid4()),
                "title": "Suggested title",
                "text": "Unchanged essay",
            },
        ).json()["data"]
        path = f"/api/writing/{draft['draft_id']}"
        body = {
            "action_id": str(uuid4()),
            "expected_version": 1,
            "title": "Named by applicant",
            "text": "Unchanged essay",
        }
        first = c.put(path, json=body)
        assert first.status_code == 200
        assert c.put(path, json=body).json() == first.json()
        assert c.put(path, json={**body, "title": "Changed action"}).status_code == 409
        assert c.get(path).json()["data"]["version"] == 2
        assert c.get(path + "/versions/1").json()["data"]["text"] == "Unchanged essay"


@pytest.mark.parametrize("unit", ["words", "characters", None])
def test_counting_unit_survives_local_brief_and_empty_prompt_title_edit(
    tmp_path: Path, unit: str | None
) -> None:
    brief = WritingBrief.model_validate(
        {
            "target_label": "Synthetic course",
            "kind": "custom",
            "prompt": "Official synthetic prompt",
            "word_limit": 100,
            "limit_unit": unit,
        }
    )
    service = Writing(tmp_path)
    saved = service.create("Before writing", "", brief=brief)
    renamed = service.revise(saved["draft_id"], "", 1, title="My prompt draft")
    assert renamed["text"] == ""
    assert renamed["brief"] is not None
    assert renamed["brief"].get("limit_unit") == unit
    assert renamed["brief"]["word_limit"] == 100
    assert renamed["brief_version"] == 1
