"""Local Wren controls, using only synthetic data, scripted decisions and temporary SQLite."""

import json
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_browser_workspace import act, client, create, payload, runtime, view
from test_catalogue_memory_tools import Decisions
from test_persona_repairs import ScriptedClient, tool_call
from test_saved_preparation import arguments, saved_chat

from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.document_library import DocumentLibrary
from study_abroad.application.sessions import ChatSessions
from study_abroad.application.target_resolution import independently_owned_draft
from study_abroad.domain.json_data import JsonObject


def proposal(c: TestClient, chat: str) -> JsonObject:
    card = view(c, chat)["messages"][-1]["local_change"]
    return {key: card[key] for key in ("token", "proposal_message_id")}


def prepare_link(tmp_path: Path) -> tuple[ChatSessions, str, str, str]:
    rt, chat, app_id = saved_chat(tmp_path)
    document = BrowserWorkspace(rt).register_upload(
        str(uuid4()), b"synthetic contents", "synthetic-private.pdf", "transcript"
    )["data"]
    return rt, chat, app_id, document["document_id"]


def test_attach_and_guarded_undo_survive_restart_and_cannot_be_replayed(tmp_path: Path) -> None:
    rt, chat, app_id, document_id = prepare_link(tmp_path)
    with client(rt) as c:
        act(c, chat, "message", message=f"attach {document_id} 1")
        card = view(c, chat)["messages"][-1]["local_change"]
        change = card["change"]
        assert change["operation"] == "attach"
        assert "Singapore" in change["target"]
        assert change["document"] == {
            "application_id": app_id,
            "application_version": 1,
            "document_id": document_id,
            "document_version": 1,
            "kind": "transcript",
            "mode": "local",
            "association": "unattached",
        }
        assert "synthetic-private" not in json.dumps(card)
        assert rt.applications.get(UUID(app_id)).version == 1
        args = proposal(c, chat)
        request = payload(c, chat, "confirm_local_change", arguments=args)
    path = f"/api/chats/{chat}/actions"
    with client(runtime(tmp_path)) as c:
        assert proposal(c, chat) == args
        other = create(c)
        crossed = payload(c, other, "confirm_local_change", arguments=args)
        assert (
            c.post(f"/api/chats/{other}/actions", json=crossed).json()["error"]["code"]
            == "local_change_expired"
        )
        for alteration in (
            {"document_id": str(uuid4())},
            {"operation": "submit"},
            {"note": "different"},
        ):
            forged = {**request, "arguments": {**args, **alteration}}
            assert not c.post(path, json=forged).json()["ok"]
        changed = payload(c, chat, "confirm_local_change", arguments={**args, "token": "0" * 64})
        assert c.post(path, json=changed).json()["error"]["code"] == "local_change_expired"
        assert rt.applications.get(UUID(app_id)).version == 1
        receipt = c.post(path, json=request).json()
        assert receipt["ok"]
        assert c.post(path, json=request).json() == receipt
        assert rt.applications.get(UUID(app_id)).version == 2
        assert view(c, chat)["messages"][-1]["local_change"]["change"]["operation"] == "undo_attach"
        stale = payload(c, chat, "confirm_local_change", arguments=args)
        assert c.post(path, json=stale).json()["error"]["code"] == "local_change_expired"
        assert rt.applications.get(UUID(app_id)).version == 2
        undo = proposal(c, chat)
        act(c, chat, "confirm_local_change", arguments=undo)
        assert rt.applications.get(UUID(app_id)).version == 3
        assert not rt.saved_preparation_control(
            chat, "list_application_documents", {"application_id": app_id}
        )["data"]["documents"]
        assert BrowserWorkspace(rt).download(document_id)[0].read_bytes() == b"synthetic contents"
        replay = payload(c, chat, "confirm_local_change", arguments=undo)
        assert c.post(path, json=replay).json()["error"]["code"] == "local_change_expired"


@pytest.mark.parametrize(
    "edit", ["selection", "new_turn", "document", "application", "dismiss", "after_link"]
)
def test_edits_invalidate_attachment_even_with_updated_chat_context(
    tmp_path: Path, edit: str
) -> None:
    rt, chat, app_id, document_id = prepare_link(tmp_path)
    workspace = BrowserWorkspace(rt)
    with client(rt) as c:
        act(c, chat, "message", message=f"attach {document_id} 1")
        if edit == "after_link":
            act(c, chat, "confirm_local_change", arguments=proposal(c, chat))
        args = proposal(c, chat)
        if edit == "selection":
            other = rt.applications.save(
                independently_owned_draft(rt.applications.get(UUID(app_id)).draft)
            )
            assert str(other) != app_id
            act(c, chat, "select", application_id=str(other))
            act(c, chat, "select", application_id=app_id)
        elif edit == "new_turn":
            act(c, chat, "message", message="What do I need? Please make no changes.")
        elif edit == "document":
            assert DocumentLibrary(workspace).rename(UUID(document_id), uuid4(), "Renamed", 1)["ok"]
        elif edit in {"application", "after_link"}:
            with workspace.workflow() as service:
                service.pause_application(app_id)
        elif edit == "dismiss":
            act(c, chat, "dismiss_local_change", arguments=args)
        before = rt.applications.get(UUID(app_id))
        replay = payload(c, chat, "confirm_local_change", arguments=args)
        result = c.post(f"/api/chats/{chat}/actions", json=replay).json()
        assert result["error"]["code"] in {
            "application_conflict",
            "document_conflict",
            "local_change_expired",
        }
        assert rt.applications.get(UUID(app_id)) == before


@pytest.mark.parametrize("selected", [False, True])
def test_model_read_and_negated_request_cannot_create_link_card(
    tmp_path: Path, selected: bool
) -> None:
    rt, chat, app_id, document_id = prepare_link(tmp_path)
    if not selected:
        chat = rt.create()["session_id"]
    args = {**arguments(app_id), "document_id": document_id}
    rt.model = Decisions(decision=lambda _: ("attach_application_document", args))
    rt.send(chat, "What do I need? Please make no changes." if selected else "Attach that file")
    assert not any(m.get("local_change") for m in BrowserWorkspace(rt).chat_view(chat)["messages"])
    assert rt.applications.get(UUID(app_id)).version == 1


@pytest.mark.parametrize(
    ("message_text", "target"),
    [
        ("Please change my intake to September 2028.", "September 2028"),
        ("Change my preferred intake from 2027 to 2028.", "2028"),
    ],
)
def test_preferences_show_old_and_new_intake_and_expire_after_direct_edit(
    tmp_path: Path, message_text: str, target: str
) -> None:
    rt = runtime(tmp_path)
    profile = BrowserWorkspace(rt).profile
    profile.patch_preferences({"intake_goal": "2027"}, 0)
    with client(rt) as c:
        chat = create(c)
        act(c, chat, "message", message=message_text)
        message = view(c, chat)["messages"][-2]
        data = json.loads(message["text"])["data"]
        assert data["current"]["fields"] == {"intake_goal": "2027"}
        assert data["proposal"]["patch"] == {"intake_goal": target}
        assert data["current"]["version"] == data["proposal"]["expected_version"] == 1
        args = {"proposal_message_id": message["id"], "token": data["proposal"]["token"]}
        profile.patch_preferences({"intake_goal": "Spring 2029"}, 1)
        stale = payload(c, chat, "confirm_preference", arguments=args)
        assert (
            c.post(f"/api/chats/{chat}/actions", json=stale).json()["error"]["code"]
            == "profile_conflict"
        )
        assert profile.preferences()["fields"]["intake_goal"] == "Spring 2029"


def test_saved_note_edit_invalidates_removal_then_one_use_undo_restores_snapshot(
    tmp_path: Path,
) -> None:
    rt = runtime(tmp_path)
    shared = DiscoveryService(BrowserWorkspace(rt))
    option = shared.search(kind="programme")[0].opportunity_id
    saved = shared.save(option, expected_revision=0, note="Original")
    with client(rt) as c:
        chat = create(c)
        rt.model = Decisions(
            decision=lambda _: (
                "catalogue_bookmark",
                {
                    "opportunity_id": str(option),
                    "expected_revision": saved["revision"],
                    "action": "unsave",
                },
            )
        )
        act(c, chat, "message", message="Remove this programme")
        stale = payload(c, chat, "confirm_local_change", arguments=proposal(c, chat))
        saved = shared.save(
            option, expected_revision=saved["revision"], note_only=True, note="Updated"
        )
        result = c.post(f"/api/chats/{chat}/actions", json=stale).json()
        assert result["error"]["code"] == "saved_conflict"
        assert shared.saved() == [saved]
        act(c, chat, "message", message="Remove this programme")
        card = view(c, chat)["messages"][-1]["local_change"]
        assert card["change"]["previous_note"] == "Updated"
        assert card["change"]["revision"] == saved["revision"]
        assert card["change"]["source"].startswith("https://")
        act(c, chat, "confirm_local_change", arguments=proposal(c, chat))
        assert shared.saved() == []
        undo = proposal(c, chat)
        act(c, chat, "confirm_local_change", arguments=undo)
        assert shared.saved()[0]["note"] == "Updated"
        assert shared.saved()[0]["revision"] != saved["revision"]


def test_finishing_undo_keeps_the_link_and_reports_the_confirmed_result(tmp_path: Path) -> None:
    rt, chat, app_id, document_id = prepare_link(tmp_path)
    with client(rt) as c:
        act(c, chat, "message", message=f"attach {document_id} 1")
        act(c, chat, "confirm_local_change", arguments=proposal(c, chat))
        assert "已关联" in view(c, chat)["messages"][-1]["display_text"]
        act(c, chat, "dismiss_local_change", arguments=proposal(c, chat))
        receipt = view(c, chat)["messages"][-1]
        assert receipt["text"] == "Document link kept."
        assert receipt["display_text"] == "已保留文档关联。"
        assert rt.applications.get(UUID(app_id)).version == 2


def test_a_model_read_cannot_grant_the_selection_for_that_same_turn(tmp_path: Path) -> None:
    rt, _, app_id, document_id = prepare_link(tmp_path)
    chat = rt.create()["session_id"]
    script = ScriptedClient(
        [
            tool_call("get_application", application_id=app_id),
            tool_call(
                "attach_application_document",
                application_id=app_id,
                document_id=document_id,
                expected_application_version=1,
            ),
        ]
    )
    rt.model = SubscriptionChatModel(client=script)
    rt.send(chat, "Please attach the document")
    assert len(script.calls) == 2
    readback = BrowserWorkspace(rt).chat_view(chat)
    assert readback["selected_application_id"] == app_id
    assert not any(item.get("local_change") for item in readback["messages"])
    assert rt.applications.get(UUID(app_id)).version == 1
