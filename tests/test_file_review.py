"""Synthetic, offline acceptance of one-question private file processing."""

import json
from io import BytesIO
from unittest.mock import Mock
from uuid import UUID, uuid4
from zipfile import ZipFile

import pytest
from pydantic import ValidationError
from test_browser_workspace import client, create, payload, runtime, view
from test_codex_subscription import fake_cli as _fake_cli

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.file_review import FileReview, extract_review_text
from study_abroad.infrastructure.local_activity import observe_activity
from study_abroad.infrastructure.providers.codex_subscription import (
    CodexSubscriptionClient,
    SubscriptionError,
)
from study_abroad.infrastructure.tracing import LangSmithTracing

CANARY = "SYNTHETIC-PRIVATE-DOCUMENT-TEXT-987"
DERIVED = "SYNTHETIC-PRIVATE-REVIEW-ANSWER-654"
QUESTION = "SYNTHETIC-PRIVATE-QUESTION-321"
fake_cli = _fake_cli


def docx(text=CANARY):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>",
        )
    return buffer.getvalue()


def upload(rt, content=None, filename="private-name.docx"):
    saved = BrowserWorkspace(rt).register_upload(
        str(uuid4()), docx() if content is None else content, filename, "other"
    )
    assert saved["ok"], saved
    return {"document_id": saved["data"]["document_id"], "version": 1}


def review(route, documents):
    return {"documents": documents, "route": route, "approved_once": True}


@pytest.mark.parametrize(
    "changes",
    [
        {"approved_once": 1},
        {"approved_once": False},
        {"approved_once": "true"},
        {"documents": []},
        {"documents": [{"document_id": str(uuid4()), "version": True}]},
        {"documents": [{"document_id": str(uuid4()), "version": "1"}]},
        {"extra": True},
    ],
)
def test_review_consent_is_strict(changes):
    value = review("fixture", [{"document_id": str(uuid4()), "version": 1}])
    value.update(changes)
    with pytest.raises(ValidationError):
        FileReview.model_validate(value)


def test_local_extraction_never_claims_ocr_or_silently_truncates():
    assert extract_review_text(docx(), ".docx") == CANARY
    for content, suffix in [
        (b"pixels", ".png"),
        (docx("x" * 40_001), ".docx"),
        (b"%PDF-1.7 invalid", ".pdf"),
    ]:
        with pytest.raises(ChatError) as error:
            extract_review_text(content, suffix)
        assert error.value.code == "file_review_unsupported"


def test_browser_file_question_replay_refs_and_fixture_honesty(tmp_path):
    rt = runtime(tmp_path)
    reference = upload(rt)
    with client(rt) as c:
        identifier = create(c)
        body = payload(
            c,
            identifier,
            "message",
            message="Review this statement.",
            reply_language="en",
            file_review=review(rt.route, [reference]),
        )
        first = c.post(f"/api/chats/{identifier}/actions", json=body)
        assert first.status_code == 200, first.text
        assert first.json()["ok"], first.text
        assert c.post(f"/api/chats/{identifier}/actions", json=body).json() == first.json()
        saved = view(c, identifier)
        assert len(saved["messages"]) == 2
        assert saved["messages"][0]["file_review"] == body["file_review"]
        assert "has not evaluated" in saved["messages"][-1]["text"]
        assert CANARY not in json.dumps(saved)
        assert "private-name" not in json.dumps(saved)
        assert saved["pending"] == []
        assert saved["actions"][-1]["state"] == "done"
    assert len(runtime(tmp_path).view(identifier)["messages"]) == 2


def test_only_messages_accept_files_and_invalid_files_preserve_history(tmp_path):
    rt = runtime(tmp_path)
    reference = upload(rt)
    with client(rt) as c:
        identifier = create(c)
        request = payload(c, identifier, "continue", file_review=review(rt.route, [reference]))
        result = c.post(f"/api/chats/{identifier}/actions", json=request)
        assert result.json()["error"]["code"] == "invalid_request"
        for documents in [[reference, reference], [reference] * 4]:
            request = payload(
                c,
                identifier,
                "message",
                message="Question",
                file_review=review(rt.route, documents),
            )
            assert c.post(f"/api/chats/{identifier}/actions", json=request).status_code == 422
        assert view(c, identifier)["messages"] == []


@pytest.mark.parametrize("failure", ["route", "version", "checksum", "context", "stop"])
def test_approval_conflicts_fail_before_dispatch(tmp_path, failure):
    rt = runtime(tmp_path)
    reference = upload(rt)
    identifier = rt.create()["session_id"]
    context = rt.view(identifier)["context_revision"]
    approval = review(rt.route, [reference])
    expected = {
        "route": "context_conflict",
        "version": "document_conflict",
        "checksum": "document_conflict",
        "context": "context_conflict",
        "stop": "session_stopped",
    }[failure]
    if failure == "route":
        approval["route"] = "other-route"
    elif failure == "version":
        reference["version"] = 2
    elif failure == "checksum":
        document, store = BrowserWorkspace(rt).local_document(UUID(reference["document_id"]))
        store.path_for(document).write_bytes(b"changed")
    elif failure == "context":
        context = "0" * 64
    elif failure == "stop":
        rt.store.request_stop(identifier, route=rt.route, policy=rt.policy, foreground=True)
        context = rt.view(identifier)["context_revision"]
    with pytest.raises((ChatError, ValueError)) as error:
        rt.send(identifier, "Question", expected_context=context, file_review=approval)
    if expected != "invalid":
        assert error.value.code == expected
    assert rt.view(identifier)["messages"] == []


class PrivateClient(CodexSubscriptionClient):
    def __init__(self):
        super().__init__(context_scope="chat")
        self.private_payloads = []
        self.regular_payloads = []
        self.before_private = lambda: None
        self.failure = None

    def complete_private(self, *, system_prompt, payload, schema):
        self.before_private()
        self.private_payloads.append(payload)
        if self.failure:
            raise SubscriptionError(self.failure, "Synthetic provider unavailable.")
        return {"message": DERIVED}

    def complete(self, *, system_prompt, payload, schema, web_search=False):
        self.regular_payloads.append(payload)
        return {
            "message": "Ordinary subsequent reply",
            "tool_call": None,
            "conversation_title": None,
        }


def private_runtime(tmp_path):
    rt = runtime(tmp_path)
    provider = PrivateClient()
    rt.route = provider.route
    rt.model = SubscriptionChatModel(client=provider)
    return rt, provider


def test_private_once_has_no_trace_or_successive_prompt_leak(tmp_path):
    rt, provider = private_runtime(tmp_path)
    reference = upload(rt)
    sink = Mock()
    rt.tracing = LangSmithTracing(sink, "synthetic", capture_content=True)
    identifier = rt.create(cloud_consent=True)["session_id"]
    answer = rt.send(
        identifier,
        QUESTION,
        expected_context=rt.view(identifier)["context_revision"],
        reply_language="en",
        file_review=review(rt.route, [reference]),
    )
    assert answer["messages"][-1]["data"]["content"] == DERIVED
    assert BrowserWorkspace(rt).chat_view(identifier)["messages"][0]["file_review_reply_retained"]
    sink.batch_ingest_runs.assert_not_called()
    assert provider.private_payloads == [
        {"question": QUESTION, "documents": [{"number": 1, "text": CANARY}]}
    ]
    rt.send(identifier, "Next ordinary question")
    assert len(provider.private_payloads) == 1
    assert CANARY not in json.dumps(provider.regular_payloads)
    assert DERIVED not in json.dumps(provider.regular_payloads)
    assert QUESTION not in json.dumps(provider.regular_payloads)
    assert reference["document_id"] not in json.dumps(provider.regular_payloads)
    assert DERIVED not in str(sink.batch_ingest_runs.call_args)
    assert QUESTION not in str(sink.batch_ingest_runs.call_args)
    assert reference["document_id"] not in str(sink.batch_ingest_runs.call_args)
    assert CANARY not in rt.store.checkpoints.read_bytes().decode("latin1")


def test_revoke_after_extract_prevents_private_dispatch(tmp_path, monkeypatch):
    from study_abroad.application import sessions_file_review

    rt, provider = private_runtime(tmp_path)
    reference = upload(rt)
    identifier = rt.create(cloud_consent=True)["session_id"]
    original = sessions_file_review.extract_review_text

    def extract_and_revoke(content, suffix):
        result = original(content, suffix)
        rt.consent(identifier, granted=False)
        return result

    monkeypatch.setattr(sessions_file_review, "extract_review_text", extract_and_revoke)
    with pytest.raises(ChatError) as error:
        rt.send(
            identifier,
            "Question",
            expected_context=rt.view(identifier)["context_revision"],
            file_review=review(rt.route, [reference]),
        )
    assert error.value.code == "cloud_consent_required"
    assert provider.private_payloads == []
    assert rt.view(identifier)["messages"] == []


def test_private_transport_is_one_host_invocation_without_summary_exports(fake_cli):
    settings, calls, _ = fake_cli
    settings["content"] = b'{"message":"Synthetic reply"}'
    notices = []
    with observe_activity(notices.append, summaries=True):
        result = CodexSubscriptionClient(context_scope="chat").complete_private(
            system_prompt="One question only",
            payload={"text": CANARY},
            schema={
                "type": "object",
                "properties": {"message": {"type": "string"}},
                "required": ["message"],
                "additionalProperties": False,
            },
        )
    assert result == {"message": "Synthetic reply"}
    assert len(calls) == 2
    argv = calls[-1]["argv"]
    assert 'model_reasoning_summary="none"' in argv
    assert 'web_search="disabled"' in argv
    assert 'history.persistence="none"' in argv
    assert notices == []
    assert CANARY.encode() in calls[-1]["prompt"]


def test_failed_private_call_is_not_retried_by_receipt_or_continue(tmp_path):
    rt, provider = private_runtime(tmp_path)
    reference = upload(rt)
    identifier = rt.create(cloud_consent=True)["session_id"]
    provider.failure = "provider_network_error"
    workspace = BrowserWorkspace(rt)
    body = {
        "expected_context": rt.view(identifier)["context_revision"],
        "message": "Question",
        "file_review": review(rt.route, [reference]),
    }
    action_id = str(uuid4())
    results = [
        workspace.mutate(
            action_id,
            identifier,
            "message",
            body,
            lambda: workspace.chat_action(identifier, "message", body),
        )
        for _ in range(2)
    ]
    assert results[0] == results[1]
    assert results[0]["error"]["code"] == "provider_network_error"
    assert len(provider.private_payloads) == 1
    with pytest.raises(ChatError) as error:
        rt.continue_pending(identifier)
    assert error.value.code == "no_pending_turn"
    assert len(provider.private_payloads) == 1
    assert CANARY not in rt.store.checkpoints.read_bytes().decode("latin1")
    rt.stop(identifier)
    messages = workspace.chat_view(identifier)["messages"]
    assert messages[-1]["role"] == "ai"
    assert messages[0]["file_review"] == body["file_review"]
    assert not messages[0].get("file_review_reply_retained")


def text_pdf(text):
    stream = f"BT /F1 12 Tf 20 50 Td ({text}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 200] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream",
    ]
    output = BytesIO(b"%PDF-1.4\n")
    output.seek(0, 2)
    offsets = []
    for index, entry in enumerate(objects, start=1):
        offsets.append(output.tell())
        output.write(f"{index} 0 obj\n".encode() + entry + b"\nendobj\n")
    xref = output.tell()
    output.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        output.write(f"{offset:010d} 00000 n \n".encode())
    output.write(
        f"trailer\n<< /Root 1 0 R /Size {len(objects) + 1} >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    return output.getvalue()


def test_confined_pdf_extraction_and_no_text_rejection():
    assert extract_review_text(text_pdf(CANARY), ".pdf").strip() == CANARY
    with pytest.raises(ChatError) as error:
        extract_review_text(text_pdf(""), ".pdf")
    assert error.value.code == "file_review_unsupported"


def test_stop_during_private_call_discards_reply_and_settles_turn(tmp_path):
    rt, provider = private_runtime(tmp_path)
    reference = upload(rt)
    identifier = rt.create(cloud_consent=True)["session_id"]
    provider.before_private = lambda: rt.stop_turn(identifier)
    with pytest.raises(ChatError) as error:
        rt.send(
            identifier,
            QUESTION,
            expected_context=rt.view(identifier)["context_revision"],
            file_review=review(rt.route, [reference]),
        )
    assert error.value.code == "session_stopped"
    saved = rt.view(identifier)
    assert saved["status"] == "stopped"
    assert saved["pending"] == []
    assert len(saved["messages"]) == 1
    assert DERIVED not in json.dumps(saved)
    assert len(provider.private_payloads) == 1


def test_programming_errors_in_passive_parser_are_not_hidden(monkeypatch):
    from study_abroad.application import file_review

    def broken_parser(content):
        raise RuntimeError("Synthetic programming failure")

    monkeypatch.setattr(file_review, "_read_docx", broken_parser)
    with pytest.raises(RuntimeError, match="Synthetic programming failure"):
        extract_review_text(docx(), ".docx")
