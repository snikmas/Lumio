"""R1–R7 acceptance, including real intercepted HTTP and multi-actor dispatch boundaries."""

import base64
import multiprocessing
import shutil
from contextlib import contextmanager
from time import monotonic
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx
import pytest
from test_browser_workspace import runtime
from test_gmail_pilot import (
    approved,
    connected,
    connection_scope,
    grant,
    mail,
    other_application,
    review,
)

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.gmail import GmailPilot
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.infrastructure.gmail_provider import SCOPES, GmailError, GoogleGmail


def actor(pilot):
    return GmailPilot(pilot.workspace, pilot.provider, pilot.secrets, clock=pilot.clock)


def archive(pilot, app_id):
    with pilot.transaction() as (tx, _):
        app = tx.tx.application(UUID(app_id))
        state = tx.tx.preparation(UUID(app_id))
        state.archived = True
        tx.tx.save_preparation(state, app.version)


@pytest.mark.parametrize("copy_mode", ["archive", "raw"])
@pytest.mark.parametrize("revoke", [False, True])
def test_foreign_copy_disconnect_cannot_address_source_grant(tmp_path, copy_mode, revoke):
    source = tmp_path / "source"
    _, _, pilot, provider, store, now = connected(source)
    saved = dict(store.values)
    destination = tmp_path / "copy"
    if copy_mode == "archive":
        backup(source, tmp_path / "backup.zip", stopped=True)
        restore(tmp_path / "backup.zip", destination)
    else:
        shutil.copytree(source, destination)
    recovered = GmailPilot(
        BrowserWorkspace(runtime(destination)), provider, store, clock=lambda: now[0]
    )
    calls = []
    get, delete = store.get, store.delete
    store.get = lambda key: (calls.append(("get", key)), get(key))[1]
    store.delete = lambda key: (calls.append(("delete", key)), delete(key))[1]
    provider.calls.clear()
    assert recovered.disconnect(revoke)["state"] == "disconnected"
    assert calls == [] and provider.calls == []
    assert store.values == saved
    assert pilot.status()["state"] == "connected"
    grant(recovered)
    assert len(store.values) == 2
    recovered.disconnect()
    assert store.values == saved


def test_access_failure_requires_owned_cleanup_before_account_rotation(tmp_path):
    _, _, pilot, provider, store, now = connected(tmp_path)
    for value in store.values.values():
        value["expires"] = now[0] - 1
    provider.refresh_failure = True
    with pilot.transaction(write=False) as (tx, _):
        meta = tx.get("connection")
    with pytest.raises(GmailError):
        pilot.token(meta)
    assert pilot.status()["state"] == "gmail_reconnect_required"
    provider.refresh_failure = False
    provider.account = "second@example.invalid"
    with pytest.raises(GmailError) as error:
        grant(pilot, provider.account)
    assert error.value.code == "gmail_disconnect_first"
    store.locked = True
    assert pilot.disconnect()["local_removal"] == "failed"
    store.locked = False
    with pytest.raises(GmailError):
        grant(pilot, provider.account)
    assert pilot.disconnect()["local_removal"] == "removed"
    assert store.values == {}
    grant(pilot, provider.account)
    assert len(store.values) == 1
    assert pilot.status()["account"] == provider.account
    assert "revoke" not in provider.calls
    pilot.disconnect()
    assert store.values == {}


@pytest.mark.parametrize("restore_first", [False, True])
def test_fresh_same_account_can_reconcile_but_never_replay(tmp_path, restore_first):
    _, app_id, pilot, provider, store, now = connected(tmp_path / "source")
    row = approved(pilot, app_id)
    provider.failure = True
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "outcome_unknown"
    raw = provider.sent[0]
    if restore_first:
        backup(pilot.workspace.workspace, tmp_path / "backup.zip", stopped=True)
        restore(tmp_path / "backup.zip", tmp_path / "restored")
        pilot = GmailPilot(
            BrowserWorkspace(runtime(tmp_path / "restored")), provider, store, clock=lambda: now[0]
        )
    pilot.disconnect()
    grant(pilot)
    provider.candidates = []
    assert (
        pilot.reconcile(app_id, row["draft_id"], connection_scope(pilot))["state"]
        == "outcome_unknown"
    )
    provider.candidates = [
        {
            "id": "exact1",
            "threadId": "thread1",
            "labelIds": ["SENT"],
            "raw": base64.urlsafe_b64encode(raw).decode(),
        }
    ]
    assert pilot.reconcile(app_id, row["draft_id"], connection_scope(pilot))["state"] == "sent"
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "sent"
    assert len(provider.sent) == 1
    pilot.disconnect()
    provider.account = "second@example.invalid"
    grant(pilot, provider.account)
    with pytest.raises(GmailError) as error:
        pilot.reconcile(app_id, row["draft_id"], connection_scope(pilot))
    assert error.value.code == "gmail_account_mismatch"


def test_same_account_dedup_read_state_and_historical_coverage_survive_reconnect(tmp_path):
    _, app_id, pilot, provider, _, _ = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    provider.messages["authorized"] = {
        "id": "authorized",
        "messages": [mail("reply1")],
        "historyId": "synthetic-history",
    }
    pilot.poll()
    first = pilot.notifications()[0]
    pilot.mark_read(first["id"])
    pilot.disconnect()
    grant(pilot)
    rows = pilot.application_view(app_id)["threads"]
    assert rows[0]["active"] is False
    assert rows[0]["monitoring"] == "needs_reauthorization"
    assert rows[0]["account"] == provider.account
    assert rows[0]["application_label"]
    provider.reads.clear()
    pilot.poll()
    assert provider.reads == [] and pilot.status()["threads"] == []
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    pilot.poll()
    messages = pilot.application_view(app_id)["messages"]
    assert len(messages) == 1 and messages[0]["id"] == first["id"]
    assert messages[0]["read"] is True and pilot.notifications() == []
    pilot.disconnect()
    provider.account = "second@example.invalid"
    grant(pilot, provider.account)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    pilot.poll()
    assert len(pilot.application_view(app_id)["messages"]) == 2
    assert len(pilot.notifications()) == 1
    assert pilot.notifications()[0]["account"] == provider.account


def correction(pilot, old_app, new_app, **changes):
    row = pilot.application_view(new_app)["associations"][0]
    return {
        "thread_id": row["thread_id"],
        "old_application_id": old_app,
        "old_application_version": row["application_version"],
        "new_application_version": 1,
        **connection_scope(pilot),
        "association_revision": row["revision"],
        "confirmed": True,
        **changes,
    }


def test_explicit_correction_preserves_messages_read_states_and_isolates_old_app(tmp_path):
    rt, old_app, pilot, provider, _, _ = connected(tmp_path)
    new_app = other_application(rt)
    pilot.authorize_thread(old_app, "authorized", 1, True, connection_scope(pilot))
    provider.messages["authorized"] = {
        "id": "authorized",
        "messages": [mail("reply1")],
        "historyId": "synthetic-history",
    }
    pilot.poll()
    evidence = pilot.notifications()[0]
    pilot.mark_read(evidence["id"])
    pilot.stop_thread(old_app, "authorized")
    for patch in [
        {"confirmed": False},
        {"old_application_version": 999},
        {"new_application_version": 999},
        {"association_revision": 999},
    ]:
        with pytest.raises(GmailError):
            pilot.correct_association(new_app, correction(pilot, old_app, new_app, **patch))
    assert pilot.application_view(new_app)["messages"] == []
    corrected = pilot.correct_association(new_app, correction(pilot, old_app, new_app))
    assert corrected["threads"][0]["monitoring"] == "stopped"
    assert corrected["associations"][0]["last_message_subject"] == "Unverified document request"
    assert corrected["messages"][0]["id"] == evidence["id"]
    assert corrected["messages"][0]["read"] is True
    assert corrected["corrections"][0]["old_label"] != corrected["corrections"][0]["new_label"]
    assert pilot.application_view(old_app)["messages"] == []
    assert pilot.application_view(old_app)["corrections"]
    before_reads = list(provider.calls)
    pilot.poll()
    assert provider.calls == before_reads
    assert pilot.application_view(new_app)["threads"][0]["monitoring"] == "stopped"
    pilot.authorize_thread(new_app, "authorized", 1, True, connection_scope(pilot))
    assert pilot.application_view(new_app)["threads"][0]["monitoring"] == "monitoring"
    pilot.poll()
    assert pilot.notifications() == [] and len(pilot.application_view(new_app)["messages"]) == 1
    with pytest.raises(GmailError):
        pilot.authorize_thread(old_app, "authorized", 1, True, connection_scope(pilot))


def install_google(pilot, raw=b"", hook=None):
    calls = []

    def handle(request):
        path = request.url.path
        step = (
            ("refresh" if b"refresh_token" in request.content else "exchange")
            if path.endswith("/token")
            else (
                "profile"
                if path.endswith("/profile")
                else "send"
                if path.endswith("/send")
                else "thread"
                if "/threads/" in path
                else "search"
                if path.endswith("/messages")
                else "raw"
            )
        )
        calls.append(step)
        if hook:
            hook(step)
        if step in {"exchange", "refresh"}:
            return httpx.Response(
                200,
                json={
                    "scope": " ".join(SCOPES),
                    "access_token": "synthetic",
                    "refresh_token": "synthetic-refresh",
                    "token_type": "Bearer",
                    "expires_in": 3600,
                },
            )
        if step == "profile":
            return httpx.Response(200, json={"emailAddress": "applicant@example.invalid"})
        if step == "send":
            return httpx.Response(200, json={"id": "sent1", "threadId": "thread1"})
        if step == "thread":
            return httpx.Response(
                200,
                json={
                    "id": "authorized",
                    "messages": [mail("reply1")],
                    "historyId": "synthetic-history",
                },
            )
        if step == "search":
            return httpx.Response(200, json={"messages": [{"id": "exact1"}]})
        return httpx.Response(
            200,
            json={
                "id": "exact1",
                "threadId": "thread1",
                "labelIds": ["SENT"],
                "raw": base64.urlsafe_b64encode(raw).decode(),
            },
        )

    pilot.provider = GoogleGmail("synthetic-client", transport=httpx.MockTransport(handle))
    return calls


def operation(pilot, app_id, kind):
    if kind == "oauth":
        pilot.disconnect()
        params = parse_qs(
            urlsplit(pilot.begin("applicant@example.invalid")["authorization_url"]).query
        )
        return lambda: pilot.complete(params["state"][0], "synthetic-code"), b""
    if kind in {"sync", "sync_refresh"}:
        pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
        return pilot.poll, b""
    row = approved(pilot, app_id)
    if kind == "reconcile":
        pilot.provider.failure = True
        pilot.send(app_id, row["draft_id"], review(row))
        return lambda: pilot.reconcile(
            app_id, row["draft_id"], connection_scope(pilot)
        ), pilot.provider.sent[0]
    return lambda: pilot.send(app_id, row["draft_id"], review(row)), b""


STEPS = [
    ("oauth", "exchange"),
    ("oauth", "profile"),
    ("send", "send"),
    ("send_refresh", "refresh"),
    ("send_refresh", "profile"),
    ("sync", "thread"),
    ("sync_refresh", "refresh"),
    ("sync_refresh", "profile"),
    ("reconcile", "search"),
    ("reconcile", "raw"),
]


@pytest.mark.parametrize("kind,step", STEPS)
@pytest.mark.parametrize("boundary", ["before", "admitted", "after"])
def test_each_http_step_fenced_against_another_actor_disconnect(tmp_path, kind, step, boundary):
    _, app_id, pilot, _, store, now = connected(tmp_path)
    run, raw = operation(pilot, app_id, kind)
    if "refresh" in kind:
        for value in store.values.values():
            value["expires"] = now[0] - 1
    peer = actor(pilot)
    outcomes = []
    completed = False
    fired = False
    calls = install_google(pilot, raw)
    expected = (
        ["exchange", "profile"]
        if kind == "oauth"
        else ["refresh", "profile", "send" if kind == "send_refresh" else "thread"]
        if "refresh" in kind
        else ["search", "raw"]
        if kind == "reconcile"
        else [step]
    )
    index = expected.index(step)
    original = pilot._dispatch

    @contextmanager
    def dispatch(*args, **kwargs):
        nonlocal fired, completed
        target = not fired and len(calls) == index
        if target and boundary == "before":
            fired = True
            outcomes.append(peer.disconnect())
            completed = True
        with original(*args, **kwargs):
            if target and boundary == "admitted":
                fired = True
                outcomes.append(peer.disconnect())
                assert outcomes[-1]["state"] == "disconnecting"
            assert not completed
            yield
        if target and boundary == "after":
            fired = True
            outcomes.append(peer.disconnect())
            completed = True

    pilot._dispatch = dispatch
    try:
        run()
    except GmailError:
        assert kind == "oauth"
    assert fired
    assert calls == expected[: index + (boundary != "before")]
    if boundary == "admitted":
        assert peer.disconnect()["state"] == "disconnected"
    else:
        assert outcomes[-1]["state"] == "disconnected"
    assert store.values == {}
    before = list(calls)
    pilot.poll()
    assert calls == before


@pytest.mark.parametrize(
    "kind,step",
    [
        ("send", "send"),
        ("send_refresh", "refresh"),
        ("send_refresh", "profile"),
        ("sync", "thread"),
        ("sync_refresh", "refresh"),
        ("sync_refresh", "profile"),
        ("reconcile", "search"),
        ("reconcile", "raw"),
    ],
)
def test_archive_commit_prevents_next_application_http_step(tmp_path, kind, step):
    _, app_id, pilot, _, store, now = connected(tmp_path)
    run, raw = operation(pilot, app_id, kind)
    if "refresh" in kind:
        for value in store.values.values():
            value["expires"] = now[0] - 1
    calls = install_google(pilot, raw)
    expected = (
        ["refresh", "profile", "send" if kind == "send_refresh" else "thread"]
        if "refresh" in kind
        else ["search", "raw"]
        if kind == "reconcile"
        else [step]
    )
    index = expected.index(step)
    original = pilot._dispatch
    stopped = False

    @contextmanager
    def dispatch(*args, **kwargs):
        nonlocal stopped
        if not stopped and len(calls) == index:
            archive(actor(pilot), app_id)
            stopped = True
        with original(*args, **kwargs):
            yield

    pilot._dispatch = dispatch
    run()
    assert stopped and calls == expected[:index]
    with pilot.transaction(write=False) as (tx, _):
        assert tx.tx.preparation(UUID(app_id)).archived


@pytest.mark.parametrize("step", ["refresh", "profile", "thread"])
def test_stop_conversation_fences_each_background_http_step(tmp_path, step):
    _, app_id, pilot, _, store, now = connected(tmp_path)
    run, raw = operation(pilot, app_id, "sync_refresh")
    for value in store.values.values():
        value["expires"] = now[0] - 1
    calls = install_google(pilot, raw)
    expected = ["refresh", "profile", "thread"]
    original = pilot._dispatch
    stopped = False

    @contextmanager
    def dispatch(*args, **kwargs):
        nonlocal stopped
        if not stopped and len(calls) == expected.index(step):
            actor(pilot).stop_thread(app_id, "authorized")
            stopped = True
        with original(*args, **kwargs):
            yield

    pilot._dispatch = dispatch
    run()
    assert stopped and calls == expected[: expected.index(step)]
    assert pilot.application_view(app_id)["threads"][0]["monitoring"] == "stopped"


def test_archive_during_admitted_request_is_nonwaiting_and_does_not_commit(tmp_path):
    _, app_id, pilot, _, _, _ = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))

    def hook(_):
        with pytest.raises(WorkflowConflict):
            archive(actor(pilot), app_id)

    calls = install_google(pilot, hook=hook)
    pilot.poll()
    assert calls == ["thread"]
    with pilot.transaction(write=False) as (tx, _):
        assert not tx.tx.preparation(UUID(app_id)).archived
    archive(actor(pilot), app_id)
    pilot.poll()
    assert calls == ["thread"]


def test_cross_process_admitted_send_pending_disconnect_and_unrelated_db_write(tmp_path):
    rt, app_id, pilot, provider, _, _ = connected(tmp_path)
    other = other_application(rt)
    row = approved(pilot, app_id)
    context = multiprocessing.get_context("fork")
    admitted, release = context.Event(), context.Event()
    result = context.Queue()
    provider.before_send = lambda: (admitted.set(), release.wait())

    def send():
        result.put(pilot.send(app_id, row["draft_id"], review(row)))

    process = context.Process(target=send)
    process.start()
    try:
        assert admitted.wait(2)
        started = monotonic()
        assert actor(pilot).disconnect()["state"] == "disconnecting"
        assert monotonic() - started < 2
        with pilot.transaction() as (tx, _):
            tx.tx.save_preparation(tx.tx.preparation(UUID(other)), 1)
        assert process.is_alive()
    finally:
        release.set()
        process.join(3)
        if process.is_alive():
            process.terminate()
            process.join()
    assert result.get(timeout=1)["state"] == "sent"
    assert actor(pilot).disconnect()["state"] == "disconnected"
    assert pilot.send(app_id, row["draft_id"], review(row))["state"] == "sent"
    assert provider.sent == []  # only the already admitted child sent; parent never replayed


@pytest.mark.parametrize("kind,step", STEPS)
def test_disconnect_during_actual_http_response_fences_following_steps(tmp_path, kind, step):
    _, app_id, pilot, _, store, now = connected(tmp_path)
    run, raw = operation(pilot, app_id, kind)
    if "refresh" in kind:
        for value in store.values.values():
            value["expires"] = now[0] - 1
    peer = actor(pilot)
    stopping = []

    def hook(current):
        if current == step:
            stopping.append(peer.disconnect())
            assert stopping[-1]["state"] == "disconnecting"

    calls = install_google(pilot, raw, hook=hook)
    try:
        run()
    except GmailError:
        assert kind == "oauth"
    assert stopping and calls[-1] == step
    assert peer.disconnect()["state"] == "disconnected"
    assert store.values == {}


def test_stop_during_http_discards_late_reply_and_finishes_without_waiting(tmp_path):
    _, app_id, pilot, _, _, _ = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    states = []

    def hook(_):
        result = actor(pilot).stop_thread(app_id, "authorized")
        states.append(result["threads"][0]["monitoring"])

    calls = install_google(pilot, hook=hook)
    pilot.poll()
    assert states == ["stopping"] and calls == ["thread"]
    assert pilot.notifications() == []
    assert pilot.application_view(app_id)["threads"][0]["monitoring"] == "stopped"
    pilot.poll()
    assert calls == ["thread"]


@pytest.mark.parametrize("use_preparation_context", [False, True])
def test_rejected_archive_does_not_advance_revision_even_if_caller_catches_it(
    tmp_path, use_preparation_context
):
    from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

    _, app_id, pilot, _, _, _ = connected(tmp_path)
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))

    def hook(_):
        with pilot.transaction() as (tx, _):
            writer = (
                PreparationTransaction(
                    tx.tx.session, gmail_gates=tx.tx.gmail_gates, workspace=tx.tx.workspace
                )
                if use_preparation_context
                else tx.tx
            )
            state = writer.preparation(UUID(app_id))
            state.archived = True
            with pytest.raises(WorkflowConflict):
                writer.save_preparation(state, 1)

    install_google(pilot, hook=hook)
    pilot.poll()
    with pilot.transaction(write=False) as (tx, _):
        assert tx.tx.application(UUID(app_id)).version == 1
        assert not tx.tx.preparation(UUID(app_id)).archived


def test_conversation_limit_recovers_after_stopping_and_provider_size_is_bounded(tmp_path):
    from contextlib import nullcontext

    _, app_id, pilot, _, _, _ = connected(tmp_path)
    for index in range(32):
        pilot.authorize_thread(app_id, f"t{index}", 1, True, connection_scope(pilot))
    with pytest.raises(GmailError) as error:
        pilot.authorize_thread(app_id, "overflow", 1, True, connection_scope(pilot))
    assert error.value.code == "gmail_thread_limit"
    pilot.stop_thread(app_id, "t0")
    pilot.authorize_thread(app_id, "overflow", 1, True, connection_scope(pilot))
    assert len(pilot.status()["threads"]) == 32
    provider = GoogleGmail(
        "synthetic",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, content=b" " * (8 * 1024 * 1024 + 1))
        ),
    )
    with pytest.raises(GmailError) as error:
        provider.thread("synthetic", "authorized", dispatch=nullcontext)
    assert error.value.code == "gmail_response_limit"
