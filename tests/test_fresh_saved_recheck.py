"""Fresh saved-scope research previews stay separate from explicit record updates."""

import json
from uuid import UUID

import pytest
from test_preparation_graph import FIXTURES, REQUEST, counts, identity, live_runtime

from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.runtime import open_workflow


def tool_result(view):
    return json.loads(
        next(m["data"]["content"] for m in reversed(view["messages"]) if m["type"] == "tool")
    )


def completed_case(path):
    rt = live_runtime(path)
    chat = rt.create()["session_id"]
    rt.send(chat, "help")
    preview = rt.preparation_control(chat, "start", REQUEST)
    saved = rt.preparation_control(chat, "save", identity(preview))
    app_id = saved["data"]["application_id"]
    inbox = path / "inbox"
    inbox.mkdir(exist_ok=True)
    source = inbox / "synthetic.pdf"
    source.write_bytes(b"%PDF-1.4\n% synthetic local regression document\n%%EOF\n")
    with open_workflow(path, FIXTURES) as service:
        document = service.register_document(source, kind="other")
        service.attach_document(UUID(app_id), document.document_id, expected_version=1)
    return rt, chat, saved, document


def snapshot(rt, chat, original_id, app_id):
    application = rt.applications.get(UUID(app_id))
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        original = tx.load(UUID(chat), UUID(original_id))
        return (
            application,
            tx.preparation(UUID(app_id)),
            original,
            tx.stages(original),
            tx.artifact(original),
        )


class Decisions:
    """Provider double exercises the host tool/schema boundary, not model judgment."""

    def __init__(self, tool, arguments):
        self.outputs = [
            {
                "message": "I will prepare an unsaved candidate.",
                "tool_call": {"name": tool, "arguments_json": json.dumps(arguments)},
            },
            {
                "message": "The candidate is unsaved; review before requesting an update.",
                "tool_call": None,
            },
            {
                "message": "I will save the reviewed candidate to the same record.",
                "tool_call": {"name": "save_application", "arguments_json": "{}"},
            },
        ]

    def complete(self, **kwargs):
        return self.outputs.pop(0)


def test_completed_origin_guides_fresh_preview_then_exact_update_preserving_document_and_history(
    tmp_path,
):
    rt, chat, saved, document = completed_case(tmp_path)
    app_id = saved["data"]["application_id"]
    original_id = identity(saved)["workflow_id"]
    before = snapshot(rt, chat, original_id, app_id)
    messages = rt.view(chat)["messages"]
    assert before[0].version == 2
    assert before[2].request.application_id is None
    assert before[2].result_application_id == UUID(app_id)
    rt.preparation_tasks.inspection_service.cache_namespace = "new-explicit-model-policy"
    shown = rt.preparation_control(chat, "show")
    assert shown["data"]["workflow"]["progress"]["allowed_actions"] == ["show"]
    recheck = shown["data"]["unsaved_recheck"]
    assert recheck["tool"] == "inspect_programme"
    assert recheck["arguments"] == {"application_id": app_id, "refresh": True}
    assert counts(tmp_path) == (1, 1)
    rt.model = SubscriptionChatModel(client=Decisions(recheck["tool"], recheck["arguments"]))
    inspected = rt.send(chat, "Research fresh sources for an unsaved preview of this application.")
    fresh = tool_result(inspected)
    assert fresh["kind"] == "preview", fresh
    assert fresh["data"]["workflow"]["request"]["application_id"] == app_id
    assert fresh["data"]["workflow"]["expected_application_version"] == 2
    assert identity(fresh)["workflow_id"] != original_id
    assert (
        fresh["data"]["provenance"]["checked_at"]
        > saved["data"]["application"]["draft"]["evidence"][0]["checked_at"]
    )
    assert counts(tmp_path) == (2, 2)
    assert snapshot(rt, chat, original_id, app_id) == before
    assert inspected["selected_application_id"] == app_id
    assert inspected["messages"][: len(messages)] == messages
    assert len(rt.applications.list()) == 1
    updated = rt.send(chat, "I reviewed the preview. Update this existing application now.")
    assert tool_result(updated)["error"]["code"] == "preparation_review_required"
    assert snapshot(rt, chat, original_id, app_id) == before
    result = rt.preparation_control(chat, "save", identity(fresh))
    assert result["ok"] and result["data"]["application_id"] == app_id
    assert result["data"]["application"]["version"] == 3
    after = snapshot(rt, chat, original_id, app_id)
    assert after[2:] == before[2:]
    assert after[1].document_ids == [document.document_id]
    assert after[1].history[:-1] == before[1].history
    assert after[1].history[-1]["kind"] == "explicit_preparation_save"
    assert after[1].history[-1]["previous_draft"] == before[0].draft.model_dump(mode="json")
    assert counts(tmp_path) == (2, 2)
    assert len(rt.applications.list()) == 1
    # A replay of the completed save is read-only and never repeats research.
    replay = rt.preparation_control(chat, "save", identity(result), action_id="later-save-read")
    assert replay["data"]["application"]["version"] == 3
    assert snapshot(rt, chat, original_id, app_id) == after


def test_exact_rejected_refresh_arguments_remain_invalid_without_side_effects(tmp_path):
    rt, chat, saved, _ = completed_case(tmp_path)
    app_id = saved["data"]["application_id"]
    original_id = identity(saved)["workflow_id"]
    before = snapshot(rt, chat, original_id, app_id)
    rejected = rt.preparation_control(
        chat,
        "refresh",
        {**identity(saved), "request": {**REQUEST, "refresh": True, "application_id": app_id}},
    )
    assert rejected["error"]["code"] == "invalid_arguments"
    assert "inspect_programme" in rejected["error"]["next_action"]
    assert snapshot(rt, chat, original_id, app_id) == before
    assert counts(tmp_path) == (1, 1)
    refused = rt.preparation_control(chat, "refresh", identity(saved))
    assert not refused["ok"]
    assert snapshot(rt, chat, original_id, app_id) == before
    assert counts(tmp_path) == (1, 1)


@pytest.mark.parametrize("conflict", ["application", "binding"])
def test_new_saved_scope_preview_cannot_bypass_version_or_binding_guards(tmp_path, conflict):
    rt, chat, saved, document = completed_case(tmp_path)
    app_id = saved["data"]["application_id"]
    args = rt.preparation_control(chat, "show")["data"]["unsaved_recheck"]["arguments"]
    fresh = rt.preparation_control(chat, "start", args)
    if conflict == "application":
        with rt.preparation_tasks.repository.transaction() as tx:
            state = tx.preparation(UUID(app_id))
            state.paused = True
            tx.save_preparation(state, 2)
    else:
        rt.preparation_control(chat, "activate", {"selector": identity(saved)["workflow_id"]})
    before = rt.applications.get(UUID(app_id))
    result = rt.preparation_control(chat, "save", identity(fresh))
    assert result["error"]["code"] == (
        "application_conflict" if conflict == "application" else "workflow_conflict"
    )
    assert rt.applications.get(UUID(app_id)) == before
    assert len(rt.applications.list()) == 1
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        assert tx.preparation(UUID(app_id)).document_ids == [document.document_id]
