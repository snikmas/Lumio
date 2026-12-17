"""Background failures must be visible without disclosing messages or retrying sends."""

import asyncio
from pathlib import Path

from fastapi import FastAPI
from pytest import LogCaptureFixture, MonkeyPatch
from test_gmail_pilot import connected, connection_scope

from study_abroad.api.gmail import gmail_lifespan
from study_abroad.infrastructure.gmail_provider import GmailError


def test_delayed_thread_recovery_and_disconnect(tmp_path: Path) -> None:
    _, app_id, pilot, provider, _, now = connected(tmp_path)
    pilot.authorize_thread(app_id, "monitored", 1, True, connection_scope(pilot))
    pilot.poll()
    last = now[0]
    now[0] += 60
    provider.messages["monitored"] = GmailError()
    pilot.poll()
    status = pilot.status()
    assert status["last_successful_check"] == last
    assert status["monitoring_problem"] == "provider"
    assert status["monitoring_failed_at"] == now[0]
    now[0] += 60
    del provider.messages["monitored"]
    pilot.poll()
    assert pilot.status()["monitoring_problem"] is None
    assert pilot.status()["last_successful_check"] == now[0]
    pilot.disconnect(False)
    assert not pilot.status().get("monitoring_problem")


def test_internal_error_stops_monitor_privately_and_restart_recovers(
    tmp_path: Path, monkeypatch: MonkeyPatch, caplog: LogCaptureFixture
) -> None:
    _, _, pilot, _, _, now = connected(tmp_path)
    app = FastAPI()
    app.state.gmail = pilot
    calls = 0

    def fail() -> None:
        nonlocal calls
        calls += 1
        raise RuntimeError("private synthetic content")

    async def observe(failed: bool) -> None:
        async with gmail_lifespan(app):
            async with asyncio.timeout(5):
                while (pilot.monitor_failure is not None) != failed:
                    await asyncio.sleep(0.01)

    with monkeypatch.context() as patch:
        patch.setattr(pilot, "poll", fail)
        asyncio.run(observe(True))
    assert calls == 1
    status = pilot.status()
    assert status["monitoring_problem"] == "internal"
    assert status["monitoring_failed_at"] == now[0]
    assert status["last_successful_check"] is None
    assert "background monitoring stopped" in caplog.text
    assert "private synthetic content" not in str(status) + caplog.text
    asyncio.run(observe(False))
    assert not pilot.status()["monitoring_problem"]
