"""Temporary SQLite contention must not replay in-flight research work."""

import sqlite3

import pytest

from study_abroad.application.errors import ApplicationStorageBusy, ApplicationStorageError
from study_abroad.application.research_jobs import ResearchJobs
from study_abroad.clients.terminal.research_jobs import _poll_retry
from study_abroad.infrastructure.persistence.database import initialize_database


def test_idle_poll_recovers_after_real_competing_database_lock(tmp_path, capsys):
    database = tmp_path / "applications.sqlite3"
    initialize_database(database)
    lock = sqlite3.connect(database)
    lock.execute("BEGIN EXCLUSIVE")
    waits = []

    def release_lock(delay):
        waits.append(delay)
        lock.rollback()

    try:
        result = ResearchJobs(tmp_path)._run_once_locked(
            poll_retry_wait=release_lock, on_poll_retry=_poll_retry
        )
    finally:
        lock.close()
    assert result == {"ok": True, "data": {"idle": True}}
    assert waits == [1]
    assert capsys.readouterr().out == (
        '{"research_worker": "waiting", "error_code": "storage_busy", '
        '"retry": 1, "max_retries": 2}\n'
    )


def test_persistent_busy_is_bounded_and_hard_storage_failure_is_not_retried(tmp_path, monkeypatch):
    jobs = ResearchJobs(tmp_path)
    calls, waits = [], []

    def busy():
        calls.append(True)
        raise ApplicationStorageBusy("Application storage is temporarily busy.")

    monkeypatch.setattr(jobs, "_claim_next", busy)
    with pytest.raises(ApplicationStorageBusy):
        jobs._run_once_locked(poll_retry_wait=waits.append)
    assert len(calls) == 3
    assert waits == [1, 2]

    def corrupt():
        raise ApplicationStorageError("Invalid schema")

    monkeypatch.setattr(jobs, "_claim_next", corrupt)
    waits.clear()
    with pytest.raises(ApplicationStorageError, match="Invalid schema"):
        jobs._run_once_locked(poll_retry_wait=waits.append)
    assert waits == []


def test_inflight_contention_never_enters_poll_retry(tmp_path, monkeypatch):
    jobs = ResearchJobs(tmp_path)
    claims, executions, waits = [], [], []
    job = object()

    def claim():
        claims.append(True)
        return job

    def execute(claimed):
        assert claimed is job
        executions.append(True)
        raise ApplicationStorageBusy("Busy after dispatch")

    monkeypatch.setattr(jobs, "_claim_next", claim)
    monkeypatch.setattr(jobs, "_execute", execute)
    with pytest.raises(ApplicationStorageBusy):
        jobs._run_once_locked(poll_retry_wait=waits.append)
    assert len(claims) == len(executions) == 1
    assert waits == []


def test_shutdown_during_poll_backoff_does_not_claim_again(tmp_path, monkeypatch):
    jobs = ResearchJobs(tmp_path)
    calls = []

    def busy():
        calls.append(True)
        raise ApplicationStorageBusy("Busy before dispatch")

    def shutdown(_delay):
        jobs.shutdown_requested = True

    monkeypatch.setattr(jobs, "_claim_next", busy)
    assert jobs._run_once_locked(poll_retry_wait=shutdown) == {"ok": True, "data": {"idle": True}}
    assert len(calls) == 1
