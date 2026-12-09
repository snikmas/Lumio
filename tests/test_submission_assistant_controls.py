"""Scoped assistant acceptance with scripted decisions and retained synthetic workspaces."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from typing import Any
from uuid import uuid4

import pytest
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field
from test_ai_settings import NamedModel, live
from test_browser_research_jobs import control, enqueue, shown
from test_browser_workspace import act, client, create, grant_consent, payload, runtime, view
from test_catalogue_memory_tools import Decisions, tool_result
from test_preparation_tasks import identity, request

from study_abroad.agent.models import FixtureChatModel, SubscriptionChatModel
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.application.research_jobs import ResearchJobs
from study_abroad.clients.terminal.preparation_tasks import control as terminal_control


def review_body(c, chat, **changes):
    proposal_message = next(
        item
        for item in reversed(view(c, chat)["messages"])
        if item.get("name") == "update_preferences"
    )
    proposal = json.loads(proposal_message["text"])["data"]["proposal"]
    assert proposal_message["preference_review_status"] == "pending"
    return (
        payload(
            c,
            chat,
            "confirm_preference",
            arguments={"proposal_message_id": proposal_message["id"], "token": proposal["token"]},
        )
        | changes
    )


def test_retained_preference_confirmation_without_consent_or_provider(tmp_path):
    rt = live(tmp_path)
    profile = BrowserWorkspace(rt).profile
    rt.model = Decisions(
        decision=lambda _: (
            "update_preferences",
            {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
        )
    )
    with client(rt) as c:
        chat, other = create(c), create(c)
        grant_consent(c, chat)
        act(c, chat, "message", message="I am considering Canada. Please remember that preference.")
        assert profile.preferences()["version"] == 0
        assert c.put(f"/api/chats/{chat}/consent", json={"granted": False}).status_code == 200
        rt.model = NamedModel(marker="unavailable", failure="provider_network_error")

        body = review_body(c, chat)
        path = f"/api/chats/{chat}/actions"
        cross_chat = payload(c, other, "confirm_preference", arguments=body["arguments"])
        crossed = c.post(f"/api/chats/{other}/actions", json=cross_chat).json()
        assert crossed["error"]["code"] == "preference_confirmation_expired"
        altered = c.post(
            path,
            json={
                **body,
                "action_id": str(uuid4()),
                "arguments": {**body["arguments"], "token": "a" * 20},
            },
        ).json()
        assert altered["error"]["code"] == "preference_confirmation_expired"
        injected = c.post(
            path,
            json={
                **body,
                "action_id": str(uuid4()),
                "arguments": {**body["arguments"], "patch": {"destinations": ["Australia"]}},
            },
        )
        assert injected.status_code == 422
        saved = c.post(path, json=body).json()
        assert saved["ok"] and saved["data"]["version"] == 1
        assert saved["data"]["status"] == "confirmed"
        assert c.post(path, json=body).json() == saved
        duplicate = c.post(
            path, json=payload(c, chat, "confirm_preference", arguments=body["arguments"])
        ).json()
        assert duplicate["error"]["code"] == "preference_confirmation_expired"
    reopened = live(tmp_path)
    assert BrowserWorkspace(reopened).profile.preferences()["fields"]["destinations"] == ["Canada"]
    assert profile.preferences()["version"] == 1
    with client(reopened) as c:
        transcript = view(c, chat)["messages"]
        assert any(item.get("preference_review_status") == "confirmed" for item in transcript)
        assert transcript[-1]["preference_reply"] == "saved"


@pytest.mark.parametrize("operation", ["confirm_preference", "dismiss_preference"])
def test_profile_conflict_and_dismissed_proposal(tmp_path, operation):
    rt = runtime(tmp_path)
    profile = BrowserWorkspace(rt).profile
    rt.model = Decisions(
        decision=lambda _: (
            "update_preferences",
            {"patch": {"destinations": ["Canada"]}, "expected_version": 0},
        )
    )
    with client(rt) as c:
        chat = create(c)
        act(c, chat, "message", message="Please remember Canada.")
        review = review_body(c, chat, operation=operation)
        path = f"/api/chats/{chat}/actions"
        if operation == "confirm_preference":
            profile.patch_preferences({"destinations": ["UK"]}, 0)
            declined = c.post(path, json=review).json()
            assert declined["error"]["code"] == "profile_conflict"
            assert profile.preferences()["fields"]["destinations"] == ["UK"]
            assert profile.preferences()["version"] == 1
        else:
            dismissed = c.post(path, json=review).json()
            assert dismissed["ok"] and dismissed["data"]["status"] == "dismissed"
            assert view(c, chat)["messages"][-1]["preference_reply"] == "cancelled"
            rt.send(chat, f"confirm preference {review['arguments']['token']}")
            assert tool_result(rt.view(chat))["error"]["code"] == "preference_confirmation_expired"
            confirmation = payload(c, chat, "confirm_preference", arguments=review["arguments"])
            assert c.post(path, json=confirmation).json()["error"]["code"] == (
                "preference_confirmation_expired"
            )
            assert profile.preferences()["version"] == 0


def test_direct_forget_has_distinct_browser_receipt(tmp_path):
    rt = runtime(tmp_path)
    profile = BrowserWorkspace(rt).profile
    profile.patch_preferences({"destinations": ["Canada"]}, 0)
    rt.model = Decisions(
        decision=lambda _: (
            "forget_preferences",
            {"fields": ["destinations"], "expected_version": 1},
        )
    )
    with client(rt) as c:
        chat = create(c)
        act(c, chat, "message", message="Please forget my saved destinations.")
        proposed = view(c, chat)["messages"]
        tool = next(item for item in proposed if item.get("name") == "forget_preferences")
        assert proposed[-1]["preference_reply"] == "proposal"
        assert profile.preferences()["fields"]["destinations"] == ["Canada"]
        token = json.loads(tool["text"])["data"]["proposal"]["token"]
        receipt = act(
            c,
            chat,
            "confirm_preference",
            arguments={"proposal_message_id": tool["id"], "token": token},
        )
        assert receipt["operation"] == "forget_preferences" and receipt["status"] == "confirmed"
        assert receipt["version"] == 2 and profile.preferences()["fields"]["destinations"] == []
        assert view(c, chat)["messages"][-1]["preference_reply"] == "forgotten"


def test_model_cannot_save_or_retry_reviewed_research(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        origin, foreign = create(c), create(c)
        _, job = enqueue(c, origin)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        ready = shown(c, origin, job)
        fields = {
            "workflow_revision": ready["workflow_revision"],
            "result_ref": ready["result_ref"],
        }
        rt.model = Decisions(
            decision=lambda _: (
                "research_job",
                {
                    "action": "save",
                    "job_id": job["job_id"],
                    "expected_attempt": ready["attempts"],
                    **fields,
                },
            )
        )
        act(c, origin, "message", message="Is my preview ready to save?")
        assert tool_result(rt.view(origin))["error"]["code"] == "research_review_required"
        assert rt.applications.list() == []

        _, rejected = control(c, foreign, ready, "save", **fields)
        assert not rejected.json()["ok"]
        _, stale = control(c, origin, ready, "save", **{**fields, "result_ref": str(uuid4())})
        assert not stale.json()["ok"] and rt.applications.list() == []
        body, result = control(c, origin, ready, "save", **fields)
        assert result.json()["ok"] and result.json()["data"]["application_id"]
        save_url = f"/api/chats/{origin}/research-jobs/{job['job_id']}/save"
        assert c.post(save_url, json=body).json() == result.json()
        consumed = c.post(save_url, json={**body, "action_id": str(uuid4())})
        assert not consumed.json()["ok"]
        assert len(rt.applications.list()) == 1

        _, attempt = enqueue(c, foreign)
        _, cancelled = control(c, foreign, attempt, "cancel")
        assert cancelled.json()["data"]["state"] == "cancelled"
        rt.model = Decisions(
            decision=lambda _: (
                "research_job",
                {
                    "action": "retry",
                    "job_id": attempt["job_id"],
                    "expected_attempt": attempt["attempts"],
                },
            )
        )
        act(c, foreign, "message", message="Can I retry this cancelled research?")
        assert tool_result(rt.view(foreign))["error"]["code"] == "research_review_required"
        assert shown(c, foreign, attempt)["attempts"] == attempt["attempts"]
        retry_url = f"/api/chats/{foreign}/research-jobs/{attempt['job_id']}/retry"
        outdated = c.post(
            retry_url,
            json={
                "action_id": str(uuid4()),
                "expected_attempt": attempt["attempts"],
                "expected_context": "f" * 64,
            },
        )
        assert outdated.json()["error"]["code"] == "context_conflict"
        assert shown(c, foreign, attempt)["attempts"] == attempt["attempts"]
        body, result = control(c, foreign, attempt, "retry")
        assert result.json()["data"]["attempts"] == attempt["attempts"] + 1
        assert c.post(retry_url, json=body).json() == result.json()
        forged_target = f"/api/chats/{origin}/research-jobs/{job['job_id']}/retry"
        assert c.post(forged_target, json=body).json()["error"]["code"] == "action_conflict"
        _, rejected = control(c, foreign, attempt, "retry")
        assert not rejected.json()["ok"]
        assert shown(c, foreign, attempt)["attempts"] == attempt["attempts"] + 1


@pytest.mark.parametrize("direct", [True, False], ids=["browser-control", "fixture-command"])
def test_restored_jobless_preview_requires_deliberate_save(tmp_path, direct):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", request())
    assert preview["kind"] == "preview"
    rt = runtime(tmp_path)
    retained = rt.preparation_control(chat, "show")
    rt.model = Decisions(decision=lambda _: ("save_application", {}))
    for question in ("Is my preview ready to save?", "save this preview?"):
        reply = rt.send(chat, question)
        assert tool_result(reply)["error"]["code"] == "preparation_review_required"
        assert "/save-workflow" in reply["messages"][-1]["data"]["content"]
        assert rt.applications.list() == []
        assert rt.preparation_control(chat, "show") == retained

    if direct:
        with client(rt) as c:
            path = f"/api/chats/{chat}/actions"
            body = payload(
                c, chat, "preparation", preparation_operation="save", arguments=identity(preview)
            )
            stale = {
                **body,
                "action_id": str(uuid4()),
                "arguments": {
                    **body["arguments"],
                    "workflow_revision": body["arguments"]["workflow_revision"] + 1,
                },
            }
            assert c.post(path, json=stale).json()["data"]["result"]["error"]["code"] == (
                "workflow_conflict"
            )
            assert rt.applications.list() == []
            receipt = c.post(path, json=body).json()
            assert receipt["data"]["result"]["ok"]
            assert c.post(path, json=body).json() == receipt
    else:
        rt.model = FixtureChatModel()
        assert tool_result(rt.send(chat, "确认保存申请"))["ok"]
    assert len(rt.applications.list()) == 1
    assert (
        rt.preparation_control(chat, "show")["data"]["application"]["draft"]
        == (preview["data"]["draft"])
    )


@pytest.mark.parametrize("direct", [True, False], ids=["terminal-control", "fixture-command"])
def test_restored_jobless_failure_requires_deliberate_retry(tmp_path, direct):
    calls = []

    class Fail:
        def inspect(self, *args, **kwargs):
            calls.append("attempt")
            raise ResearchFailure("provider_timeout", "Synthetic timeout.")

    rt = runtime(tmp_path)
    rt.preparation_tasks.inspection_service = Fail()
    chat = rt.create()["session_id"]
    failed = rt.preparation_control(chat, "start", request())
    assert failed["data"]["workflow"]["retry_count"] == 0
    rt = runtime(tmp_path)
    rt.preparation_tasks.inspection_service = Fail()
    retained = rt.preparation_control(chat, "show")

    for action, question in (
        ("retry", "Can I retry the failed research?"),
        ("retry", "retry this research?"),
        ("refresh", "Is a source refresh available?"),
    ):
        rt.model = Decisions(
            decision=lambda _, action=action: (
                "preparation_workflow",
                {"action": action, **identity(failed)},
            )
        )
        reply = rt.send(chat, question)
        assert tool_result(reply)["error"]["code"] == "preparation_review_required"
        assert f"/{action}-workflow" in reply["messages"][-1]["data"]["content"]
        assert rt.preparation_control(chat, "show") == retained
        assert calls == ["attempt"]

    rt.preparation_tasks.inspection_service = None
    if direct:
        retried = terminal_control(rt, chat, "retry", action_id="explicit-legacy-retry")
        assert (
            terminal_control(rt, chat, "retry", identity(failed), action_id="explicit-legacy-retry")
            == retried
        )
    else:
        rt.model = FixtureChatModel()
        retried = tool_result(rt.send(chat, "retry"))
    assert retried["kind"] == "preview"
    assert retried["data"]["workflow"]["retry_count"] == 1
    assert identity(retried)["workflow_id"] == identity(failed)["workflow_id"]
    assert rt.applications.list() == []


@pytest.mark.parametrize(
    ("completed", "tool", "args"),
    [
        (False, "preparation_workflow", {"action": "show"}),
        (True, "preparation_workflow", {"action": "show"}),
        (True, "preview_preparation", {}),
    ],
)
def test_retained_task_reads_cite_current_evidence_only(tmp_path, completed, tool, args):
    fixture = runtime(tmp_path)
    chat = fixture.create()["session_id"]
    preview = fixture.preparation_control(chat, "start", request())
    draft = preview["data"]["draft"]
    if completed:
        assert fixture.preparation_control(chat, "save", identity(preview))["ok"]
    rt = runtime(tmp_path)

    class ForgedCitations(Decisions):
        def _generate(self, messages, **kwargs):
            if messages[-1].content == "Now say hello without reading anything.":
                reply = AIMessage(content="Hello.")
                result = ChatResult(generations=[ChatGeneration(message=reply)])
            else:
                result = super()._generate(messages, **kwargs)
            result.generations[0].message.additional_kwargs["citations"] = [
                {"url": "https://fabricated.invalid"}
            ]
            return result

    rt.model = ForgedCitations(decision=lambda _: (tool, args))
    rt.send(chat, "What evidence did we retain for these requirements?")
    read = tool_result(rt.view(chat))["data"]
    assert (read["application"]["draft"] if completed else read["draft"]) == draft
    browser = BrowserWorkspace(rt)
    cited = browser.chat_view(chat)["messages"][-1]
    expected = {
        row["evidence_id"]: {
            "evidence_id": row["evidence_id"],
            "opportunity_id": None,
            "title": draft["target"]["programme"],
            "url": row["url"],
            "excerpt": row["excerpt"],
            "checked_at": row["checked_at"].replace("Z", "+00:00"),
            "applicability": row["applicable_scope"],
            "intake": draft["target"]["intake"],
            "provenance": "fixture",
        }
        for row in draft["evidence"]
    }
    assert expected
    assert {row["evidence_id"]: row for row in cited["citations"]} == expected

    rt.send(chat, "Now say hello without reading anything.")
    projected = browser.chat_view(chat)["messages"]
    assert projected[-1]["text"] == "Hello."
    assert "citations" not in projected[-1]
    assert next(row for row in projected if row["id"] == cited["id"]) == cited


class HeldReply(FixtureChatModel):
    started: Any = Field(exclude=True)
    release: Any = Field(exclude=True)

    def _generate(self, messages, **kwargs):
        self.started.set()
        assert self.release.wait(10)
        return ChatResult(
            generations=[
                ChatGeneration(
                    message=AIMessage(content="Synthetic response received after cancellation.")
                )
            ]
        )


def test_foreground_stop_and_explicit_revoke_are_separate_across_restart(tmp_path):
    rt = live(tmp_path)
    with client(rt) as c, ThreadPoolExecutor(max_workers=1) as worker:
        chat = create(c)
        original_grant = grant_consent(c, chat)
        _, job = enqueue(c, chat)
        path = f"/api/chats/{chat}"

        def pending_reply():
            started, release = Event(), Event()
            rt.model = HeldReply(started=started, release=release)
            body = payload(c, chat, "message", message="What did we already prepare?")
            response = worker.submit(c.post, f"{path}/actions", json=body)
            assert started.wait(10)
            return response, release

        stopped, release = pending_reply()
        try:
            assert c.post(f"{path}/stop").status_code == 200
        finally:
            release.set()
        assert stopped.result(timeout=10).status_code == 200
        after = view(c, chat)
        assert after["status"] == "stopped" and not after["pending"]
        assert (
            after["cloud_consent"]
            and after["consent_revision"] == (original_grant["consent_revision"])
        )
        assert "Stopped" in after["messages"][-1]["text"]
        assert shown(c, chat, job)["state"] == "queued"

        revoked, release = pending_reply()
        try:
            assert c.put(f"{path}/consent", json={"granted": False}).status_code == 200
        finally:
            release.set()
        assert revoked.result(timeout=10).json()["error"]["code"] == "cloud_consent_required"
        assert shown(c, chat, job)["state"] == "cancelled"

    reopened = live(tmp_path)
    with client(reopened) as c:
        after = view(c, chat)
        assert not after["cloud_consent"]
        assert all("response received" not in item["text"] for item in after["messages"])
        assert shown(c, chat, job)["state"] == "cancelled"
        reopened.model = NamedModel(marker="Forbidden", failure="synthetic_provider_dispatch")
        body = payload(c, chat, "continue")
        assert c.post(f"/api/chats/{chat}/actions", json=body).json()["error"]["code"] == (
            "cloud_consent_required"
        )


class GroundedScript:
    def __init__(self):
        self.calls = []

    def complete(self, *, payload, **kwargs):
        self.calls.append(payload)
        reference = payload["catalogue_reference"]
        if reference and payload["messages"][-1]["role"] == "human":
            return {
                "message": "",
                "tool_call": {
                    "name": "get_catalogue_detail",
                    "arguments_json": json.dumps({"opportunity_id": reference["opportunity_id"]}),
                },
            }
        return {
            "message": "Read the retained dossier. Unsupported URL: https://example.invalid.",
            "tool_call": None,
        }


@pytest.mark.parametrize("selection", ["pinned", "foreign", "none", "ordinary"])
def test_contextual_saved_read_preserves_selection_and_binding(tmp_path, monkeypatch, selection):
    rt = runtime(tmp_path)
    opportunity = next(
        item
        for item in DiscoveryService(BrowserWorkspace(rt)).catalogue.values()
        if item.kind == "programme"
    )
    with client(rt) as c:
        pinned, fresh = create(c), create(c)
        _, job = enqueue(c, pinned)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        detail = shown(c, pinned, job)
        _, saved = control(
            c,
            pinned,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=detail["result_ref"],
        )
        application_id = saved.json()["data"]["application_id"]
        requested = str(uuid4()) if selection == "foreign" else application_id
        chat = pinned if selection in {"pinned", "foreign"} else fresh
        before = rt.preparation_tasks.context(chat)
        selected_before = view(c, chat)["selected_application_id"]
        selections = []
        select_application = rt.preparation_tasks.select_application

        def select(*args, **kwargs):
            selections.append(args[1])
            return select_application(*args, **kwargs)

        monkeypatch.setattr(rt.preparation_tasks, "select_application", select)

        class ReadScript:
            def complete(self, *, payload, **kwargs):
                last = payload["messages"][-1]
                if last["role"] == "human" and payload["catalogue_reference"]:
                    name, arguments = (
                        "get_catalogue_detail",
                        {"opportunity_id": str(opportunity.opportunity_id)},
                    )
                elif last["role"] == "human" or last.get("name") == "get_catalogue_detail":
                    name, arguments = "get_application", {"application_id": requested}
                else:
                    return {"message": "Read completed.", "tool_call": None}
                return {
                    "message": "",
                    "tool_call": {
                        "name": name,
                        "arguments_json": json.dumps(arguments),
                    },
                }

        rt.model = SubscriptionChatModel(client=ReadScript())
        fields = (
            {}
            if selection == "ordinary"
            else {"catalogue_reference": {"opportunity_id": str(opportunity.opportunity_id)}}
        )
        act(
            c,
            chat,
            "message",
            message="Compare this programme with my saved application.",
            **fields,
        )
        result = tool_result(rt.view(chat))
        if selection in {"pinned", "ordinary"}:
            assert result["ok"], result
            assert result["data"]["application_id"] == application_id
        else:
            assert result["error"]["code"] == "catalogue_reference_read_only"
        if selection == "ordinary":
            assert selections == [application_id]
            assert view(c, chat)["selected_application_id"] == application_id
        else:
            assert selections == []
            assert rt.preparation_tasks.context(chat) == before
            assert view(c, chat)["selected_application_id"] == selected_before


def test_context_reference_cites_current_record_and_preserves_pinned_application(tmp_path):
    rt = runtime(tmp_path)
    discovery = DiscoveryService(BrowserWorkspace(rt))
    record = next(
        item
        for item in discovery.catalogue.values()
        if (
            item.name == "MSc Advanced Computer Science"
            and item.target.institution == "The University of Manchester"
        )
    )
    other = next(
        item
        for item in discovery.catalogue.values()
        if (item.kind == "programme" and item.opportunity_id != record.opportunity_id)
    )
    script = GroundedScript()
    rt.model = SubscriptionChatModel(client=script)
    with client(rt) as c:
        fresh, pinned = create(c), create(c)
        # Save the shipped synthetic BSc and select it in a different conversation.
        _, job = enqueue(c, pinned)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        detail = shown(c, pinned, job)
        _, saved = control(
            c,
            pinned,
            detail,
            "save",
            workflow_revision=detail["workflow_revision"],
            result_ref=detail["result_ref"],
        )
        application_id = saved.json()["data"]["application_id"]

        for chat, selected in ((fresh, None), (pinned, application_id)):
            entry = {
                "opportunity_id": str(record.opportunity_id),
                "filters": {"country": "GB", "degree": "master", "intake": "2027"},
            }
            act(
                c,
                chat,
                "message",
                message="What are the requirements for this programme?",
                catalogue_reference=entry,
            )
            sent, final = script.calls[-2:]
            assert (
                sent["catalogue_reference"]["target"]["institution"]
                == "The University of Manchester"
            )
            assert sent["catalogue_reference"]["filters"] == entry["filters"]
            assert final["selected_application_id"] == selected
            projection = view(c, chat)
            assert projection["selected_application_id"] == selected
            citations = projection["messages"][-1]["citations"]
            assert {item["url"] for item in citations} == {
                str(item.url) for item in record.evidence
            }
            assert all(item["intake"] == record.target.intake for item in citations)
            assert all(item["provenance"] == "maintained" for item in citations)
            assert any("IELTS" in item["excerpt"] for item in citations)

        act(c, pinned, "message", message="Switching topics. What can I do next?")
        assert script.calls[-1]["catalogue_reference"] is None
        assert "citations" not in view(c, pinned)["messages"][-1]
        act(
            c,
            pinned,
            "message",
            message="Requirements for this other programme?",
            catalogue_reference={"opportunity_id": str(other.opportunity_id)},
        )
        assert {
            item["opportunity_id"] for item in view(c, pinned)["messages"][-1]["citations"]
        } == ({str(other.opportunity_id)})
        assert view(c, pinned)["selected_application_id"] == application_id


def test_fixture_citations_keep_provenance_and_context_blocks_mutations(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        _, job = enqueue(c, chat)
        assert ResearchJobs(tmp_path).run_once()["data"]["state"] == "completed"
        rt.model = Decisions(
            decision=lambda _: ("research_job", {"action": "show", "job_id": job["job_id"]})
        )
        act(c, chat, "message", message="Read the evidence in my research preview.")
        reply = view(c, chat)["messages"][-1]
        assert reply["research_job_id"] == job["job_id"]
        assert reply["citations"] and all(
            item["provenance"] == "fixture" for item in reply["citations"]
        )
        rt.model = Decisions(
            decision=lambda _: (
                "research_job",
                {"action": "cancel", "expected_attempt": 1, "job_id": job["job_id"]},
            )
        )
        opportunity = next(
            item
            for item in DiscoveryService(BrowserWorkspace(rt)).catalogue.values()
            if item.kind == "programme"
        )
        act(
            c,
            chat,
            "message",
            message="Does this programme match?",
            catalogue_reference={"opportunity_id": str(opportunity.opportunity_id)},
        )
        assert tool_result(rt.view(chat))["error"]["code"] == "catalogue_reference_read_only"
        assert shown(c, chat, job)["state"] == "completed"
        rt.model = FixtureChatModel()
        act(
            c,
            chat,
            "message",
            message="What does this programme require?",
            catalogue_reference={"opportunity_id": str(opportunity.opportunity_id)},
        )
        response = view(c, chat)["messages"][-1]
        from study_abroad.domain.academic_display import chinese_name

        assert chinese_name(opportunity.name) in response["text"]
        assert response["citations"]
        act(
            c,
            chat,
            "message",
            message="What does this programme require?",
            reply_language="en",
            catalogue_reference={"opportunity_id": str(opportunity.opportunity_id)},
        )
        response = view(c, chat)["messages"][-1]
        assert opportunity.name in response["text"]
        assert response["citations"]
