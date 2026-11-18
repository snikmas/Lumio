"""Synthetic browser API checks for chat consent and local document handling."""

import hashlib
import json
import socket
from base64 import b64decode, b64encode
from uuid import uuid4

import httpx
import pytest
from fixtures.synthetic_linked_docx import LINKED_IMAGE, PRIVATE_DOCUMENT_TEXT, synthetic_docx
from test_browser_workspace import client, grant_consent, payload, view

from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.chat_runtime import create_chat_runtime

PRIVATE_FILENAME = "synthetic-original-canary.docx"
PRIVATE_EDUCATION = "SYNTHETIC_LOCAL_EDUCATION_CANARY"
UNREQUESTED_PREFERENCE = "SYNTHETIC_UNREQUESTED_PREFERENCE_CANARY"
DENIED_MESSAGE = "SYNTHETIC_DENIED_MESSAGE_CANARY"
APPROVED_MESSAGE = "Read my confirmed study budget."
BUDGET = {"amount": "31234", "currency": "GBP", "period": "year"}
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
SYNTHETIC_PNG = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNImrgPK2IYWhIANT5sQYI9XKAAAAAASUVORK5CYII="
)


@pytest.fixture
def offline_runtime(tmp_path, draft, blocked_network):
    sources = tmp_path / "offline-sources"
    sources.mkdir()
    (sources / "synthetic-programme.json").write_text(draft.model_dump_json(), encoding="utf-8")
    return create_chat_runtime(
        workspace=tmp_path / "workspace", provider="fixture", fixtures=sources
    )


@pytest.fixture
def blocked_network(monkeypatch):
    """Keep TestClient's in-process ASGI calls while recording forbidden external I/O."""
    attempts = []

    def block(operation):
        attempts.append(operation)
        raise AssertionError(f"Synthetic API test attempted network I/O through {operation}")

    def guard_socket(method):
        def guarded(sock, *args, **kwargs):
            if sock.family in {socket.AF_INET, socket.AF_INET6}:
                block(method.__name__)
            return method(sock, *args, **kwargs)

        return guarded

    def block_http(_transport, _request):
        block("HTTP transport")

    async def block_async_http(_transport, _request):
        block("async HTTP transport")

    for name in ("connect", "connect_ex", "sendto"):
        monkeypatch.setattr(socket.socket, name, guard_socket(getattr(socket.socket, name)))
    monkeypatch.setattr(socket, "getaddrinfo", lambda *args, **kwargs: block("DNS resolver"))
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", block_http)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", block_async_http)
    yield
    assert attempts == []


class RecordingProvider:
    """Capture the real chat adapter's dispatch arguments without transport or inference."""

    def __init__(self):
        self.calls = []

    def complete(self, *, system_prompt, payload, schema):
        dispatch = {"system_prompt": system_prompt, "payload": payload, "schema": schema}
        self.calls.append(json.dumps(dispatch))
        if payload["messages"] == [{"role": "human", "content": APPROVED_MESSAGE}]:
            return {
                "message": "",
                "tool_call": {
                    "name": "get_preferences",
                    "arguments_json": '{"fields":["budget"]}',
                },
            }
        if payload["messages"][-1]["role"] == "tool":
            return {"message": "The saved budget is 31234 GBP per year.", "tool_call": None}
        raise AssertionError("Unexpected input at the synthetic provider boundary")


def api_data(response):
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"], response.text
    return body["data"]


def reserve_chat(browser):
    return api_data(
        browser.post("/api/chats", json={"action_id": str(uuid4()), "reservation": True})
    )["session_id"]


def send_message(browser, chat, message):
    return browser.post(
        f"/api/chats/{chat}/actions",
        json=payload(browser, chat, "message", message=message),
    )


def upload(browser, name, contents, declared_type="application/octet-stream"):
    return api_data(
        browser.post(
            "/api/documents",
            content=contents,
            headers={
                "Content-Type": declared_type,
                "X-Action-ID": str(uuid4()),
                "X-Document-Name": name,
                "X-Document-Kind": "transcript",
            },
        )
    )


def test_chat_consent_dispatches_only_approved_message_and_scoped_result(offline_runtime):
    provider = RecordingProvider()
    # Apply the real cloud consent and serialization path to the offline workspace.
    offline_runtime.route = "synthetic-cloud"
    offline_runtime.model = SubscriptionChatModel(client=provider)
    document_bytes = synthetic_docx()

    with client(offline_runtime) as browser:
        profile = api_data(
            browser.put(
                "/api/profile",
                json={
                    "action_id": str(uuid4()),
                    "expected_version": 0,
                    "confirmed": True,
                    "fields": {
                        "education": PRIVATE_EDUCATION,
                        "study_preferences": UNREQUESTED_PREFERENCE,
                        "budget": BUDGET,
                    },
                },
            )
        )
        original = upload(browser, PRIVATE_FILENAME, document_bytes)
        identifier = original["document_id"]
        linked = api_data(
            browser.post(
                "/api/profile/documents",
                json={
                    "action_id": str(uuid4()),
                    "expected_version": profile["version"],
                    "document_id": identifier,
                    "document_version": original["version"],
                },
            )
        )
        assert linked["documents"][0]["document_id"] == identifier
        assert browser.get(f"/api/documents/{identifier}/download").content == document_bytes

        chat = reserve_chat(browser)
        denied = browser.put(f"/api/chats/{chat}/consent", json={"granted": False})
        assert api_data(denied) == {"granted": False}
        refused = send_message(browser, chat, DENIED_MESSAGE)
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"]["code"] == "cloud_consent_required"
        assert view(browser, chat)["messages"] == []
        assert provider.calls == []

        grant_consent(browser, chat)
        assert provider.calls == []
        second_chat = reserve_chat(browser)
        assert not view(browser, second_chat)["cloud_consent"]
        second_refusal = send_message(browser, second_chat, DENIED_MESSAGE)
        assert second_refusal.status_code == 409, second_refusal.text
        assert second_refusal.json()["error"]["code"] == "cloud_consent_required"
        assert provider.calls == []
        api_data(send_message(browser, chat, APPROVED_MESSAGE))

    initial, follow_up = [json.loads(call)["payload"] for call in provider.calls]
    assert initial["messages"] == [{"role": "human", "content": APPROVED_MESSAGE}]
    assert initial["selected_application_id"] is None
    assert [message["role"] for message in follow_up["messages"]] == ["human", "ai", "tool"]
    assert follow_up["messages"][0] == initial["messages"][0]
    tool_request, tool_result = follow_up["messages"][1:]
    assert tool_request["content"] == ""
    [tool_call] = tool_request["tool_calls"]
    assert tool_call["name"] == tool_result["name"] == "get_preferences"
    assert tool_call["id"] == tool_result["tool_call_id"]
    assert tool_call["args"] == {"fields": ["budget"]}
    result = json.loads(tool_result["content"])
    assert result["ok"] is True
    assert result["data"]["version"] == linked["version"]
    assert result["data"]["fields"] == {"budget": BUDGET}

    serialized_dispatches = "\n".join(provider.calls)
    for marker in (
        DENIED_MESSAGE,
        PRIVATE_EDUCATION,
        UNREQUESTED_PREFERENCE,
        PRIVATE_FILENAME,
        PRIVATE_DOCUMENT_TEXT,
        LINKED_IMAGE,
        identifier,
        hashlib.sha256(document_bytes).hexdigest(),
        b64encode(document_bytes).decode("ascii"),
    ):
        assert marker not in serialized_dispatches


def test_profile_read_and_document_previews_keep_originals_and_resources_local(offline_runtime):
    document_bytes = synthetic_docx()
    with client(offline_runtime) as browser:
        assert api_data(browser.get("/api/profile"))["extraction"]["available"] is False

        image = upload(browser, "synthetic-image.png", SYNTHETIC_PNG, "image/png")
        image_preview = browser.get(f"/api/documents/{image['document_id']}/preview")
        assert image_preview.status_code == 200, image_preview.text
        assert image_preview.headers["content-type"] == "image/png"
        assert "no-store" in image_preview.headers["cache-control"]
        assert image_preview.content.startswith(PNG_SIGNATURE)

        original = upload(browser, PRIVATE_FILENAME, document_bytes)
        path = f"/api/documents/{original['document_id']}"
        preview = browser.get(f"{path}/preview")
        if preview.status_code == 415:
            assert preview.json()["error"]["code"] == "document_preview_unavailable"
        else:
            assert preview.status_code == 200, preview.text
            assert preview.headers["x-content-type-options"] == "nosniff"
            assert "no-store" in preview.headers["cache-control"]
            policy = preview.headers["content-security-policy"]
            assert "default-src 'none'" in policy and "sandbox" in policy
            assert LINKED_IMAGE.encode() not in preview.content
            if preview.headers["content-type"] == "image/png":
                assert preview.content.startswith(PNG_SIGNATURE)
            else:
                assert preview.headers["content-type"] == "text/plain; charset=utf-8"
                assert preview.text.strip() == PRIVATE_DOCUMENT_TEXT
        assert browser.get(f"{path}/download").content == document_bytes

        mismatched = upload(browser, "synthetic-wrong-extension.png", document_bytes, "image/png")
        wrong_path = f"/api/documents/{mismatched['document_id']}"
        fallback = browser.get(f"{wrong_path}/preview")
        assert fallback.status_code == 415, fallback.text
        assert fallback.json()["error"]["code"] == "document_preview_unavailable"
        download = browser.get(f"{wrong_path}/download")
        assert download.headers["content-type"] == "application/octet-stream"
        assert download.headers["content-disposition"].startswith("attachment;")
        assert download.content == document_bytes
