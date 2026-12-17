"""Additional lifecycle edges: durable pre-dispatch crash and bounded local wake checks."""

import asyncio
from types import SimpleNamespace

import pytest
from test_gmail_pilot import (
    approved,
    body,
    connected,
    connection_scope,
    grant,
    review,
    synthetic_http,
)

from study_abroad.api.gmail import gmail_lifespan
from study_abroad.application.gmail import GmailPilot
from study_abroad.infrastructure.gmail_provider import GmailError


def test_transport_boundary_crash_keeps_single_use_attempt_across_restart(tmp_path, monkeypatch):
    _, app_id, pilot, provider, store, now = connected(tmp_path)
    row = approved(pilot, app_id)

    @synthetic_http
    def crash(_provider, _token, _raw):
        raise SystemExit("synthetic interruption after durable claim")

    monkeypatch.setattr(type(provider), "send", crash)
    with pytest.raises(SystemExit):
        pilot.send(app_id, row["draft_id"], review(row))
    restarted = GmailPilot(pilot.workspace, provider, store, clock=lambda: now[0])
    assert restarted.send(app_id, row["draft_id"], review(row))["state"] == "outcome_unknown"
    assert provider.sent == []


def test_revocable_approval_and_stopped_thread_require_explicit_resume(tmp_path):
    _, app_id, pilot, provider, _, _ = connected(tmp_path)
    row = approved(pilot, app_id)
    pilot.revoke_approval(app_id, row["draft_id"], review(row))
    with pytest.raises(GmailError):
        pilot.send(app_id, row["draft_id"], review(row))
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    pilot.stop_thread(app_id, "authorized")
    pilot.poll()
    assert provider.reads == []
    pilot.authorize_thread(app_id, "authorized", 1, True, connection_scope(pilot))
    pilot.poll()
    assert provider.reads == ["authorized"]


def test_missing_store_and_locked_disconnect_fence_until_removal(tmp_path):
    _, app_id, pilot, provider, store, _ = connected(tmp_path)
    store.locked = True
    result = pilot.disconnect(True)
    assert result["state"] == "disconnected"
    assert result["revocation"] == "failed" and result["local_removal"] == "failed"
    with pytest.raises(GmailError):
        grant(pilot)
    pilot.poll()
    assert provider.reads == [] and provider.sent == []
    store.locked = False
    assert pilot.disconnect()["local_removal"] == "removed"
    grant(pilot)
    draft = pilot.save_draft(app_id, body())
    assert draft["body"] == body()["body"] and draft["approved_until"] is None
    with pytest.raises(GmailError):
        pilot.approve(app_id, draft["draft_id"], review(draft))


def test_local_service_checks_on_start_and_wake_then_stops(monkeypatch):
    import study_abroad.api.gmail as module

    async def scenario():
        count = 0
        first, second = asyncio.Event(), asyncio.Event()
        loop = asyncio.get_running_loop()

        def poll():
            nonlocal count
            count += 1
            loop.call_soon_threadsafe(first.set if count == 1 else second.set)

        waits = []
        real_wait_for = asyncio.wait_for

        async def wait_for(awaitable, timeout):
            waits.append(timeout)
            if len(waits) == 1:
                awaitable.close()
                raise TimeoutError  # synthetic wake after a service-run interval
            return await real_wait_for(awaitable, timeout=timeout)

        monkeypatch.setattr(module.asyncio, "wait_for", wait_for)
        app = SimpleNamespace(state=SimpleNamespace(gmail=SimpleNamespace(poll=poll)))
        async with gmail_lifespan(app):
            await real_wait_for(first.wait(), 1)
            await real_wait_for(second.wait(), 1)
        completed = count
        await asyncio.sleep(0)
        assert count == completed == 2
        assert waits == [30, 30]

    asyncio.run(scenario())


def test_interrupted_secure_store_provisioning_remains_disconnectable(tmp_path, monkeypatch):
    _, _, pilot, provider, store, _ = connected(tmp_path)
    pilot.disconnect()
    put = store.put

    def write_then_interrupt(key, value):
        put(key, value)
        raise GmailError("gmail_secure_store_unavailable")

    monkeypatch.setattr(store, "put", write_then_interrupt)
    with pytest.raises(GmailError):
        grant(pilot)
    assert pilot.status()["state"] == "connecting"
    assert store.values
    pilot.poll()
    assert provider.reads == []
    with pytest.raises(GmailError):
        grant(pilot)
    assert pilot.disconnect()["local_removal"] == "removed"
    assert store.values == {}
    monkeypatch.setattr(store, "put", put)
    grant(pilot)
    assert pilot.status()["state"] == "connected"


def test_fair_bounded_polling_does_not_depend_on_wall_clock_progress(tmp_path):
    _, app_id, pilot, provider, _, _ = connected(tmp_path)
    for index in range(6):
        pilot.authorize_thread(app_id, f"thread{index}", 1, True, connection_scope(pilot))
    for _ in range(3):
        pilot.poll()
    assert len(provider.reads) == 12
    assert all(provider.reads.count(f"thread{index}") == 2 for index in range(6))
