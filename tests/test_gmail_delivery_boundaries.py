"""Transport admission distinguishes unsent work from an uncertain delivery."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import httpx
import pytest
from test_gmail_pilot import approved, body, connected, connection_scope, grant, review

from study_abroad.application.gmail_records import MailAttempt, MailDraft
from study_abroad.infrastructure.gmail_provider import GmailError, GoogleGmail


def journal(pilot, identifier):
    with pilot.transaction(write=False) as (tx, _):
        return tx.record("attempt:" + identifier, MailAttempt), tx.record(
            "draft:" + identifier, MailDraft
        )


def test_auth_failure_before_transport_leaves_draft_editable_and_reapprovable(tmp_path):
    _, app_id, pilot, provider, store, now = connected(tmp_path)
    row = approved(pilot, app_id)
    for value in store.values.values():
        value["expires"] = now[0] - 1
    provider.refresh_failure = True
    result = pilot.send(app_id, row["draft_id"], review(row))
    assert result["state"] == "not_sent" and result["error_code"] == "gmail_reconnect_required"
    attempt, unchanged = journal(pilot, row["draft_id"])
    assert attempt is None
    assert unchanged["approved_until"] == row["approved_until"]
    assert provider.sent == []
    edited = pilot.save_draft(
        app_id,
        {**body(), "body": "A revised synthetic inquiry.", "expected_revision": row["revision"]},
        row["draft_id"],
    )
    assert edited["revision"] == row["revision"] + 1
    assert edited["approved_until"] is None
    provider.refresh_failure = False
    pilot.disconnect()
    grant(pilot)
    rebound = pilot.review_draft(app_id, edited["draft_id"], review(edited))
    reapproved = pilot.approve(app_id, rebound["draft_id"], review(rebound))
    assert pilot.send(app_id, reapproved["draft_id"], review(reapproved))["state"] == "sent"
    assert len(provider.sent) == 1


def test_refresh_crossing_approval_expiry_cannot_send_or_consume_approval(tmp_path):
    _, app_id, pilot, provider, store, now = connected(tmp_path)
    row = approved(pilot, app_id)
    expires = row["approved_until"]
    now[0] = expires - 1
    for value in store.values.values():
        value["expires"] = now[0] - 1
    provider.before_exchange = lambda: now.__setitem__(0, expires + 2)
    result = pilot.send(app_id, row["draft_id"], review(row))
    assert result["state"] == "not_sent"
    assert result["error_code"] == "gmail_approval_required"
    attempt, unchanged = journal(pilot, row["draft_id"])
    assert attempt is None and unchanged["approved_until"] == expires
    assert provider.sent == []
    provider.before_exchange = None
    reapproved = pilot.approve(app_id, row["draft_id"], review(row))
    assert pilot.send(app_id, row["draft_id"], review(reapproved))["state"] == "sent"


def test_concurrent_refreshes_still_have_one_transport_claim(tmp_path):
    _, app_id, pilot, provider, store, now = connected(tmp_path)
    row = approved(pilot, app_id)
    for value in store.values.values():
        value["expires"] = now[0] - 1
    both_refreshing = Barrier(2)
    provider.before_exchange = lambda: both_refreshing.wait(timeout=5)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(pilot.send, app_id, row["draft_id"], review(row)) for _ in range(2)]
        results = [future.result(timeout=10) for future in futures]
    assert len(provider.sent) == 1
    assert all(result["state"] in {"sent", "outcome_unknown"} for result in results)
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "sent"


@pytest.mark.parametrize("failure", [401, 500, "timeout", "malformed"])
def test_real_adapter_never_retries_a_possible_send_and_absence_cannot_unlock_it(tmp_path, failure):
    _, app_id, pilot, _, _, _ = connected(tmp_path)
    row = approved(pilot, app_id)
    calls = []

    def transport(request):
        calls.append((request.method, request.url.path))
        if request.url.path.endswith("/messages/send"):
            if failure == "timeout":
                raise httpx.ReadTimeout("synthetic timeout", request=request)
            if failure == "malformed":
                return httpx.Response(200, json={"id": None})
            return httpx.Response(failure, json={"error": "synthetic provider failure"})
        if request.url.path.endswith("/messages"):
            return httpx.Response(200, json={"messages": []})
        raise AssertionError("Unexpected provider endpoint")

    pilot.provider = GoogleGmail("synthetic-client", transport=httpx.MockTransport(transport))
    first = pilot.send(app_id, row["draft_id"], review(row))
    assert first["state"] == "outcome_unknown"
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "outcome_unknown"
    assert calls == [("POST", "/gmail/v1/users/me/messages/send")]
    if failure != 401:
        assert (
            pilot.reconcile(app_id, row["draft_id"], connection_scope(pilot))["state"]
            == "outcome_unknown"
        )
    with pytest.raises(GmailError):
        pilot.approve(app_id, row["draft_id"], review(row))
    assert sum(method == "POST" for method, _ in calls) == 1


def test_real_adapter_auth_failure_makes_no_send_claim_or_send_request(tmp_path):
    _, app_id, pilot, _, store, now = connected(tmp_path)
    row = approved(pilot, app_id)
    for value in store.values.values():
        value["expires"] = now[0] - 1
    calls = []

    def transport(request):
        calls.append(request.url.path)
        assert request.url.path == "/token"
        return httpx.Response(401, json={"error": "synthetic expired grant"})

    pilot.provider = GoogleGmail("synthetic-client", transport=httpx.MockTransport(transport))
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "not_sent"
    assert journal(pilot, row["draft_id"])[0] is None
    assert calls == ["/token"]


def test_peer_transport_claim_wins_over_a_concurrent_predispatch_failure(tmp_path, monkeypatch):
    from threading import Event

    from study_abroad.application.gmail import GmailPilot

    _, app_id, pilot, provider, store, now = connected(tmp_path)
    row = approved(pilot, app_id)
    peer = GmailPilot(pilot.workspace, provider, store, clock=lambda: now[0])
    authenticating, failed = Event(), Event()

    def unavailable(*_args, **_kwargs):
        authenticating.set()
        assert failed.wait(timeout=5)
        raise GmailError("gmail_unavailable")

    monkeypatch.setattr(peer, "token", unavailable)
    with ThreadPoolExecutor(max_workers=1) as pool:
        concurrent = pool.submit(peer.send, app_id, row["draft_id"], review(row))
        assert authenticating.wait(timeout=5)
        assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "sent"
        failed.set()
        assert concurrent.result(timeout=5)["state"] == "sent"
    assert len(provider.sent) == 1
