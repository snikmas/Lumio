import pytest
from test_gmail_pilot import approved, body, connected, connection_scope, grant, review

from study_abroad.infrastructure.gmail_provider import GmailError


@pytest.mark.parametrize("switch_account", [True, False])
def test_confirmation_from_previous_connection_cannot_start_polling(tmp_path, switch_account):
    _, app, pilot, provider, _, _ = connected(tmp_path)
    scope = connection_scope(pilot)
    pilot.disconnect(False)
    if switch_account:
        provider.account = "another@example.invalid"
    grant(pilot, provider.account)
    assert connection_scope(pilot)["generation"] != scope["generation"]
    for stale in (scope, {**connection_scope(pilot), "account": "wrong@example.invalid"}):
        with pytest.raises(GmailError) as exc:
            pilot.authorize_thread(app, "authorized", 1, True, stale)
        assert exc.value.code == "gmail_connection_changed"
    pilot.poll()
    assert not provider.reads
    assert not pilot.application_view(app)["threads"]


def test_replacement_requires_acknowledging_the_exact_unresolved_attempt(tmp_path):
    _, app, pilot, provider, _, _ = connected(tmp_path)
    original = approved(pilot, app, {**body(), "body": "First\r\nSecond"})
    replacement = approved(pilot, app, {**body(), "body": "First\nSecond"})
    provider.failure = True
    result = pilot.send(app, original["draft_id"], review(original))
    assert result["state"] == "outcome_unknown"
    provider.failure = False
    for ids in ((), (replacement["draft_id"],)):
        with pytest.raises(GmailError) as exc:
            pilot.send(app, replacement["draft_id"], review(replacement), acknowledged=ids)
        assert exc.value.code == "gmail_possible_duplicate"
    assert len(provider.sent) == 1
    assert (
        pilot.send(
            app, replacement["draft_id"], review(replacement), acknowledged=(original["draft_id"],)
        )["state"]
        == "sent"
    )
    assert len(provider.sent) == 2


def test_manual_reads_require_new_confirmation_after_same_account_reconnect(tmp_path):
    _, app, pilot, provider, _, _ = connected(tmp_path)
    original = approved(pilot, app)
    provider.failure = True
    pilot.send(app, original["draft_id"], review(original))
    previous = connection_scope(pilot)
    pilot.disconnect(False)
    grant(pilot, provider.account)
    current = connection_scope(pilot)
    pilot.authorize_thread(app, "authorized", 1, True, current)
    calls = list(provider.calls)
    with pytest.raises(GmailError) as error:
        pilot.reconcile(app, original["draft_id"], previous)
    assert error.value.code == "gmail_connection_changed"
    with pytest.raises(GmailError) as error:
        pilot.poll(previous)
    assert error.value.code == "gmail_connection_changed"
    assert provider.calls == calls
    assert not provider.reads
    pilot.reconcile(app, original["draft_id"], current)
    assert provider.search_id == original["message_id"]
