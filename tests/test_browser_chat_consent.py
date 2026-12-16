"""Guarded first-send and recovery behavior with synthetic adapters and SQLite."""

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event
from uuid import uuid4

import pytest
from test_ai_settings import LUNA, SOL, NamedModel, configured, live
from test_browser_research_jobs import enqueue
from test_browser_workspace import (
    act,
    client,
    consent_payload,
    create,
    grant_consent,
    inspect,
    payload,
    runtime,
    save_payload,
    view,
)
from test_catalogue_memory_tools import Decisions
from test_chat_sessions import PRIVATE_PROGRESS_CANARY, ProgressModel

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.browser_actions import BrowserActions


def reserve(c, action_id=None, title="新对话"):
    body = {"reservation": True, "action_id": action_id or str(uuid4()), "title": title}
    response = c.post("/api/chats", json=body)
    assert response.status_code == 200, response.text
    return body, response.json()


def send_body(context_revision):
    return {
        "operation": "message",
        "action_id": str(uuid4()),
        "expected_context": context_revision,
        "message": "My synthetic first question",
    }


def test_lookup_of_missing_receipt_does_not_create_storage(tmp_path):
    with client(runtime(tmp_path)) as c:
        assert c.get(f"/api/chats/actions/{uuid4()}").status_code == 404
        assert c.get(f"/api/chats/{uuid4()}/actions/{uuid4()}").status_code == 404
    assert not BrowserActions(tmp_path).path.exists()
    assert not (tmp_path / ".browser-action-locks").exists()


@pytest.mark.parametrize("invalid_store", ["malformed_database", "directory"])
def test_receipt_lookup_reports_generic_storage_error(tmp_path, invalid_store):
    journal = BrowserActions(tmp_path)
    if invalid_store == "directory":
        journal.path.mkdir()
    else:
        journal.path.write_bytes(b"This file is not a SQLite database.")
    with client(runtime(tmp_path)) as c:
        result = c.get(f"/api/chats/actions/{uuid4()}")
    assert result.status_code == 409
    assert result.json()["error"] == {
        "code": "action_storage_error",
        "message": "Saved request receipts could not be accessed.",
    }


def test_receipt_lookup_requires_real_workspace_directory(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    alias = tmp_path / "alias"
    alias.symlink_to(workspace, target_is_directory=True)
    with pytest.raises(ChatError, match="receipts could not be accessed") as error:
        BrowserActions(alias).lookup(str(uuid4()), "chats")
    assert error.value.code == "action_storage_error"
    assert list(workspace.iterdir()) == []


def test_explicit_selection_and_work_promote_existing_reservations(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        other_chat = create(c)
        inspect(c, other_chat)
        saved = c.post(f"/api/chats/{other_chat}/actions", json=save_payload(c, other_chat)).json()
        application_id = saved["data"]["result"]["data"]["application_id"]
        draft, selected, queued, prepared = [reserve(c)[1]["data"]["session_id"] for _ in range(4)]
        assert c.get(f"/api/chats/{draft}/research-jobs").json()["data"]["jobs"] == []
        invalid = payload(c, draft, "select", application_id=str(uuid4()))
        assert c.post(f"/api/chats/{draft}/actions", json=invalid).status_code == 409
        assert view(c, draft)["reservation"]
        assert {row["session_id"] for row in c.get("/api/chats").json()["data"]} == {other_chat}

        act(c, selected, "select", application_id=application_id)
        _, job = enqueue(c, queued)
        inspect(c, prepared)
        assert {row["session_id"] for row in c.get("/api/chats").json()["data"]} == {
            other_chat,
            selected,
            queued,
            prepared,
        }

    with client(runtime(tmp_path)) as c:
        assert view(c, selected)["selected_application_id"] == application_id
        assert view(c, queued)["active_workflow_id"] == job["workflow_id"]
        assert view(c, prepared)["active_workflow_id"]
        for chat in (selected, queued, prepared):
            assert not view(c, chat)["reservation"] and view(c, chat)["messages"] == []
        assert view(c, draft)["reservation"]


def test_reserve_decline_and_same_send_replay_have_one_turn(tmp_path):
    calls = []
    entered, release = Event(), Event()

    class CountModel(NamedModel):
        def _generate(self, messages, **kwargs):
            calls.append(messages[-1].content)
            entered.set()
            assert release.wait(5)
            return super()._generate(messages, **kwargs)

    rt = live(tmp_path)
    rt.model = CountModel(marker="Synthetic answer")
    with client(rt) as c, ThreadPoolExecutor() as pool:
        body, result = reserve(c)
        chat = result["data"]["session_id"]
        path = f"/api/chats/{chat}"
        assert result["data"]["route"] == SOL
        assert c.post("/api/chats", json=body).json() == result
        assert c.get("/api/chats").json()["data"] == []
        assert view(c, chat)["reservation"]
        withheld = c.post(f"{path}/actions", json=send_body(view(c, chat)["context_revision"]))
        assert withheld.json()["error"]["code"] == "cloud_consent_required"
        assert view(c, chat)["messages"] == []
        assert calls == []

        grant = consent_payload(c, chat)
        approval = c.put(f"{path}/consent", json=grant).json()
        assert approval["data"]["context_revision"] == view(c, chat)["context_revision"]
        assert c.put(f"{path}/consent", json=grant).json() == approval
        assert c.get("/api/chats").json()["data"] == []
        action = send_body(approval["data"]["context_revision"])
        action["message"] = "  My synthetic\nfirst question  " + " More words" * 10
        first = pool.submit(c.post, f"{path}/actions", json=action)
        try:
            assert entered.wait(5)
            duplicate = c.post(f"{path}/actions", json=action)
            assert duplicate.json()["error"]["code"] == "outcome_unknown"
            pending = c.get(f"{path}/actions/{action['action_id']}").json()["data"]
            assert pending["state"] == "pending" and pending["result"] is None
            listed = c.get("/api/chats").json()["data"]
            assert [row["session_id"] for row in listed] == [chat]
            assert listed[0]["title"] == " ".join(action["message"].split())[:80].rstrip()
        finally:
            release.set()
        response = first.result(timeout=5)
        assert response.status_code == 200, response.text
        assert c.post(f"{path}/actions", json=action).json() == response.json()
        assert calls == [action["message"]]
        assert [row["session_id"] for row in c.get("/api/chats").json()["data"]] == [chat]
        assert not view(c, chat)["reservation"]

        # The exact receipts are available after they scroll out of the recent list.
        journal = BrowserActions(tmp_path)
        for _ in range(31):
            journal.perform(str(uuid4()), chat, "synthetic", {}, lambda: {"ok": True})
        assert len(view(c, chat)["actions"]) == 30
        assert c.get(f"/api/chats/actions/{body['action_id']}").json()["data"]["result"] == result
        assert c.get(f"{path}/actions/{grant['action_id']}").json()["data"]["result"] == approval
        receipt = c.get(f"{path}/actions/{action['action_id']}").json()["data"]
        assert receipt["result"] == response.json()
        assert c.get(f"/api/chats/{uuid4()}/actions/{action['action_id']}").status_code == 404
        assert c.get(f"{path}/actions/{body['action_id']}").status_code == 404


@pytest.mark.parametrize("control", ["cancel-work", "revoke"])
def test_cancel_work_and_revoke_prevent_replay_after_regrant(tmp_path, control):
    rt = live(tmp_path)
    with client(rt) as c:
        _, result = reserve(c, title="Named reservation")
        chat = result["data"]["session_id"]
        path = f"/api/chats/{chat}"
        old = consent_payload(c, chat)
        delayed = {**old, "action_id": str(uuid4())}
        approval = c.put(f"{path}/consent", json=old).json()
        assert approval["ok"]
        unsent = send_body(approval["data"]["context_revision"])

        if control == "cancel-work":
            assert c.post(f"{path}/cancel-work").status_code == 200
        else:
            assert c.put(f"{path}/consent", json={"granted": False}).status_code == 200
        revoked = view(c, chat)
        assert not revoked["cloud_consent"] and revoked["messages"] == []
        assert c.put(f"{path}/consent", json=old).json() == approval
        assert not view(c, chat)["cloud_consent"]
        assert c.put(f"{path}/consent", json=delayed).json()["error"]["code"] == "consent_conflict"
        assert c.put(f"{path}/consent", json={"granted": True}).status_code == 409
        fresh = grant_consent(c, chat)
        assert fresh["consent_revision"] > revoked["consent_revision"]
        stale = c.post(f"{path}/actions", json=unsent)
        assert stale.json()["error"]["code"] == "context_conflict"
        assert view(c, chat)["messages"] == []
        assert c.get("/api/chats").json()["data"] == []
        sent = c.post(f"{path}/actions", json=send_body(fresh["context_revision"]))
        assert sent.status_code == 200, sent.text
        assert view(c, chat)["title"] == "Named reservation"


def test_live_consent_rejects_missing_or_stale_selection_context(tmp_path):
    rt = live(tmp_path)
    with client(rt) as c:
        chat = create(c)
        path = f"/api/chats/{chat}/consent"
        old = consent_payload(c, chat)
        without_context = {key: value for key, value in old.items() if key != "expected_context"}
        assert c.put(path, json=without_context).json()["error"]["code"] == (
            "consent_context_required"
        )
        with rt.store.claim(chat), rt._graph(chat) as (graph, config):
            graph.update_state(config, {"selected_application_id": str(uuid4())}, as_node="model")
        assert c.put(path, json=old).json()["error"]["code"] == "context_conflict"
        assert not view(c, chat)["cloud_consent"]


def test_route_round_trip_cannot_reuse_old_consent_or_dispatch_context(tmp_path, monkeypatch):
    sol, luna, settings = configured(tmp_path, monkeypatch)
    from test_ai_settings import client as settings_client

    with settings_client(sol, settings) as c:
        chat = create(c)
        old = grant_consent(c, chat)
        delayed = consent_payload(c, chat)
        luna.transition_route(chat, expected_route=SOL, cloud_consent=True)
        sol.transition_route(chat, expected_route=LUNA, cloud_consent=True)
        assert view(c, chat)["route"] == SOL
        path = f"/api/chats/{chat}"
        attempted = c.put(f"{path}/consent", json=delayed)
        assert attempted.json()["error"]["code"] == "consent_conflict"
        attempted = c.post(f"{path}/actions", json=send_body(old["context_revision"]))
        assert attempted.json()["error"]["code"] == "context_conflict"
        assert view(c, chat)["messages"] == []


def test_revoke_and_regrant_during_turn_setup_blocks_model_dispatch(tmp_path, monkeypatch):
    rt = live(tmp_path)
    with client(rt) as c, ThreadPoolExecutor() as pool:
        chat = create(c)
        approved = grant_consent(c, chat)
        entered, release = Event(), Event()
        check = rt._check_context

        def delay(*args, **kwargs):
            result = check(*args, **kwargs)
            entered.set()
            assert release.wait(5)
            return result

        monkeypatch.setattr(rt, "_check_context", delay)
        attempt = pool.submit(
            c.post, f"/api/chats/{chat}/actions", json=send_body(approved["context_revision"])
        )
        try:
            assert entered.wait(5)
            rt.consent(chat, granted=False)
            rt.consent(chat, granted=True)
        finally:
            release.set()
        assert attempt.result(timeout=5).json()["error"]["code"] == "consent_conflict"
        assert view(c, chat)["messages"] == []


def test_revocation_during_approval_cannot_be_overwritten(tmp_path, monkeypatch):
    rt = live(tmp_path)
    with client(rt) as c, ThreadPoolExecutor() as pool:
        chat = create(c)
        approval = consent_payload(c, chat)
        path = f"/api/chats/{chat}/consent"
        entered, release = Event(), Event()
        save_consent = rt.store.consent

        def delay(*args, **kwargs):
            if kwargs["granted"]:
                entered.set()
                assert release.wait(5)
            return save_consent(*args, **kwargs)

        monkeypatch.setattr(rt.store, "consent", delay)
        pending = pool.submit(c.put, path, json=approval)
        try:
            assert entered.wait(5)
            assert c.put(path, json={"granted": False}).status_code == 200
        finally:
            release.set()
        assert pending.result(timeout=5).json()["error"]["code"] == "consent_conflict"
        assert not view(c, chat)["cloud_consent"]


def test_reservation_recovers_after_chat_commit_and_does_not_alias_a_chat(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as c:
        unrelated = create(c)
        body = {"action_id": unrelated, "reservation": True, "title": "Lost receipt"}
        settings = c.app.state.runtime_settings
        create_chat = settings.new_chat
        reserved = None

        def crash(*args, **kwargs):
            nonlocal reserved
            reserved = create_chat(*args, **kwargs)
            raise RuntimeError("Synthetic exit after committing the chat")

        monkeypatch.setattr(settings, "new_chat", crash)
        with pytest.raises(RuntimeError, match="committing the chat"):
            c.post("/api/chats", json=body)
        assert reserved["session_id"] != unrelated

    with client(runtime(tmp_path)) as c:
        receipt_path = f"/api/chats/actions/{unrelated}"
        assert c.get(receipt_path).json()["data"]["state"] == "pending"
        result = c.post("/api/chats", json=body).json()
        assert result["data"] == reserved
        assert c.get(receipt_path).json()["data"]["result"] == result
        assert view(c, reserved["session_id"])["reservation"]
        assert [row["session_id"] for row in c.get("/api/chats").json()["data"]] == [unrelated]


def test_v1_backup_migrates_and_stopped_reservation_stays_hidden_after_restart(tmp_path):
    source = runtime(tmp_path / "old")
    old = source.create("legacy history")["session_id"]
    old_messages = source.send(old, "help")["messages"]
    restore_path = tmp_path / "restored"
    restored = runtime(restore_path)
    restored.store.directory.mkdir(parents=True, exist_ok=True)
    with (
        closing(sqlite3.connect(source.store.database)) as db,
        closing(sqlite3.connect(restored.store.database)) as backup,
    ):
        db.execute("ALTER TABLE chat_sessions DROP COLUMN consent_revision")
        db.execute("ALTER TABLE chat_sessions DROP COLUMN reservation")
        db.execute("PRAGMA user_version=1")
        db.commit()
        db.backup(backup)
    with (
        closing(sqlite3.connect(source.store.checkpoints)) as db,
        closing(sqlite3.connect(restored.store.checkpoints)) as backup,
    ):
        db.backup(backup)

    with client(restored) as c:
        assert view(c, old)["consent_revision"] == 0
        _, result = reserve(c)
        hidden = result["data"]["session_id"]
        assert c.post(f"/api/chats/{hidden}/stop").status_code == 200

    restarted = runtime(restore_path)
    assert restarted.view(old)["messages"] == old_messages
    assert [row["session_id"] for row in restarted.list()] == [old]
    assert restarted.view(hidden)["reservation"]
    assert restarted.view(hidden)["status"] == "stopped"
    assert restarted.view(hidden)["messages"] == []


@pytest.mark.parametrize("phase,stage,successful", [
    ("immediate", "model", 0), ("followup", "model", 1), ("pending_tool", "tool", 0),
])
def test_browser_timeout_progress_survives_reload_without_dispatch_or_permission_changes(
    tmp_path, phase, stage, successful
):
    rt = live(tmp_path)
    rt.model = ProgressModel(timeout_at=None if phase == "pending_tool" else phase)
    if phase == "pending_tool":
        rt.interrupt_after = ["model"]
    with client(rt) as c:
        chat = create(c)
        assert "turn_progress" not in view(c, chat)
        consent = grant_consent(c, chat)
        action = send_body(consent["context_revision"])
        response = c.post(f"/api/chats/{chat}/actions", json=action)
        if phase == "pending_tool":
            assert response.status_code == 200, response.text
        else:
            assert response.json()["error"]["code"] == "subscription_timeout"
        retained = view(c, chat)
        progress = retained["turn_progress"]
        assert progress["pending_stage"] == stage
        assert progress["successful_tool_results"] == successful
        assert progress["failed_tool_results"] == progress["unknown_tool_results"] == 0
        assert not progress["final_answer_retained"]
        assert PRIVATE_PROGRESS_CANARY not in json.dumps(progress)
        assert len(rt.model.calls) == (2 if phase == "followup" else 1)

    reopened = live(tmp_path)
    reopened.model = ProgressModel(timeout_at="immediate")
    with client(reopened) as c:
        loaded = view(c, chat)
        assert loaded["turn_progress"] == progress
        assert loaded["messages"] == retained["messages"]
        assert loaded["actions"] == retained["actions"]
        assert loaded["cloud_consent"] is True
        assert loaded["consent_revision"] == consent["consent_revision"]
        receipt = c.get(f"/api/chats/{chat}/actions/{action['action_id']}").json()["data"]
        assert receipt["state"] == "done"
        assert reopened.model.calls == []
        assert c.get("/api/applications").json()["data"] == []


@pytest.mark.parametrize("interrupt_at", ["proposal", "confirmed_write"])
def test_progress_readback_and_stop_do_not_replay_an_unconfirmed_committed_bookmark(
    tmp_path, monkeypatch, interrupt_at
):
    rt = live(tmp_path)
    shared = DiscoveryService(BrowserWorkspace(rt))
    programme = shared.search(kind="programme")[0]
    rt.model = Decisions(decision=lambda _: ("catalogue_bookmark", {
        "opportunity_id": str(programme.opportunity_id), "expected_revision": 0,
        "action": "save", "note": PRIVATE_PROGRESS_CANARY,
    }))
    original = BrowserActions.perform

    def interrupted_proposal(*args, **kwargs):
        raise RuntimeError(PRIVATE_PROGRESS_CANARY)

    def interrupt_before_receipt(self, action_id, scope, operation, payload, execute, **kwargs):
        interrupted_operation = "message" if interrupt_at == "proposal" else "confirm_local_change"
        if operation != interrupted_operation:
            return original(self, action_id, scope, operation, payload, execute, **kwargs)

        def committed_then_interrupted():
            assert execute()["ok"] == (interrupt_at == "confirmed_write")
            raise RuntimeError(PRIVATE_PROGRESS_CANARY)

        return original(
            self, action_id, scope, operation, payload, committed_then_interrupted, **kwargs
        )

    with client(rt) as c, monkeypatch.context() as patch:
        chat = create(c)
        consent = grant_consent(c, chat)
        action = send_body(consent["context_revision"])
        action["message"] = "Save this programme with the synthetic note"
        if interrupt_at == "proposal":
            patch.setattr(
                "study_abroad.agent.catalogue_tools.bookmark_change", interrupted_proposal
            )
        else:
            assert c.post(f"/api/chats/{chat}/actions", json=action).json()["ok"]
            assert shared.saved() == []
            card = view(c, chat)["messages"][-1]["local_change"]
            action = payload(c, chat, "confirm_local_change", arguments={
                key: card[key] for key in ("token", "proposal_message_id")
            })
        patch.setattr(BrowserActions, "perform", interrupt_before_receipt)
        with pytest.raises(RuntimeError, match="private-progress-canary"):
            c.post(f"/api/chats/{chat}/actions", json=action)
    saved = shared.saved()
    if interrupt_at == "proposal":
        assert saved == []
    else:
        assert len(saved) == 1 and saved[0]["note"] == PRIVATE_PROGRESS_CANARY
    assert BrowserActions(tmp_path).lookup(action["action_id"], chat)["state"] == "pending"

    reopened = live(tmp_path)
    reopened.model = ProgressModel(timeout_at="immediate")
    with client(reopened) as c:
        retained = view(c, chat)
        progress = retained["turn_progress"]
        if interrupt_at == "proposal":
            assert progress["pending_stage"] == "tool"
            assert progress["successful_tool_results"] == progress["failed_tool_results"] == 0
            assert progress["last_tool"] is None and not progress["final_answer_retained"]
        else:
            assert progress["pending_stage"] == "none"
            assert progress["successful_tool_results"] == 1 and not progress["failed_tool_results"]
            assert progress["last_tool"] == {"name": "catalogue_bookmark", "outcome": "success"}
            assert progress["final_answer_retained"]
            assert not any(item.get("local_change") for item in retained["messages"])
        assert PRIVATE_PROGRESS_CANARY not in json.dumps(progress)
        path = f"/api/chats/{chat}"
        receipt = c.get(f"{path}/actions/{action['action_id']}").json()["data"]
        assert receipt["state"] == "pending" and receipt["result"] is None
        assert c.post(f"{path}/actions", json=action).json()["error"]["code"] == "outcome_unknown"
        assert c.post(f"{path}/stop").status_code == 200
        stopped = view(c, chat)
        assert stopped["cloud_consent"] is True
        assert stopped["consent_revision"] == consent["consent_revision"]
        if interrupt_at == "proposal":
            assert stopped["turn_progress"]["last_tool"]["outcome"] == "cancelled"
            assert stopped["turn_progress"]["successful_tool_results"] == 0
        else:
            assert stopped["turn_progress"] == progress
        assert c.post(f"{path}/actions", json=action).json()["error"]["code"] == "outcome_unknown"
        assert reopened.model.calls == []
        assert c.get("/api/applications").json()["data"] == []
    current = DiscoveryService(BrowserWorkspace(reopened)).saved()
    assert current == saved
    if interrupt_at == "confirmed_write":
        assert len(current) == 1 and current[0]["revision"] == saved[0]["revision"]
        assert current[0]["note"] == PRIVATE_PROGRESS_CANARY
        assert BrowserActions(tmp_path).lookup(action["action_id"], chat)["state"] == "pending"
