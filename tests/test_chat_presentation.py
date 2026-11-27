"""Chat presentation metadata uses the consented model and durable host timestamps."""

from datetime import datetime
from uuid import uuid4

import pytest
from test_chat_sessions import runtime

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import ModelDecision, SubscriptionChatModel
from study_abroad.application.browser import BrowserWorkspace


class TitleClient:
    def __init__(self, title="Planning a computer science application"):
        self.title = title
        self.calls = []

    def complete(self, **kwargs):
        self.calls.append(kwargs)
        return {
            "message": "Let's start with your target degree.",
            "tool_call": None,
            "conversation_title": self.title,
        }


def live_runtime(tmp_path, client):
    service = runtime(tmp_path)
    service.route = "synthetic:chat-model:high"
    service.model = SubscriptionChatModel(client=client)
    return service


def test_title_uses_same_reply_call_and_survives_reopen_without_renaming_again(tmp_path):
    client = TitleClient()
    service = live_runtime(tmp_path, client)
    identifier = service.create(reservation_id=str(uuid4()))["session_id"]
    with pytest.raises(ChatError, match="Confirm sending"):
        service.send(identifier, "Help me plan a CS application")
    assert client.calls == []
    service.consent(identifier, granted=True)
    first = service.send(identifier, "Help me plan a CS application")
    assert len(client.calls) == 1
    assert first["title"] == client.title
    assert service.browser_summaries()[0]["title"] == client.title
    reopened = live_runtime(tmp_path, client)
    assert reopened.view(identifier)["title"] == client.title
    client.title = "A different later topic"
    assert reopened.send(identifier, "What about funding?")["title"] == first["title"]
    assert len(client.calls) == 2


@pytest.mark.parametrize("bad_title", [None, "", {"wrong": "type"}, 12])
def test_title_failure_keeps_answer_and_first_message_fallback(tmp_path, bad_title):
    client = TitleClient(bad_title)
    service = live_runtime(tmp_path, client)
    identifier = service.create(reservation_id=str(uuid4()), cloud_consent=True)["session_id"]
    result = service.send(identifier, "Help with application deadlines")
    assert result["title"] == "Help with application deadlines"
    assert result["messages"][-1]["data"]["content"] == "Let's start with your target degree."
    assert len(client.calls) == 1
    client.title = "Tracking application deadlines"
    assert service.send(identifier, "Which one first?")["title"] == client.title


def test_custom_title_and_offline_route_are_preserved(tmp_path):
    client = TitleClient()
    service = live_runtime(tmp_path / "live", client)
    identifier = service.create("My own title", cloud_consent=True)["session_id"]
    assert service.send(identifier, "Help with deadlines")["title"] == "My own title"
    offline = runtime(tmp_path / "offline")
    offline.model = SubscriptionChatModel(client=client)
    identifier = offline.create(reservation_id=str(uuid4()))["session_id"]
    assert offline.send(identifier, "Local-only chat")["title"] == "Local-only chat"


def test_message_times_are_host_recorded_and_stable_across_reload(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    service.send(identifier, "hi")
    first = BrowserWorkspace(service).chat_view(identifier)["messages"]
    assert [message["role"] for message in first] == ["human", "ai"]
    times = [datetime.fromisoformat(message["created_at"]) for message in first]
    assert all(value.tzinfo for value in times)
    assert times[0] <= times[1]
    assert BrowserWorkspace(runtime(tmp_path)).chat_view(identifier)["messages"] == first


def test_version_three_migration_retains_existing_titles_and_messages(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create("An existing chat")["session_id"]
    service.send(identifier, "hi")
    before = service.view(identifier)
    with service.store.connection() as db:
        db.execute("ALTER TABLE chat_sessions DROP COLUMN title_source")
        db.execute("PRAGMA user_version=3")
    after = runtime(tmp_path).view(identifier)
    assert after == before
    assert service.store.get(identifier)["title_source"] == "custom"


def test_title_schema_is_strict_and_stop_receipts_have_host_time(tmp_path):
    schema = ModelDecision.model_json_schema()
    assert set(schema["required"]) == set(schema["properties"])
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    service.send(identifier, "hi")
    service.stop(identifier)
    stopped = BrowserWorkspace(service).chat_view(identifier)["messages"][-1]
    assert stopped["text"] == "Pending work stopped."
    assert datetime.fromisoformat(stopped["created_at"]).tzinfo


def test_offline_default_chat_uses_first_message_without_model_naming(tmp_path):
    service = runtime(tmp_path)
    identifier = service.create()["session_id"]
    assert service.send(identifier, "hi")["title"] == "hi"
