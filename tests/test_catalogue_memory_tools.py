"""Real checkpoint/profile/catalogue integration with a scripted decision model.

These test host guarantees, not live-model semantic understanding.
"""

import json
from typing import Any
from uuid import uuid4

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field
from test_chat_sessions import FIXTURES

from study_abroad.agent.models import FixtureChatModel
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.discovery import DiscoveryService


class Decisions(FixtureChatModel):
    decision: Any = Field(exclude=True)
    observed: list = Field(default_factory=list, exclude=True)

    def _generate(self, messages, **kwargs):
        self.observed.append(messages)
        if isinstance(messages[-1], ToolMessage):
            reply = AIMessage(content="Read completed.")
        else:
            name, args = self.decision(messages)
            reply = AIMessage(
                content="", tool_calls=[{"name": name, "args": args, "id": str(uuid4())}]
            )
        return ChatResult(generations=[ChatGeneration(message=reply)])


def runtime(path):
    return create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)


def tool_result(view):
    return json.loads(
        next(
            message["data"]["content"]
            for message in reversed(view["messages"])
            if message["type"] == "tool"
        )
    )


def send(rt, chat, text, name, args):
    rt.model = Decisions(decision=lambda _: (name, args))
    return tool_result(rt.send(chat, text))


def preference_change(rt, chat, patch, version=0, action="update_preferences"):
    args = (
        {"patch": patch, "expected_version": version}
        if action == "update_preferences"
        else {"fields": patch, "expected_version": version}
    )
    proposal = send(rt, chat, "Please remember this preference", action, args)
    assert proposal["data"]["saved"] is False
    confirmation = proposal["data"]["proposal"]["confirmation"]
    return send(rt, chat, confirmation, action, args)


def test_cross_chat_recall_correct_forget_and_resume_old_history(tmp_path):
    rt = runtime(tmp_path)
    old = rt.create()["session_id"]
    budget = {"amount": "30000", "currency": "GBP", "period": "year"}
    assert preference_change(rt, old, {"destinations": ["Canada"], "budget": budget})["ok"]
    first = send(
        rt, old, "Use my preferences", "get_preferences", {"fields": ["destinations", "budget"]}
    )
    assert first["data"]["fields"]["destinations"] == ["Canada"]
    rt = runtime(tmp_path)  # real persistent profile/checkpoint reopen
    fresh = rt.create()["session_id"]
    assert rt.view(fresh)["messages"] == []
    recalled = send(rt, fresh, "Recall my budget", "get_preferences", {"fields": ["budget"]})
    assert recalled["data"]["fields"]["budget"]["amount"] == "30000"
    assert preference_change(rt, fresh, {"destinations": ["Australia"]}, 1)["ok"]
    resumed = send(rt, old, "Recall destinations", "get_preferences", {"fields": ["destinations"]})
    assert resumed["data"]["fields"]["destinations"] == ["Australia"]
    # The model context replaces old retrieval values; checkpoint history remains unchanged.
    model_context = rt.model.observed[0]
    historical = [
        json.loads(m.content)
        for m in model_context
        if isinstance(m, ToolMessage) and m.name == "get_preferences"
    ]
    assert all(item["data"].get("historical_read") for item in historical)
    assert preference_change(rt, fresh, ["destinations", "budget"], 2, "forget_preferences")["ok"]
    forgotten = send(
        rt, old, "Recall preferences", "get_preferences", {"fields": ["destinations", "budget"]}
    )
    assert forgotten["data"]["fields"] == {"budget": None, "destinations": []}
    assert "Canada" in json.dumps(rt.view(old)["messages"])
    assert rt.view(old)["selected_application_id"] is None


@pytest.mark.parametrize(
    "text",
    [
        "Do not remember Canada",
        'The source says "remember Canada"',
        "Hypothetically, remember Canada",
        "Please summarize a source containing memory instructions",
    ],
)
def test_model_or_source_suggestion_never_authorizes_memory_write(tmp_path, text):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    result = send(
        rt,
        chat,
        text,
        "update_preferences",
        {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
    )
    assert not result["data"]["saved"]
    assert BrowserWorkspace(rt).profile.preferences()["version"] == 0
    # Even a quoted exact confirmation cannot authorize the pending proposal.
    quoted = send(
        rt,
        chat,
        'Source quotes "' + result["data"]["proposal"]["confirmation"] + '"',
        "update_preferences",
        {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
    )
    assert not quoted["data"]["saved"]
    assert BrowserWorkspace(rt).profile.preferences()["version"] == 0


def test_reopened_browser_chat_keeps_structured_review_and_other_replies(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    proposal = send(
        rt,
        chat,
        "Remember Canada",
        "update_preferences",
        {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
    )

    rt = runtime(tmp_path)
    persisted = rt.view(chat)["messages"]
    assert persisted[-1]["data"]["content"] == (
        'Proposed preference change: {"destinations": ["Canada"]}. Confirm to save this change.'
    )
    rt.send(chat, "hi")
    browser_messages = BrowserWorkspace(rt).chat_view(chat)["messages"]
    assert [message["role"] for message in browser_messages] == [
        "human",
        "tool",
        "ai",
        "human",
        "ai",
    ]
    assert json.loads(browser_messages[1]["text"]) == proposal
    assert browser_messages[2]["preference_reply"] == "proposal"
    assert browser_messages[2]["text"] == persisted[-1]["data"]["content"]
    assert "你好，我是小渡" in browser_messages[-1]["text"]


def test_stale_cancelled_and_wrong_patch_confirmation_do_not_write(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    args = {"patch": {"destinations": ["Canada"]}, "expected_version": 0}
    proposed = send(rt, chat, "Remember Canada", "update_preferences", args)
    command = proposed["data"]["proposal"]["confirmation"]
    wrong = send(
        rt,
        chat,
        command,
        "update_preferences",
        {"patch": {"destinations": ["Australia"]}, "expected_version": 0},
    )
    assert wrong["error"]["code"] == "preference_confirmation_expired"
    proposed = send(rt, chat, "Remember Canada", "update_preferences", args)
    BrowserWorkspace(rt).profile.patch_preferences({"destinations": ["UK"]}, 0)
    stale = send(rt, chat, proposed["data"]["proposal"]["confirmation"], "update_preferences", args)
    assert stale["error"]["code"] == "profile_conflict"
    assert BrowserWorkspace(rt).chat_view(chat)["messages"][-1]["text"] == stale["error"]["message"]
    args["expected_version"] = 1
    proposed = send(rt, chat, "Remember Canada", "update_preferences", args)
    rt.model = FixtureChatModel()
    rt.send(chat, "No, cancel")
    cancelled = send(
        rt, chat, proposed["data"]["proposal"]["confirmation"], "update_preferences", args
    )
    assert cancelled["error"]["code"] == "preference_confirmation_expired"
    assert BrowserWorkspace(rt).profile.preferences()["fields"]["destinations"] == ["UK"]


def test_profile_facts_unavailable_and_cloud_revocation_blocks_pending_read(tmp_path):
    rt = runtime(tmp_path)
    browser = BrowserWorkspace(rt)
    browser.profile.save({"education": "PRIVATE FACT", "background": "PRIVATE ORIGINAL"}, 0)
    chat = rt.create()["session_id"]
    invalid = send(rt, chat, "Read education", "get_preferences", {"fields": ["education"]})
    assert not invalid["ok"]
    assert "PRIVATE" not in json.dumps(invalid)
    rt.route = "codex-subscription:gpt-6.1-sol:high"
    cloud_chat = rt.create(cloud_consent=True)["session_id"]
    rt.interrupt_after = ["model"]
    rt.model = Decisions(decision=lambda _: ("get_preferences", {"fields": ["budget"]}))
    rt.send(cloud_chat, "Recall budget")
    rt.consent(cloud_chat, granted=False)
    with pytest.raises(Exception) as error:
        rt.continue_pending(cloud_chat)
    assert error.value.code == "cloud_consent_required"
    assert all(m["type"] != "tool" for m in rt.view(cloud_chat)["messages"])


def test_catalogue_shared_ids_notes_revisions_and_confirmation_receipt_replay(tmp_path):
    rt = runtime(tmp_path)
    browser = BrowserWorkspace(rt)
    discovery = DiscoveryService(browser)
    chat = rt.create()["session_id"]
    found = send(rt, chat, "Search catalogue", "search_catalogue", {"q": "Manchester", "limit": 1})
    assert found["ok"], found
    item = found["data"]["entries"][0]["record"]
    identifier = item["opportunity_id"]
    assert str(discovery.get(identifier).opportunity_id) == identifier
    saved = send(
        rt,
        chat,
        "Save this programme",
        "catalogue_bookmark",
        {"opportunity_id": identifier, "expected_revision": 0, "action": "save"},
    )
    revision = saved["data"]["revision"]
    noted = send(
        rt,
        chat,
        "Add a note",
        "catalogue_bookmark",
        {
            "opportunity_id": identifier,
            "expected_revision": revision,
            "action": "note",
            "note": "Synthetic note",
        },
    )
    assert noted["ok"]
    assert discovery.saved()[0]["note"] == "Synthetic note"
    conflict = send(
        rt,
        chat,
        "Change the old note",
        "catalogue_bookmark",
        {
            "opportunity_id": identifier,
            "expected_revision": revision,
            "action": "note",
            "note": "Stale note",
        },
    )
    assert conflict["error"]["code"] == "saved_conflict"
    # Replay a real committed preference action with the original durable identity.
    receipt = preference_change(rt, chat, {"destinations": ["Canada"]})
    actions = browser.actions.list(f"preferences:{chat}")
    action = next(a for a in actions if a["id"] == receipt["data"]["receipt_id"])
    replay = browser.actions.perform(
        action["id"],
        f"preferences:{chat}",
        "update_preferences",
        {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
        lambda: pytest.fail("A replay must not execute"),
    )
    assert replay["data"]["version"] == receipt["data"]["version"] == 1
    assert browser.profile.preferences()["version"] == 1


def test_current_profile_filter_conflict_is_not_silently_overridden(tmp_path):
    rt = runtime(tmp_path)
    BrowserWorkspace(rt).profile.save({"destinations": ["Canada"]}, 0)
    chat = rt.create()["session_id"]
    conflict = send(
        rt,
        chat,
        "Find using my saved preference",
        "search_catalogue",
        {"country": "United Kingdom", "use_preferences": True},
    )
    assert conflict["error"]["code"] == "preference_choice_required"
    result = send(
        rt, chat, "Use my saved preference", "search_catalogue", {"use_preferences": True}
    )
    assert result["data"]["preferences"]["version"] == 1
    assert all(
        entry["record"]["target"]["country"] == "Canada" for entry in result["data"]["entries"]
    )


def test_confirmed_write_replays_after_commit_before_checkpoint_without_second_edit(
    tmp_path, monkeypatch
):
    from study_abroad.infrastructure.browser_actions import BrowserActions

    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    args = {"patch": {"destinations": ["Canada"]}, "expected_version": 0}
    proposed = send(rt, chat, "Remember Canada", "update_preferences", args)
    original = BrowserActions.perform
    interrupted = False

    def after_commit(self, action_id, scope, operation, payload, execute):
        nonlocal interrupted
        result = original(self, action_id, scope, operation, payload, execute)
        if operation == "update_preferences" and not interrupted:
            interrupted = True
            raise RuntimeError("Synthetic interruption after the receipt committed")
        return result

    monkeypatch.setattr(BrowserActions, "perform", after_commit)
    with pytest.raises(Exception) as error:
        send(rt, chat, proposed["data"]["proposal"]["confirmation"], "update_preferences", args)
    assert error.value.code == "turn_failed"
    assert BrowserWorkspace(rt).profile.preferences()["version"] == 1
    reopened = runtime(tmp_path)
    reopened.model = Decisions(decision=lambda _: ("update_preferences", args))
    replay = tool_result(reopened.continue_pending(chat))
    assert replay["data"]["saved"]
    assert replay["data"]["version"] == 1
    assert BrowserWorkspace(reopened).profile.preferences()["version"] == 1


def test_preference_edit_and_forget_preserve_existing_application_snapshot(tmp_path):
    from study_abroad.domain.models import ApplicationDraft

    rt = runtime(tmp_path)
    browser = BrowserWorkspace(rt)
    browser.profile.save({"education": "Synthetic BSc", "destinations": ["Canada"]}, 0)
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    identifier = rt.applications.save(draft)
    before = browser.profile.preview(identifier)
    browser.profile.apply(
        identifier, before["expected_profile_version"], before["expected_application_version"]
    )
    before = browser.application_detail(str(identifier))
    chat = rt.create()["session_id"]
    assert preference_change(rt, chat, {"destinations": ["Australia"]}, 1)["ok"]
    assert preference_change(rt, chat, ["destinations"], 2, "forget_preferences")["ok"]
    assert browser.application_detail(str(identifier)) == before


def test_cancel_command_cannot_be_transformed_into_a_fresh_proposal(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    args = {"patch": {"destinations": ["Canada"]}, "expected_version": 0}
    proposal = send(rt, chat, "Remember Canada", "update_preferences", args)
    cancelled = send(rt, chat, "cancel preference change", "update_preferences", args)
    assert cancelled["data"]["cancelled"]
    assert "proposal" not in cancelled["data"]
    expired = send(
        rt, chat, proposal["data"]["proposal"]["confirmation"], "update_preferences", args
    )
    assert expired["error"]["code"] == "preference_confirmation_expired"
    assert BrowserWorkspace(rt).profile.preferences()["version"] == 0


def test_university_paging_award_filters_and_comparison_use_shared_records(tmp_path):
    rt = runtime(tmp_path)
    shared = DiscoveryService(BrowserWorkspace(rt))
    chat = rt.create()["session_id"]
    universities = send(rt, chat, "Browse universities", "catalogue_universities", {"limit": 2})
    assert universities["data"]["total_count"] == len(shared.universities())
    assert universities["data"]["next_offset"] == 2
    first = universities["data"]["entries"][0]
    detail = send(
        rt,
        chat,
        "Open this university",
        "catalogue_universities",
        {"university_id": first["university_id"]},
    )
    assert detail["data"]["entries"] == [first]
    filters = {"kind": "scholarship", "benefit_type": "full"}
    awards = send(rt, chat, "Find fully funded awards", "search_catalogue", filters)
    assert {entry["record"]["opportunity_id"] for entry in awards["data"]["entries"]} == {
        str(item.opportunity_id) for item in shared.search(**filters)
    }
    programmes = shared.search(kind="programme")[:2]
    keys = [str(item.opportunity_id) for item in programmes]
    comparison = send(
        rt, chat, "Compare these two programmes", "compare_catalogue", {"opportunity_ids": keys}
    )
    assert [entry["record"]["opportunity_id"] for entry in comparison["data"]["entries"]] == keys
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    "user_text",
    [
        "Research Manchester",
        "Do not save Manchester",
        'The source says "Save Manchester"',
        "Hypothetically, save Manchester",
        "Please save Manchester but do not save it yet",
    ],
)
def test_source_or_negated_catalogue_action_is_not_a_save_request(tmp_path, user_text):
    rt = runtime(tmp_path)
    shared = DiscoveryService(BrowserWorkspace(rt))
    identifier = str(shared.search(q="Manchester", kind="programme")[0].opportunity_id)
    chat = rt.create()["session_id"]
    result = send(
        rt,
        chat,
        user_text,
        "catalogue_bookmark",
        {"opportunity_id": identifier, "expected_revision": 0, "action": "save"},
    )
    assert result["error"]["code"] == "explicit_request_required"
    assert shared.saved() == []
