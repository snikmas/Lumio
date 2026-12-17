"""Malformed provider responses stop only their thread; drafts never become evidence."""

import pytest
from pydantic import TypeAdapter, ValidationError
from test_gmail_pilot import connected, connection_scope, mail


@pytest.mark.parametrize(
    "payload",
    [
        {"id": "broken"},
        {"id": "broken", "messages": None, "historyId": "new"},
        {"id": "broken", "messages": []},
        {"id": "broken", "messages": [{"id": "partial", "threadId": "broken"}], "historyId": "new"},
    ],
)
def test_invalid_thread_keeps_prior_coverage_and_does_not_block_healthy_thread(tmp_path, payload):
    _, app_id, pilot, provider, _, now = connected(tmp_path)
    pilot.authorize_thread(app_id, "broken", 1, True, connection_scope(pilot))
    pilot.authorize_thread(app_id, "healthy", 1, True, connection_scope(pilot))
    with pilot.transaction() as (tx, _):
        key, row = next(
            (key, row) for key, row in tx.items("thread:") if row["thread_id"] == "broken"
        )
        tx.put(
            key,
            {
                **row,
                "last_successful_check": 123,
                "cursor": "retained-cursor",
                "error": "gmail_unavailable",
                "last_failure": 124,
            },
        )
    provider.messages["broken"] = payload
    pilot.poll()
    threads = {row["thread_id"]: row for row in pilot.application_view(app_id)["threads"]}
    broken = threads["broken"]
    assert broken["last_successful_check"] == 123
    assert broken["cursor"] == "retained-cursor"
    assert broken["error"] == "gmail_invalid_response"
    assert broken["last_failure"] == now[0]
    assert threads["healthy"]["last_successful_check"] == now[0]
    assert pilot.notifications() == []
    assert provider.reads == ["broken", "healthy"]


def test_draft_and_sent_messages_are_not_unread_incoming_evidence(tmp_path):
    _, app_id, pilot, provider, _, now = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    draft = mail("draft")
    draft["labelIds"] = ["DRAFT"]
    sent = mail("sent")
    sent["labelIds"] = ["SENT"]
    provider.messages["authorized"] = {
        "id": "authorized",
        "historyId": "complete-cursor",
        "messages": [draft, sent, mail("incoming")],
    }
    pilot.poll()
    assert [item["provider_message_id"] for item in pilot.notifications()] == ["incoming"]
    thread = pilot.application_view(app_id)["threads"][0]
    assert thread["last_successful_check"] == now[0]
    assert thread["cursor"] == "complete-cursor"


def test_internal_validation_error_is_not_hidden_as_provider_failure(tmp_path, monkeypatch):
    _, app_id, pilot, provider, _, _ = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    provider.messages["authorized"] = {
        "id": "authorized",
        "historyId": "complete-cursor",
        "messages": [mail("incoming")],
    }

    def broken_evidence(*_args):
        TypeAdapter(int).validate_python([])
        raise AssertionError("Expected a validation failure")

    monkeypatch.setattr(pilot, "_evidence", broken_evidence)
    with pytest.raises(ValidationError):
        pilot.poll()
    assert pilot.notifications() == []
