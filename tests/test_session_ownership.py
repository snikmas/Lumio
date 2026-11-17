"""Cross-process polling/turn ownership, with local fixtures and no paid retries."""

import select
import stat
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from contextlib import contextmanager

import pytest
from test_chat_sessions import FIXTURES, URL, runtime
from test_preparation_graph import REQUEST, interrupt_after, live_runtime

from study_abroad.agent.chat import ChatError
from study_abroad.infrastructure.persistence import sessions

READ_VIEW = """
import sys
from pathlib import Path
from study_abroad.application.chat_runtime import create_chat_runtime
rt = create_chat_runtime(workspace=Path(sys.argv[1]), provider='fixture',
                         fixtures=Path(sys.argv[2]))
original = rt.preparation_tasks.context
def paused_context(identifier, *, recovery_allowed=False):
    if recovery_allowed:
        print('locked', flush=True)
        sys.stdin.readline()
    return original(identifier, recovery_allowed=recovery_allowed)
rt.preparation_tasks.context = paused_context
rt.view(sys.argv[3])
"""

WRITE_CLAIM = """
import sys
from pathlib import Path
from study_abroad.infrastructure.persistence.sessions import SessionStore
with SessionStore(Path(sys.argv[1])).claim(sys.argv[2]):
    print('locked', flush=True)
    sys.stdin.readline()
"""


@contextmanager
def held_process(script, *args):
    process = subprocess.Popen(
        [sys.executable, "-u", "-c", script, *map(str, args)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        ready, _, _ = select.select([process.stdout], [], [], 10)
        assert ready, "Ownership subprocess did not reach its barrier."
        assert process.stdout.readline().strip() == "locked"
        yield process
    finally:
        if process.poll() is None:
            process.stdin.write("release\n")
            process.stdin.flush()
        _, error = process.communicate(timeout=10)
        assert process.returncode == 0, error


def test_poll_projection_does_not_reject_or_replay_a_new_turn(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    before = rt.send(chat, f"inspect {URL} --provisional")
    task = before["workflow_summary"]
    with ThreadPoolExecutor(max_workers=1) as pool:
        with held_process(READ_VIEW, tmp_path, FIXTURES, chat):
            sent = pool.submit(rt.send, chat, "help", expected_context=before["context_revision"])
            # The writer waits for the existing read, rather than rejecting it.
            with pytest.raises(TimeoutError):
                sent.result(timeout=0.1)
        after = sent.result(timeout=10)
    assert after["status"] == "idle"
    assert after["pending"] == []
    assert after["workflow_summary"] == task
    assert after["messages"][: len(before["messages"])] == before["messages"]
    assert [
        m["data"]["content"]
        for m in after["messages"][len(before["messages"]) :]
        if m["type"] == "human"
    ] == ["help"]
    assert len(after["messages"]) == len(before["messages"]) + 2
    assert rt.applications.list() == []


def test_active_process_excludes_mutations_but_allows_safe_view_stop_and_revocation(
    tmp_path, monkeypatch
):
    rt = live_runtime(tmp_path)
    chat = rt.create(cloud_consent=True)["session_id"]
    with monkeypatch.context() as patch:
        interrupt_after(patch, "gather_sources")
        with pytest.raises(KeyboardInterrupt):
            rt.preparation_control(chat, "start", REQUEST)
    with held_process(WRITE_CLAIM, rt.store.directory, chat):
        observed = rt.view(chat)
        progress = observed["workflow_summary"]["progress"]
        assert observed["workflow_summary"]["phase"] == "researching"
        assert not {"continue", "retry", "refresh"}.intersection(progress["allowed_actions"])
        with pytest.raises(ChatError) as error:
            rt.send(chat, "help")
        assert error.value.code == "session_busy"
        assert rt.stop(chat)["status"] == "stopping"
        rt.consent(chat, granted=False)
        info = rt.store.get(chat)
        assert info["stop_requested"]
        assert not info["cloud_consent"]
        assert rt.view(chat)["messages"] == observed["messages"]
    assert "continue" in rt.view(chat)["workflow_summary"]["progress"]["allowed_actions"]


def test_projection_wait_is_bounded_and_releases_mutation_ownership(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    monkeypatch.setattr(sessions, "_PROJECTION_WAIT_SECONDS", 0.03)
    with rt.store.observe(chat):
        with pytest.raises(ChatError) as error:
            with rt.store.claim(chat):
                pytest.fail("A mutation entered while an observer held its projection.")
        assert error.value.code == "session_busy"
    # The timed-out writer must not strand the mutation gate or projection lock.
    with rt.store.claim(chat):
        with pytest.raises(ChatError) as error:
            with rt.store.claim(chat):
                pytest.fail("Concurrent mutations acquired ownership.")
        assert error.value.code == "session_busy"
    for path in (rt.store.directory / "locks").iterdir():
        assert stat.S_IMODE(path.stat().st_mode) == 0o600


@pytest.mark.parametrize("preexisting_stop", [False, True])
def test_stop_during_projection_wait_cancels_queued_preparation_action(
    tmp_path, monkeypatch, preexisting_stop
):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    if preexisting_stop:
        rt.stop(chat)
    gate_owned = threading.Event()
    original_lock = rt.store._lock
    performed = []
    original_perform = rt.preparation_tasks.perform
    request = {"source_url": URL, "allow_provisional": True}

    @contextmanager
    def tracked_lock(*args, **kwargs):
        with original_lock(*args, **kwargs):
            if not kwargs.get("projection"):
                gate_owned.set()
            yield

    def tracked_perform(*args, **kwargs):
        performed.append(args)
        return original_perform(*args, **kwargs)

    monkeypatch.setattr(rt.store, "_lock", tracked_lock)
    monkeypatch.setattr(rt.preparation_tasks, "perform", tracked_perform)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with held_process(READ_VIEW, tmp_path, FIXTURES, chat):
            queued = pool.submit(rt.preparation_control, chat, "start", request)
            assert gate_owned.wait(5)
            assert rt.stop(chat)["status"] == "stopping"
        with pytest.raises(ChatError) as error:
            queued.result(timeout=10)
    assert error.value.code == "session_stopped"
    assert performed == []
    assert rt.store.get(chat)["stop_requested"]
    assert rt.applications.list() == []
    # A genuinely later explicit action can still clear that retained stop.
    result = rt.preparation_control(chat, "start", request)
    assert result["ok"], result
    assert len(performed) == 1
    assert not rt.store.get(chat)["stop_requested"]
