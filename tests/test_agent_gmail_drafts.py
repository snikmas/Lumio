"""Actual agent-tool -> local inquiry -> direct review/approval parity, with no live actions."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from test_browser_profile import application
from test_browser_workspace import runtime
from test_catalogue_memory_tools import Decisions, tool_result
from test_gmail_pilot import (
    MemorySecrets,
    Provider,
    attached,
    grant,
    other_application,
    review,
)

from study_abroad.agent.chat import ChatError
from study_abroad.agent.gmail_draft_tools import build_gmail_draft_tools
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.gmail import GmailPilot
from study_abroad.application.gmail_drafts import TOOL_NAME
from study_abroad.infrastructure.gmail_provider import GmailError


def setup(path, *, cloud=False):
    rt = runtime(path)
    app_id = application(rt)
    document = attached(rt, app_id)
    if cloud:
        # Enforce the real session consent contract without constructing a live provider.
        rt.route = "synthetic:cloud"
    chat = rt.create()["session_id"]
    rt.select(chat, app_id)
    request = {
        "application_id": app_id,
        "expected_application_version": 2,
        "question": "Can these awards be combined?",
        "recipient": "admissions@example.invalid",
        "subject": "Synthetic assistant inquiry",
        "body": "Please confirm the combination rule.",
        "attachments": [{"document_id": document["document_id"], "version": document["version"]}],
    }
    pilot = GmailPilot(BrowserWorkspace(rt), None, None)
    return rt, chat, app_id, document, request, pilot


def propose(rt, chat, request, **send_args):
    rt.model = Decisions(decision=lambda _: (TOOL_NAME, request))
    return rt.send(
        chat,
        "Please prepare a local university inquiry for the selected application.",
        reply_language="en",
        **send_args,
    )


def test_agent_saves_offline_then_direct_edit_review_and_approval_use_one_record(tmp_path):
    rt, chat, app_id, doc, request, pilot = setup(tmp_path)
    before = rt.applications.get(UUID(app_id))
    view = propose(rt, chat, request)
    result = tool_result(view)
    assert result["ok"] and result["data"]["saved"]
    assert result["data"]["account_bound"] is False
    assert "No email was sent" in view["messages"][-1]["data"]["content"]
    assert len(rt.model.observed) == 1
    assert view["selected_application_id"] == app_id
    assert rt.applications.get(UUID(app_id)) == before
    row = pilot.application_view(app_id)["drafts"][0]
    assert row["draft_id"] == result["data"]["draft_id"]
    assert row["account"] is None and row["approved_until"] is None
    assert row["body"] == request["body"]
    assert row["attachments"][0]["version"] == doc["version"]
    # Only caller-proposed text and safe IDs reach the model/tool transcript, not local files.
    transcript = json.dumps(view)
    assert doc["filename"] not in transcript and row["attachments"][0]["sha256"] not in transcript
    changed = pilot.save_draft(
        app_id,
        {**row, "body": "Human-edited exact inquiry.", "expected_revision": row["revision"]},
        row["draft_id"],
    )
    assert changed["draft_id"] == row["draft_id"] and changed["approved_until"] is None
    with pytest.raises(GmailError) as error:
        pilot.approve(app_id, changed["draft_id"], review(changed))
    assert getattr(error.value, "code", None) == "gmail_reconnect_required"
    provider, store = Provider(), MemorySecrets()
    pilot.provider, pilot.secrets = provider, store
    grant(pilot)
    bound = pilot.review_draft(app_id, changed["draft_id"], review(changed))
    assert bound["account"] == provider.account and bound["approved_until"] is None
    with pytest.raises(GmailError) as error:
        pilot.approve(app_id, bound["draft_id"], review(changed))
    assert getattr(error.value, "code", None) == "gmail_stale_approval"
    approved = pilot.approve(app_id, bound["draft_id"], review(bound))
    assert approved["approved_until"] is not None
    assert provider.sent == [] and provider.reads == []
    assert set(provider.calls) == {"exchange", "profile"}
    assert len(pilot.application_view(app_id)["drafts"]) == 1


@pytest.mark.parametrize(
    "case",
    [
        "wrong_application",
        "stale_version",
        "foreign_file",
        "stale_file",
        "no_selection",
        "stale_context",
    ],
)
def test_tool_cannot_escape_selected_application_or_current_versions(tmp_path, case):
    rt, chat, app_id, doc, request, pilot = setup(tmp_path)
    other = other_application(rt)
    expected_context = None
    if case == "wrong_application":
        request["application_id"] = other
    elif case == "stale_version":
        request["expected_application_version"] = 1
    elif case == "foreign_file":
        rt.select(chat, other)
        request.update(application_id=other, expected_application_version=1)
    elif case == "stale_file":
        request["attachments"][0]["version"] = doc["version"] + 1
    elif case == "no_selection":
        chat = rt.create()["session_id"]
    else:
        expected_context = rt.view(chat)["context_revision"]
        rt.select(chat, other)
    if case == "stale_context":
        with pytest.raises(ChatError) as error:
            propose(rt, chat, request, expected_context=expected_context)
        assert error.value.code == "context_conflict"
    else:
        result = tool_result(propose(rt, chat, request))
        assert not result["ok"]
        assert result["error"]["code"] in {
            "context_conflict",
            "inquiry_context_required",
            "gmail_stale_application",
            "gmail_stale_or_foreign_attachment",
        }
    assert pilot.application_view(app_id)["drafts"] == []
    assert pilot.application_view(other)["drafts"] == []


def test_consent_required_and_revocation_during_model_prevents_local_write(tmp_path):
    rt, chat, app_id, _, request, pilot = setup(tmp_path, cloud=True)
    with pytest.raises(ChatError) as error:
        propose(rt, chat, request)
    assert error.value.code == "cloud_consent_required"
    assert rt.model.observed == []
    rt.consent(chat, granted=True)

    def revoke(_):
        rt.consent(chat, granted=False)
        return TOOL_NAME, request

    rt.model = Decisions(decision=revoke)
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Prepare the inquiry", reply_language="en")
    assert error.value.code in {"cloud_consent_required", "consent_conflict"}
    assert pilot.application_view(app_id)["drafts"] == []


def test_permission_is_rechecked_after_attachment_validation(tmp_path, monkeypatch):
    from study_abroad.infrastructure.documents import LocalDocumentStore

    rt, chat, app_id, _, request, pilot = setup(tmp_path, cloud=True)
    rt.consent(chat, granted=True)
    read = LocalDocumentStore.read

    def revoke_after_read(store, document):
        result = read(store, document)
        # Independent consent metadata actor, not a second application DB writer.
        rt.store.consent(chat, route=rt.route, policy=rt.policy, granted=False)
        return result

    monkeypatch.setattr(LocalDocumentStore, "read", revoke_after_read)
    view = propose(rt, chat, request)
    assert not tool_result(view)["ok"]
    assert tool_result(view)["error"]["code"] in {"cloud_consent_required", "consent_conflict"}
    assert pilot.application_view(app_id)["drafts"] == []


def test_replay_concurrency_and_restart_recover_one_draft_without_overwriting_direct_edits(
    tmp_path,
):
    rt, chat, app_id, _, request, pilot = setup(tmp_path)
    revision = rt.preparation_tasks.context(chat)["workflow_binding_revision"]
    context = {
        "action_id": "synthetic-stable-action",
        "chat_id": chat,
        "selected_application_id": app_id,
        "expected_binding_revision": revision,
        "permission_check": lambda: None,
    }
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(lambda _: rt.applications.prepare_inquiry_draft(request, **context), range(2))
        )
    assert results[0] == results[1] and results[0]["ok"]
    row = pilot.application_view(app_id)["drafts"][0]
    changed = pilot.save_draft(
        app_id,
        {**row, "body": "Retained human change.", "expected_revision": row["revision"]},
        row["draft_id"],
    )
    restarted = runtime(tmp_path)
    assert restarted.applications.prepare_inquiry_draft(request, **context) == results[0]
    assert pilot.application_view(app_id)["drafts"] == [changed]
    conflict = restarted.applications.prepare_inquiry_draft(
        {**request, "body": "Different model text."}, **context
    )
    assert conflict["error"]["code"] == "action_conflict"


def test_committed_tool_with_missing_checkpoint_recovers_without_another_model_call(tmp_path):
    rt, chat, app_id, _, request, pilot = setup(tmp_path)
    access = rt.applications.prepare_inquiry_draft

    def interrupted(*args, **kwargs):
        result = access(*args, **kwargs)
        assert result["ok"]
        raise KeyboardInterrupt

    rt.tools = [tool for tool in rt.tools if tool.name != TOOL_NAME]
    rt.tools.extend(build_gmail_draft_tools(interrupted))
    with pytest.raises(KeyboardInterrupt):
        propose(rt, chat, request)
    assert len(pilot.application_view(app_id)["drafts"]) == 1
    restarted = runtime(tmp_path)
    assert restarted.view(chat)["pending"] == ["tools"]
    done = restarted.continue_pending(chat)
    assert done["pending"] == [] and "No email was sent" in done["messages"][-1]["data"]["content"]
    assert len(pilot.application_view(app_id)["drafts"]) == 1


def test_stored_mail_and_original_bytes_never_enter_agent_context_or_receipt(tmp_path):
    rt, chat, app_id, _, request, pilot = setup(tmp_path)
    canary = "SYNTHETIC-INCOMING-MAIL-NEVER-IN-MODEL"
    with pilot.transaction() as (tx, _):
        tx.put("message:synthetic", {"application_id": app_id, "text": canary, "read": False})
    view = propose(rt, chat, request)
    assert tool_result(view)["ok"]
    observed = json.dumps(
        [message.model_dump(mode="json") for batch in rt.model.observed for message in batch]
    )
    assert canary not in observed and canary not in json.dumps(view)
    assert "synthetic original only" not in observed


@pytest.mark.parametrize(
    "forbidden", ["gmail_send", "gmail_connect", "gmail_read", "gmail_revoke", "authorize_thread"]
)
def test_model_has_no_mailbox_operation_capability(tmp_path, forbidden):
    rt, chat, app_id, _, _, pilot = setup(tmp_path)
    rt.model = Decisions(decision=lambda _: (forbidden, {}))
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Do not perform any external action")
    assert error.value.code == "invalid_model_response"
    assert pilot.application_view(app_id)["drafts"] == []


def test_model_supplied_authority_fields_are_rejected_and_not_retained(tmp_path):
    rt, chat, app_id, _, request, pilot = setup(tmp_path)
    secret = "SYNTHETIC-FORBIDDEN-AUTHORITY-FIELD"
    result = propose(
        rt, chat, {**request, "action_id": secret, "approved": True, "account": secret}
    )
    assert tool_result(result)["error"]["code"] == "invalid_arguments"
    assert secret not in json.dumps(result)
    assert pilot.application_view(app_id)["drafts"] == []


def test_binding_changed_during_model_decision_rejects_draft(tmp_path):
    rt, chat, app_id, _, request, pilot = setup(tmp_path)
    target = rt.applications.get(UUID(app_id)).draft.target

    def change_binding(_):
        changed = rt.preparation_tasks.perform(
            chat,
            "start",
            {"source_url": str(target.candidate_url), "intake": target.intake},
            action_id=str(uuid4()),
            expected_binding_revision=0,
        )
        assert changed["ok"]
        return TOOL_NAME, request

    rt.model = Decisions(decision=change_binding)
    result = tool_result(rt.send(chat, "Prepare the local inquiry", reply_language="en"))
    assert result["error"]["code"] == "context_conflict"
    assert pilot.application_view(app_id)["drafts"] == []
