"""New uploads are bounded, one-use request data. Saved originals stay independent."""

import json
from collections.abc import Mapping
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from test_browser_workspace import client, create, payload, runtime, view
from test_file_review import (
    CANARY,
    DERIVED,
    QUESTION,
    docx,
    private_runtime,
    review,
    text_pdf,
    upload,
)

from study_abroad.api.temporary_review import MAX_HEADER, parse_question
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.infrastructure.documents import MAX_BYTES


def _ref() -> dict[str, str | int]:
    return {"document_id": str(uuid4()), "version": 1}


def _part(
    ref: Mapping[str, str | int], content: bytes, suffix: str = ".docx"
) -> dict[str, str | int]:
    return {"document_id": ref["document_id"], "size": len(content), "suffix": suffix}


def _body(question: Mapping[str, object], content: bytes) -> bytes:
    return json.dumps(question).encode() + b"\n" + content


def _post(c: TestClient, chat: str, body: bytes) -> Response:
    return c.post(
        f"/api/chats/{chat}/file-review",
        content=body,
        headers={"Content-Type": "application/octet-stream"},
    )


def _verify_no_copy(directory: Path) -> None:
    for path in directory.rglob("*"):
        if path.is_file():
            assert CANARY.encode() not in path.read_bytes(), path.name


def test_mixed_review_keeps_only_original_and_does_not_replay_bytes(tmp_path: Path) -> None:
    rt, provider = private_runtime(tmp_path)
    saved = docx("SYNTHETIC SAVED")
    original = upload(rt, saved)
    first, last = _ref(), _ref()
    content, pdf = docx(), text_pdf("SYNTHETIC THIRD")
    chat = rt.create(cloud_consent=True)["session_id"]
    with client(rt) as c:
        request = payload(
            c,
            chat,
            "message",
            message=QUESTION,
            reply_language="en",
            file_review=review(rt.route, [first, original, last]),
            attachments=[_part(last, pdf, ".pdf"), _part(first, content)],
        )
        body = _body(request, pdf + content)
        response = _post(c, chat, body)
        assert response.status_code == 200, response.text
        assert _post(c, chat, body).json() == response.json()
        changed = _post(c, chat, body.replace(CANARY.encode(), b"X" * len(CANARY)))
        assert changed.json()["error"]["code"] == "action_conflict"
        question, reply = view(c, chat)["messages"]
        assert question["file_review"] == review(
            rt.route, [{**first, "use_once": True}, original, {**last, "use_once": True}]
        )
        assert reply["text"] == DERIVED
        assert provider.private_payloads == [
            {
                "question": QUESTION,
                "documents": [
                    {"number": 1, "text": CANARY},
                    {"number": 2, "text": "SYNTHETIC SAVED"},
                    {"number": 3, "text": "SYNTHETIC THIRD\n\n"},
                ],
            }
        ]
        history = c.get(f"/api/chats/{chat}/file-reviews/{question['id']}").json()["data"]
        assert history["dependencies"]["originals"] == 1
        assert history["receipt"]["versions"] == [1, 1, 1]
        assert len(c.get("/api/documents").json()["data"]) == 1
        document, store = BrowserWorkspace(rt).local_document(UUID(original["document_id"]))
        assert store.read(document) == saved
        receipt = c.get(f"/api/chats/{chat}/actions/{request['action_id']}").json()["data"]
        assert receipt["result"] == response.json()
        assert CANARY not in str(receipt)
    _verify_no_copy(tmp_path)


@pytest.mark.parametrize(
    "outcome", ["provider_network_error", "session_stopped", "cloud_consent_required"]
)
def test_interrupted_or_unapproved_file_leaves_no_copy_or_retry(
    tmp_path: Path, outcome: str
) -> None:
    rt, provider = private_runtime(tmp_path)
    consent = outcome != "cloud_consent_required"
    chat = rt.create(cloud_consent=consent)["session_id"]
    if outcome == "session_stopped":
        provider.before_private = lambda: rt.stop_turn(chat)
    elif consent:
        provider.failure = outcome
    data, ref = docx(), _ref()
    with client(rt) as c:
        request = payload(
            c,
            chat,
            "message",
            message=QUESTION,
            file_review=review(rt.route, [ref]),
            attachments=[_part(ref, data)],
        )
        body = _body(request, data)
        result = _post(c, chat, body)
        assert result.json()["error"]["code"] == outcome
        assert _post(c, chat, body).json() == result.json()
        assert len(provider.private_payloads) == int(consent)
        assert c.get("/api/documents").json()["data"] == []
        assert rt.view(chat)["pending"] == []
        assert DERIVED not in json.dumps(rt.view(chat))
    _verify_no_copy(tmp_path)


def test_fixture_and_validation_require_exact_selection_and_complete_bytes(tmp_path: Path) -> None:
    rt = runtime(tmp_path)
    data, ref = docx(), _ref()
    part = _part(ref, data)
    approval = review(rt.route, [ref])
    with client(rt) as c:
        chat = create(c)
        request = payload(
            c, chat, "message", message=QUESTION, file_review=approval, attachments=[part]
        )
        valid = _body(request, data)
        _, parsed = parse_question(bytearray(valid))
        assert CANARY not in repr(parsed)
        assert "copies" not in parsed.model_dump()
        for change in (
            {"file_review": {**approval, "approved_once": False}},
            {"file_review": review(rt.route, [{**ref, "version": 2}])},
            {"file_review": review(rt.route, [_ref()])},
            {"attachments": []},
            {"attachments": [{**part, "size": MAX_BYTES + 1}]},
            {"attachments": [{**part, "suffix": ".png"}]},
            {"attachments": [{**part, "filename": CANARY}]},
            {"attachments": [part, part]},
            {"catalogue_reference": {}},
        ):
            result = _post(
                c, chat, _body({**request, **change}, data * len(change.get("attachments", [part])))
            )
            assert result.json()["error"]["code"] == "invalid_request"
            assert CANARY not in result.text
        for malformed in (valid[:-1], valid + b"X", b" " * MAX_HEADER + valid, data):
            assert _post(c, chat, malformed).json()["error"]["code"] == "invalid_request"
        stale = _body({**request, "action_id": str(uuid4()), "expected_context": "0" * 64}, data)
        assert _post(c, chat, stale).json()["error"]["code"] == "context_conflict"
        assert view(c, chat)["messages"] == []
        assert _post(c, chat, valid).status_code == 200
        assert view(c, chat)["messages"][0]["file_review"]["documents"] == [
            {**ref, "use_once": True}
        ]
        assert c.get("/api/documents").json()["data"] == []
    _verify_no_copy(tmp_path)
