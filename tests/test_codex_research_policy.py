"""Synthetic queued jobs retain only the exact legacy Codex deadline policy."""

from types import SimpleNamespace

import pytest
from test_live_programme_backend import Fetcher, Search, extraction
from test_preparation_graph import REQUEST

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.research_jobs import (
    ResearchConfiguration,
    ResearchJobs,
    compose_tasks,
    policy_identity,
)
from study_abroad.infrastructure.providers import codex_subscription, deepseek
from study_abroad.infrastructure.sources import live_programme


@pytest.fixture
def legacy_job(tmp_path):
    def make(*, old_timeout=120):
        settings = SimpleNamespace(timeout=old_timeout, change=lambda backend: None)
        calls = []
        configuration = ResearchConfiguration(
            provider="codex-subscription-sol", source_hosts=["example.edu"], policy="pending"
        )

        def tasks_factory(workspace, config):
            tasks = compose_tasks(workspace, config)
            assert tasks.inspection_service is not None
            backend = tasks.inspection_service.backend
            backend.fetcher = Fetcher()
            backend.client.timeout_seconds = settings.timeout

            def complete(**kwargs):
                calls.append(kwargs)
                return extraction()

            backend.client.complete = complete
            settings.change(backend)
            return tasks

        configuration.policy = policy_identity(
            tasks_factory(tmp_path, configuration), configuration
        )
        jobs = ResearchJobs(tmp_path, configuration, tasks_factory=tasks_factory)
        runtime = create_chat_runtime(
            workspace=tmp_path, provider=configuration.provider, source_hosts=["example.edu"]
        )
        chat = runtime.create(cloud_consent=True)["session_id"]
        queued = jobs.perform(
            "enqueue", chat_id=chat, action_id="synthetic-enqueue", request=REQUEST
        )
        assert queued["ok"], queued
        assert queued["data"]["state"] == "queued"
        assert calls == []
        settings.timeout = None
        return jobs, queued["data"], settings, calls

    return make


def test_exact_legacy_120_second_job_resumes_with_save_available_and_unchanged_policy(legacy_job):
    jobs, queued, _, calls = legacy_job()
    original_policy = jobs.configuration.policy
    current_policy = policy_identity(
        jobs.tasks_factory(jobs.workspace, jobs.configuration), jobs.configuration
    )
    assert current_policy != original_policy
    result = jobs.run_once()
    assert result["ok"], result
    assert result["data"]["state"] == "completed", result
    assert result["data"]["job_id"] == queued["job_id"]
    assert len(calls) == 1
    assert "save" in result["data"]["allowed_actions"]
    assert jobs.configuration.policy == original_policy
    with jobs.repository.transaction(write=False) as tx:
        assert jobs._load(tx, queued["job_id"]).configuration.policy == original_policy


@pytest.mark.parametrize("old_timeout", [90, 121, 180])
def test_other_historical_deadlines_do_not_gain_compatibility(legacy_job, old_timeout):
    jobs, _, _, calls = legacy_job(old_timeout=old_timeout)
    result = jobs.run_once()
    assert result["data"]["state"] == "failed", result
    assert result["data"]["error_code"] == "refresh_required"
    assert calls == []


@pytest.mark.parametrize(
    "change",
    ["model", "source", "search", "privacy", "login", "deadline", "prompt", "limits", "budget"],
)
def test_legacy_deadline_compatibility_does_not_allow_other_policy_drift(
    legacy_job, monkeypatch, change
):
    jobs, _, settings, calls = legacy_job()

    def drift(backend):
        if change == "model":
            backend.client.model = "gpt-6-luna"
        elif change == "source":
            backend.fetcher.allowed_hosts = frozenset({"other.example.edu"})
        elif change == "search":
            backend.search = Search()
            backend.allow_search = True
        elif change == "privacy":
            backend.client.context_scope = "chat"
        elif change == "login":
            backend.client.login_timeout_seconds = 11
        elif change == "deadline":
            backend.client.timeout_seconds = 180

    settings.change = drift
    if change == "prompt":
        monkeypatch.setattr(live_programme, "EXTRACTION_PROMPT", "Changed synthetic instructions")
    elif change == "limits":
        monkeypatch.setattr(codex_subscription, "MAX_OUTPUT_BYTES", 128_000)
    elif change == "budget":
        monkeypatch.setattr(deepseek, "DAILY_LIMIT_MICROCNY", 1_000_000)
    result = jobs.run_once()
    assert result["data"]["state"] == "failed", result
    assert result["data"]["error_code"] == "refresh_required"
    assert calls == []
