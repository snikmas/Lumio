"""Real SQLite/HTTP acceptance for the browser adapter with synthetic fixture data."""

import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import ToolMessage
from uvicorn import Config

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel
from study_abroad.api.browser import create_browser_app
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.domain.workflow import Document, Submission
from study_abroad.infrastructure.browser_actions import BrowserActions
from study_abroad.infrastructure.tracing import LangSmithTracing

FIXTURES = Path(__file__).parent / "fixtures/programmes"
TARGET = json.loads((FIXTURES / "manchester.json").read_text())["target"]
ORIGIN = "http://127.0.0.1:3000"


def runtime(path):
    return create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)


def client(rt):
    app = create_browser_app(rt, origins={ORIGIN})
    c = TestClient(app, base_url="http://127.0.0.1:8769")
    data = c.get("/api/bootstrap").json()["data"]
    c.headers.update({"Origin": ORIGIN, "X-CSRF-Token": data["csrf"]})
    return c


def create(c):
    response = c.post("/api/chats", json={"action_id": str(uuid4())})
    assert response.status_code == 200, response.text
    return response.json()["data"]["session_id"]


def view(c, chat):
    response = c.get(f"/api/chats/{chat}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def consent_payload(c, chat):
    current = view(c, chat)
    return {
        "granted": True,
        "action_id": str(uuid4()),
        "expected_route": current["route"],
        "expected_consent_revision": current["consent_revision"],
        "expected_context": current["context_revision"],
    }


def grant_consent(c, chat):
    response = c.put(f"/api/chats/{chat}/consent", json=consent_payload(c, chat))
    assert response.status_code == 200, response.text
    return response.json()["data"]


def payload(c, chat, operation, **fields):
    return {
        "action_id": str(uuid4()),
        "expected_context": view(c, chat)["context_revision"],
        "operation": operation,
        **fields,
    }


def act(c, chat, operation, **fields):
    body = payload(c, chat, operation, **fields)
    response = c.post(f"/api/chats/{chat}/actions", json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_browser_message_exports_completed_graph_steps_without_chat_content(tmp_path):
    sink = Mock()
    rt = create_chat_runtime(
        workspace=tmp_path,
        provider="fixture",
        fixtures=FIXTURES,
        tracing=LangSmithTracing(sink, "synthetic-browser"),
    )
    with client(rt) as c:
        identifier = create(c)
        message = f"inspect {TARGET['candidate_url']} --provisional"
        body = payload(c, identifier, "message", message=message)
        for _ in range(2):
            result = c.post(f"/api/chats/{identifier}/actions", json=body)
            assert result.status_code == 200, result.text
    sink.batch_ingest_runs.assert_called_once()
    runs = sink.batch_ingest_runs.call_args.kwargs["create"]
    assert runs[0]["name"] == "chat.turn"
    assert {"model", "agent.decision", "tools", "inspect_programme"} <= {
        run["name"] for run in runs
    }
    assert all(run["trace_id"] == runs[0]["id"] and run["end_time"] for run in runs)
    assert all(run["inputs"] == {} for run in runs)
    assert TARGET["candidate_url"] not in json.dumps(runs, default=str)


def inspect(c, chat, intake=True):
    request = {"source_url": TARGET["candidate_url"]}
    if intake:
        request["intake"] = TARGET["intake"]
    return act(c, chat, "preparation", preparation_operation="start", arguments=request)


def save_payload(c, chat):
    task = view(c, chat)["workflow_summary"]
    return payload(
        c,
        chat,
        "preparation",
        preparation_operation="save",
        arguments={
            "workflow_id": task["workflow_id"],
            "workflow_revision": task["workflow_revision"],
        },
    )


def test_chat_summaries_use_saved_application_ids_after_restart(tmp_path):
    with client(runtime(tmp_path)) as c:
        chat = create(c)
        duplicate_title = create(c)
        general = create(c)
        inspect(c, chat)
        response = c.post(f"/api/chats/{chat}/actions", json=save_payload(c, chat))
        application_id = response.json()["data"]["result"]["data"]["application_id"]
        act(c, duplicate_title, "select", application_id=application_id)

    with client(runtime(tmp_path)) as c:
        rows = {row["session_id"]: row for row in c.get("/api/chats").json()["data"]}
        assert rows[chat]["title"] == rows[duplicate_title]["title"]
        assert rows[chat]["selected_application_id"] == application_id
        assert rows[duplicate_title]["selected_application_id"] == application_id
        assert rows[general]["selected_application_id"] is None
        assert "messages" not in rows[chat]
        scoped = c.get("/api/chats", params={"application_id": application_id}).json()["data"]
        assert {row["session_id"] for row in scoped} == {chat, duplicate_title}
        assert c.get("/api/chats", params={"application_id": str(uuid4())}).json()["data"] == []


def test_full_journey_save_upload_attach_restart_and_replay(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        assert c.get("/api/applications").json()["data"] == []
        chat = create(c)
        result = inspect(c, chat)
        assert result["result"]["kind"] == "preview"
        body = save_payload(c, chat)
        saved = c.post(f"/api/chats/{chat}/actions", json=body).json()
        application = saved["data"]["result"]["data"]["application_id"]
        assert c.post(f"/api/chats/{chat}/actions", json=body).json() == saved
        assert len(c.get("/api/applications").json()["data"]) == 1
        assert view(c, chat)["selected_application_id"] == application
        headers = {
            "X-Action-ID": str(uuid4()),
            "X-Document-Name": "synthetic.pdf",
            "X-Document-Kind": "transcript",
            "Content-Type": "application/octet-stream",
        }
        content = b"%PDF-1.7 synthetic document for plumbing acceptance only"
        uploaded = c.post("/api/documents", content=content, headers=headers).json()
        assert uploaded["ok"], uploaded
        assert c.post("/api/documents", content=content, headers=headers).json() == uploaded
        document = uploaded["data"]["document_id"]
        assert "relative_path" not in uploaded["data"] and "sha256" not in uploaded["data"]
        assert c.get(f"/api/documents/{document}/download").content == content
        before = c.get(f"/api/applications/{application}").json()["data"]
        attach = payload(
            c,
            chat,
            "attach",
            arguments={
                "application_id": application,
                "document_id": document,
                "expected_application_version": before["application"]["version"],
            },
        )
        response = c.post(f"/api/chats/{chat}/actions", json=attach).json()
        assert response["data"]["result"]["ok"], response
        assert c.post(f"/api/chats/{chat}/actions", json=attach).json() == response
        after = c.get(f"/api/applications/{application}").json()["data"]
        assert after["documents"][0]["document_id"] == document
        assert after["application"]["version"] == before["application"]["version"] + 1
        # Another tab tries the obsolete displayed version with a fresh action ID.
        attach["action_id"] = str(uuid4())
        stale = c.post(f"/api/chats/{chat}/actions", json=attach).json()
        assert not stale["data"]["result"]["ok"]
        assert stale["data"]["result"]["error"]["code"] == "application_conflict"
        act(c, chat, "message", message="status")
        assert view(c, chat)["messages"]
        second = create(c)
        assert view(c, second)["selected_application_id"] is None
        assert view(c, second)["messages"] == []
    with client(runtime(tmp_path)) as reopened:
        detail = reopened.get(f"/api/applications/{application}").json()["data"]
        assert detail == after
        assert reopened.get(f"/api/documents/{document}/download").content == content
        assert view(reopened, chat)["selected_application_id"] == application
        assert view(reopened, chat)["messages"]


def test_clarification_and_exact_question_revision(tmp_path):
    with client(runtime(tmp_path)) as c:
        chat = create(c)
        inspect(c, chat, intake=False)
        task = view(c, chat)["workflow_summary"]
        assert task["pending_clarification"]
        result = act(
            c,
            chat,
            "preparation",
            preparation_operation="answer",
            arguments={
                "workflow_id": task["workflow_id"],
                "workflow_revision": task["workflow_revision"],
                "question_revision": task["pending_clarification"]["question_revision"],
                "answer": TARGET["intake"],
            },
        )
        assert result["result"]["kind"] == "preview"


def test_message_replay_and_stale_context_do_not_dispatch(tmp_path):
    with client(runtime(tmp_path)) as c:
        chat = create(c)
        body = payload(c, chat, "message", message="list")
        first = c.post(f"/api/chats/{chat}/actions", json=body)
        assert first.status_code == 200
        count = len(view(c, chat)["messages"])
        assert c.post(f"/api/chats/{chat}/actions", json=body).json() == first.json()
        assert len(view(c, chat)["messages"]) == count
        body["action_id"] = str(uuid4())
        stale = c.post(f"/api/chats/{chat}/actions", json=body)
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "context_conflict"
        assert len(view(c, chat)["messages"]) == count


def test_consent_can_be_revoked_while_a_model_request_is_running(tmp_path):
    entered, release = threading.Event(), threading.Event()

    class BlockingModel(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            result = super()._generate(*args, **kwargs)
            entered.set()
            assert release.wait(10)
            return result

    rt = runtime(tmp_path)
    # Exercise cloud policy using an in-process fake, without a provider call.
    rt.route = "synthetic-cloud"
    rt.model = BlockingModel()
    with client(rt) as c, ThreadPoolExecutor() as pool:
        chat = create(c)
        path = f"/api/chats/{chat}"
        grant_consent(c, chat)
        body = payload(c, chat, "message", message="list")
        future = pool.submit(c.post, f"{path}/actions", json=body)
        try:
            assert entered.wait(10)
            assert c.put(f"{path}/consent", json={"granted": False}).status_code == 200
        finally:
            release.set()
        result = future.result(timeout=10)
        assert result.json()["error"]["code"] == "cloud_consent_required"
        saved = view(c, chat)
        assert not saved["cloud_consent"]
        assert not any(item["role"] == "tool" for item in saved["messages"])


def test_foreign_origin_host_csrf_and_restart_cookie(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        for headers in (
            {"Origin": "https://foreign.example"},
            {"Host": "evil.example"},
            {"Sec-Fetch-Site": "cross-site"},
            {"X-Forwarded-Host": "evil.example"},
            {"X-Forwarded-Host": "127.0.0.1:3000, evil.example"},
        ):
            assert c.get("/api/bootstrap", headers=headers).status_code == 403
        assert (
            c.post(
                "/api/chats", json={"action_id": str(uuid4())}, headers={"X-CSRF-Token": "wrong"}
            ).status_code
            == 403
        )
        old_cookies = c.cookies
    with TestClient(
        create_browser_app(rt, origins={ORIGIN}), base_url="http://127.0.0.1:8769"
    ) as new:
        new.cookies.update(old_cookies)
        assert new.get("/api/applications").status_code == 401


@pytest.mark.parametrize(
    "name,content",
    [
        ("../private.pdf", b"x"),
        ("a.exe", b"x"),
        ("empty.pdf", b""),
        ("big.pdf", b"x" * (20 * 1024 * 1024 + 1)),
    ],
)
def test_upload_limits_and_paths(tmp_path, name, content):
    with client(runtime(tmp_path)) as c:
        result = c.post(
            "/api/documents",
            content=content,
            headers={"X-Action-ID": str(uuid4()), "X-Document-Name": name},
        )
        assert result.status_code in {409, 413}
        assert c.get("/api/documents").json()["data"] == []


def test_action_intent_survives_crash_without_repeating_dispatch(tmp_path):
    actions = BrowserActions(tmp_path)
    action = str(uuid4())
    calls = []

    def interrupted():
        calls.append(1)
        raise RuntimeError("synthetic process crash after intent")

    with pytest.raises(RuntimeError):
        actions.perform(action, "chat", "message", {"message": "test"}, interrupted)
    with pytest.raises(ChatError, match="interrupted"):
        BrowserActions(tmp_path).perform(
            action, "chat", "message", {"message": "test"}, interrupted
        )
    assert len(calls) == 1


class FailAfterSave(FixtureChatModel):
    def _generate(self, messages, **kwargs):
        if isinstance(messages[-1], ToolMessage) and messages[-1].name == "save_application":
            raise ChatError(
                "synthetic_model_failure", "Synthetic failure after the saved tool result."
            )
        return super()._generate(messages, **kwargs)


def test_agent_post_tool_failure_preserves_saved_application(tmp_path):
    rt = runtime(tmp_path)
    rt.model = FailAfterSave()
    with client(rt) as c:
        chat = create(c)
        inspect(c, chat)
        body = payload(c, chat, "message", message="save")
        response = c.post(f"/api/chats/{chat}/actions", json=body)
        # Existing graph may recover a failed final reply; either way the exact
        # committed application and tool result must remain visible and durable.
        assert response.status_code in {200, 409}
        apps = c.get("/api/applications").json()["data"]
        assert len(apps) == 1
        assert any(m.get("name") == "save_application" for m in view(c, chat)["messages"])
        c.post(f"/api/chats/{chat}/actions", json=body)
        assert len(c.get("/api/applications").json()["data"]) == 1


def test_explicit_stop_recovers_abandoned_request_without_replay(tmp_path):
    rt = runtime(tmp_path)
    with client(rt) as c:
        chat = create(c)
        action = str(uuid4())
        journal = BrowserActions(tmp_path)

        def crash():
            raise RuntimeError("synthetic process exit")

        with pytest.raises(RuntimeError):
            journal.perform(action, chat, "message", {"message": "old"}, crash)
        assert any(a["state"] == "pending" for a in view(c, chat)["actions"])
        assert c.post(f"/api/chats/{chat}/stop", json={}).status_code == 200
        assert all(a["state"] != "pending" for a in view(c, chat)["actions"])
        replay = journal.perform(action, chat, "message", {"message": "old"}, crash)
        assert not replay["ok"] and replay["error"]["code"] == "outcome_unknown"
        act(c, chat, "message", message="list")


def test_stop_recovery_does_not_settle_an_owned_request(tmp_path):
    journal = BrowserActions(tmp_path)
    started, release = threading.Event(), threading.Event()
    action = str(uuid4())

    def work():
        started.set()
        assert release.wait(5)
        return {"ok": True}

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(journal.perform, action, "chat", "test", {}, work)
        try:
            assert started.wait(5)
            journal.interrupt_abandoned("chat")
            assert journal.list("chat")[0]["state"] == "pending"
            with pytest.raises(ChatError, match="executing"):
                journal.perform(action, "chat", "test", {}, work)
        finally:
            release.set()
        assert future.result()["ok"]
    assert journal.list("chat")[0]["state"] == "done"


def test_home_journey_records_real_lifecycle_without_treating_a_report_as_receipt(tmp_path, draft):
    rt = runtime(tmp_path)
    app = create_browser_app(rt, origins={ORIGIN})

    @asynccontextmanager
    async def browser(browser_app):
        transport = httpx.ASGITransport(app=browser_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8769") as c:
            bootstrap = await c.get("/api/bootstrap")
            assert bootstrap.status_code == 200
            c.headers.update({"Origin": ORIGIN, "X-CSRF-Token": bootstrap.json()["data"]["csrf"]})
            yield c

    async def check():
        async with browser(app) as c:
            assert (await c.get("/api/home/journey")).json()["data"] == []
            with BrowserWorkspace(rt).workflow(initialize=True) as service:
                identifier = service.save_application(draft)
            path = f"/api/applications/{identifier}/lifecycle"

            async def journey(c):
                (row,) = (await c.get("/api/home/journey")).json()["data"]
                return row

            def payload(operation, value):
                return {
                    "action_id": str(uuid4()),
                    "expected_version": current["version"],
                    "operation": operation,
                    "value": value,
                }

            async def update(c, operation, value):
                response = await c.put(path, json=payload(operation, value))
                assert response.status_code == 200, response.text
                return response.json()["data"]

            initial = current = await journey(c)
            assert initial["stage"] == "prepare"
            assert initial["submission"] is None
            for operation, value in [
                ("applicant_reported", "true"),
                ("institution_acknowledged", "  "),
                ("follow_up", "20261203"),
            ]:
                assert (await c.put(path, json=payload(operation, value))).status_code == 422
            assert (await c.put(path, json=payload("follow_up", "2099-12-03"))).status_code == 409

            report = payload("applicant_reported", True)
            response = await c.put(path, json=report)
            updated = current = response.json()["data"]
            assert updated["version"] == initial["version"] + 1
            assert updated["stage"] == "waiting"
            assert updated["submission"]["state"] == "applicant_reported"
            assert updated["submission"]["receipt"] is None
            assert updated["applicant_reported"] is True

            stale = {**report, "action_id": str(uuid4()), "value": False}
            assert (await c.put(path, json=stale)).status_code == 409
            altered_replay = await c.put(path, json={**report, "value": False})
            assert altered_replay.json()["error"]["code"] == "action_conflict"

            receipt = "University admissions portal receipt TEST-123"
            acknowledged = current = await update(c, "institution_acknowledged", receipt)
            assert acknowledged["submission"]["state"] == "institution_acknowledged"
            assert acknowledged["submission"]["receipt"] == receipt
            assert acknowledged["applicant_reported"] is True
            assert (await c.put(path, json=report)).json()["data"] == updated
            assert await journey(c) == acknowledged

            current = await update(c, "follow_up", "2000-12-03")
            assert [task["kind"] for task in current["tasks"]] == ["follow_up"]
            current = await update(c, "follow_up", "2099-12-03")
            assert current["follow_up_at"] == "2099-12-03"
            assert not current["tasks"]
            result = current = await update(c, "result", "Conditional offer received")
            assert result["stage"] == "result"
            assert result["closed"] is True
            assert result["result"]["text"] == "Conditional offer received"
            assert not result["tasks"]

        restarted = create_browser_app(runtime(tmp_path), origins={ORIGIN})
        async with browser(restarted) as c:
            assert await journey(c) == result
            detail = await c.get(f"/api/applications/{identifier}")
            assert detail.json()["data"]["journey"] == result
            current = await update(c, "result", None)
            assert current["stage"] == "waiting"
            assert current["closed"] is False
            current = await update(c, "institution_acknowledged", None)
            assert current["submission"]["state"] == "applicant_reported"
            assert current["follow_up_at"] == "2099-12-03"
            current = await update(c, "follow_up", None)
            cleared = await update(c, "applicant_reported", False)
            assert cleared["stage"] == initial["stage"]
            assert cleared["submission"] is None
            assert cleared["follow_up_at"] is None

    asyncio.run(asyncio.wait_for(check(), timeout=15), loop_factory=Config(app).get_loop_factory())


def test_home_journey_counts_confirmed_requirements_and_keeps_fixture_receipts_separate(
    tmp_path, draft
):
    rt = runtime(tmp_path)
    workspace = BrowserWorkspace(rt)
    for evidence in draft.evidence:
        evidence.checked_at = datetime.now(UTC) - timedelta(hours=1)
    first, second = draft.requirements
    first.fulfilment = "fact"
    second.fulfilment = "document"
    second.document_kind = "transcript"
    draft.requirements_complete = True
    with workspace.workflow(initialize=True) as service:
        identifier = service.save_application(draft)
        service.confirm_applicant_facts(
            identifier,
            {
                "facts": [
                    {
                        "key": "prior_qualification",
                        "value": "Synthetic BSc",
                        "applicant_confirmed": True,
                    }
                ],
                "requirements": [
                    {
                        "requirement_id": first.requirement_id,
                        "fact_keys": ["prior_qualification"],
                        "applicant_confirmed_suitable": True,
                    }
                ],
            },
        )

        (row,) = workspace.home_journey()
        assert row["stage"] == "prepare"
        assert [item["complete"] for item in row["requirements"]] == [True, False]
        assert [item["requirement_id"] for item in row["tasks"]] == [str(second.requirement_id)]

        upload = workspace.register_upload(
            str(uuid4()), b"%PDF-1.7 synthetic original", "transcript.pdf", "transcript"
        )
        document_id = upload["data"]["document_id"]
        app = service.get_application(identifier)
        service.attach_document(identifier, document_id, expected_version=app.version)
        service.confirm_applicant_facts(
            identifier,
            {
                "requirements": [
                    {
                        "requirement_id": second.requirement_id,
                        "document_ids": [document_id],
                        "applicant_confirmed_suitable": True,
                    }
                ],
            },
        )

        (row,) = workspace.home_journey()
        assert row["stage"] == "submit"
        assert all(item["complete"] for item in row["requirements"])
        assert [item["kind"] for item in row["tasks"]] == ["submission_review"]

        with service.records.transaction(write=False) as tx:
            document = tx.get("document", UUID(document_id), Document)
        original = service.documents.path_for(document)
        content = original.read_bytes()
        original.write_bytes(content.replace(b"synthetic", b"simulated"))
        (changed,) = workspace.home_journey()
        assert changed["stage"] == "prepare"
        assert [item["complete"] for item in changed["requirements"]] == [True, False]
        assert [item["requirement_id"] for item in changed["tasks"]] == [str(second.requirement_id)]
        assert "saved checksum" in " ".join(service.get_application_status(identifier).blockers)
        original.write_bytes(content)

        fixture = Submission(
            application_id=identifier,
            package_id=uuid4(),
            approval_id=uuid4(),
            application_version=row["version"],
            created_at=datetime.now(UTC),
            state="simulated_success",
            receipt="synthetic receipt",
            detail="fixture only",
        )
        with service.records.transaction() as tx:
            tx.put("submission", fixture.submission_id, fixture, identifier)

        (row,) = workspace.home_journey()
        assert row["stage"] == "submit"
        assert row["submission"]["state"] == "simulated_success"
        assert row["applicant_reported"] is False
        assert row["tasks"] == []
