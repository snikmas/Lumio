import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta

import pytest

from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
    ResearchFailure,
    ResearchResult,
    RetrievedPage,
)
from study_abroad.domain.models import PreparationState, SourceMode

NOW = datetime(2026, 11, 11, 8, tzinfo=UTC)


class Backend:
    def __init__(self, result):
        self.result = result
        self.calls = []
        self.failure = None

    def research(self, source_url, intake):
        self.calls.append((source_url, intake))
        if self.failure:
            raise self.failure
        return self.result.model_copy(deep=True)


@pytest.fixture
def research(draft):
    draft = draft.model_copy(deep=True)
    text = "\n".join(e.excerpt for e in draft.evidence)
    page = RetrievedPage(url=draft.target.candidate_url, text=text, checked_at=NOW)
    for evidence in draft.evidence:
        evidence.url = page.url
        evidence.mode = SourceMode.LIVE
        evidence.checked_at = page.checked_at
        evidence.source_version = page.source_version
    return ResearchResult(draft=draft, pages=[page])


def test_cache_reuse_exact_scope_restart_and_explicit_refresh(tmp_path, research):
    backend = Backend(research)
    service = LiveProgrammeInspectionService(backend, cache_path=tmp_path, clock=lambda: NOW)
    url = str(research.draft.target.candidate_url)
    intake = research.draft.target.intake
    first = service.inspect(url, intake)
    assert first.provenance["reused"] is False
    assert service.inspect(url, intake).provenance["reused"] is True
    reopened = LiveProgrammeInspectionService(backend, cache_path=tmp_path, clock=lambda: NOW)
    assert reopened.inspect(url, intake).draft == first.draft
    assert len(backend.calls) == 1
    assert reopened.inspect(url, intake, refresh=True).provenance["reused"] is False
    assert len(backend.calls) == 2
    # An omitted intake is its own lookup scope, even for the same URL.
    service.inspect(url)
    assert len(backend.calls) == 3


def test_specific_research_gaps_survive_save_refresh_failure_and_process_restart(
    tmp_path, research
):
    from study_abroad.application.runtime import open_workflow

    gap = "Reference-letter instructions are portal-only; ask the applicant to check the portal."
    backend = Backend(research)
    backend.result.warnings = [gap]
    inspection = LiveProgrammeInspectionService(backend, clock=lambda: NOW)
    with open_workflow(tmp_path, inspection_service=inspection) as workflow:
        workflow.clock = lambda: NOW
        draft = workflow.inspect_programme(
            str(research.draft.target.candidate_url), research.draft.target.intake
        ).data.draft
        identifier = workflow.safe_save_application(draft)
        assert gap in workflow.get_application_status(identifier).unknowns
        added = "A linked language-requirements page was inaccessible."
        backend.result.warnings.append(added)
        workflow.refresh_requirements(identifier)
        assert added in workflow.get_application_status(identifier).unknowns
        backend.failure = ResearchFailure("source_unavailable", "Controlled refresh failure.")
        with pytest.raises(ResearchFailure):
            workflow.refresh_requirements(identifier)
        assert workflow.get_application(identifier).draft.source_gaps == [gap, added]
    command = """
import json, sys
from pathlib import Path
from uuid import UUID
from study_abroad.application.tool_runtime import WorkspaceApplications
repository = WorkspaceApplications(Path(sys.argv[1]))
print(repository.status(UUID(sys.argv[2])).model_dump_json())
"""
    child = subprocess.run(
        [sys.executable, "-c", command, str(tmp_path / "applications.sqlite3"), str(identifier)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert child.returncode == 0, child.stderr
    status = json.loads(child.stdout)
    assert gap in status["unknowns"] and added in status["unknowns"]
    assert status["refresh_error"].startswith("source_unavailable")


def test_stale_cache_failure_is_explicit_and_original_evidence_is_preserved(tmp_path, research):
    backend = Backend(research)
    service = LiveProgrammeInspectionService(backend, cache_path=tmp_path, clock=lambda: NOW)
    url = str(research.draft.target.candidate_url)
    service.inspect(url)
    original = next(tmp_path.glob("*.json")).read_text()
    backend.failure = ResearchFailure("source_unavailable", "Official source is inaccessible.")
    later = LiveProgrammeInspectionService(
        backend, cache_path=tmp_path, clock=lambda: NOW + timedelta(days=2)
    )
    with pytest.raises(ResearchFailure) as error:
        later.inspect(url)
    assert error.value.code == "source_unavailable"
    assert error.value.metadata == {
        "previous_evidence_available": True,
        "cached_evidence_stale": True,
    }
    assert next(tmp_path.glob("*.json")).read_text() == original


@pytest.mark.parametrize(
    ("mutation", "code"),
    [
        (
            lambda r: setattr(
                r.draft.target,
                "candidate_url",
                RetrievedPage(
                    url="https://other.invalid", text="Different source", checked_at=NOW
                ).url,
            ),
            "source_scope_mismatch",
        ),
        (lambda r: setattr(r.draft.evidence[0], "mode", SourceMode.FIXTURE), "invalid_provenance"),
        (
            lambda r: setattr(r.draft.evidence[0], "excerpt", "Invented evidence"),
            "unsupported_evidence",
        ),
        (
            lambda r: setattr(r.draft.evidence[0], "source_version", "invented-version"),
            "unsupported_evidence",
        ),
        (
            lambda r: setattr(r.draft.evidence[0], "applicable_scope", "Different programme"),
            "missing_scope",
        ),
        (
            lambda r: setattr(r.draft.requirements[0], "applicable_scope", "Different programme"),
            "missing_scope",
        ),
    ],
)
def test_research_provenance_and_scope_are_checked_before_cache(research, tmp_path, mutation, code):
    url = str(research.draft.target.candidate_url)
    mutation(research)
    service = LiveProgrammeInspectionService(
        Backend(research), cache_path=tmp_path, clock=lambda: NOW
    )
    with pytest.raises(ResearchFailure) as error:
        service.inspect(url)
    assert error.value.code == code
    assert list(tmp_path.iterdir()) == []


def test_wrong_intake_is_rejected_but_unknown_intake_stays_provisional(research):
    backend = Backend(research)
    service = LiveProgrammeInspectionService(backend, clock=lambda: NOW)
    url = str(research.draft.target.candidate_url)
    with pytest.raises(ResearchFailure) as error:
        service.inspect(url, "September 2028")
    assert error.value.code == "source_intake_mismatch"
    backend.result.draft.target.intake = None
    backend.result.draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    result = service.inspect(url, "September 2028")
    assert result.draft.target.intake is None
    assert result.draft.preparation_state == "needs_target_clarification"
    assert result.provenance["requested_intake"] == "September 2028"


def test_stale_or_future_backend_evidence_is_not_fresh_success(research):
    for clock in (NOW + timedelta(days=2), NOW - timedelta(seconds=1)):
        service = LiveProgrammeInspectionService(Backend(research), clock=lambda value=clock: value)
        with pytest.raises(ResearchFailure) as error:
            service.inspect(str(research.draft.target.candidate_url))
        assert error.value.code == "stale_evidence"


def test_live_invoke_reuses_inspection_only_and_returns_failure_metadata(research):
    class NoIO:
        def read(self, source_url):
            pytest.fail("Live inspection unexpectedly used the fixture adapter")

        def save(self, draft):
            pytest.fail("Inspection unexpectedly saved an application")

    backend = Backend(research)
    service = LiveProgrammeInspectionService(backend, clock=lambda: NOW)
    tool = build_preparation_tools(
        repository=NoIO(), source_adapter=NoIO(), inspection_service=service
    )[0]
    arguments = {
        "source_url": str(research.draft.target.candidate_url),
        "intake": research.draft.target.intake,
    }
    first = tool.invoke(arguments)
    assert first["ok"] is True
    assert first["data"]["saved"] is False
    assert first["data"]["provenance"]["mode"] == "live"
    assert tool.invoke(arguments)["data"]["provenance"]["reused"] is True
    backend.failure = ResearchFailure("provider_unavailable", "Selected provider is unavailable.")
    failure = tool.invoke({**arguments, "refresh": True})
    assert failure == {
        "kind": "failure",
        "data": None,
        "ok": False,
        "error": {
            "code": "provider_unavailable",
            "message": "The selected research route or source access is unavailable.",
            "next_action": "Correct configuration, access or source before a new inspection. "
            "No fallback was used.",
            "previous_evidence_available": True,
            "cached_evidence_stale": False,
        },
    }


def test_invalid_backend_output_is_sanitized():
    class Malformed:
        def research(self, source_url, intake):
            return {"secret-marker": "invalid output"}

    service = LiveProgrammeInspectionService(Malformed(), clock=lambda: NOW)
    with pytest.raises(ResearchFailure) as error:
        service.inspect("https://example.invalid/msc")
    assert error.value.code == "invalid_research"
    assert "secret-marker" not in str(error.value)


def test_freshness_uses_research_completion_time(research):
    times = iter([NOW - timedelta(seconds=5), NOW])
    service = LiveProgrammeInspectionService(Backend(research), clock=lambda: next(times))
    assert service.inspect(str(research.draft.target.candidate_url)).provenance["mode"] == "live"


def test_cache_namespace_separates_provider_and_policy_reuse(tmp_path, research):
    backend = Backend(research)
    url = str(research.draft.target.candidate_url)
    first = LiveProgrammeInspectionService(
        backend, cache_path=tmp_path, cache_namespace="provider-a/policy-1", clock=lambda: NOW
    )
    first.inspect(url)
    changed = LiveProgrammeInspectionService(
        backend, cache_path=tmp_path, cache_namespace="provider-b/policy-2", clock=lambda: NOW
    )
    assert changed.inspect(url).provenance["reused"] is False
    assert len(backend.calls) == 2


def test_cache_rejects_symlink_directory_and_entry(tmp_path, research):
    backend = Backend(research)
    url = str(research.draft.target.candidate_url)
    real = tmp_path / "real"
    real.mkdir()
    alias = tmp_path / "alias"
    alias.symlink_to(real, target_is_directory=True)
    service = LiveProgrammeInspectionService(backend, cache_path=alias, clock=lambda: NOW)
    with pytest.raises(ResearchFailure, match="symbolic links"):
        service.inspect(url)
    assert not backend.calls
    service = LiveProgrammeInspectionService(backend, cache_path=real, clock=lambda: NOW)
    service.inspect(url)
    entry = next(real.glob("*.json"))
    benign = tmp_path / "benign.json"
    entry.rename(benign)
    entry.symlink_to(benign)
    reopened = LiveProgrammeInspectionService(backend, cache_path=real, clock=lambda: NOW)
    with pytest.raises(ResearchFailure, match="symbolic links"):
        reopened.inspect(url)
    assert len(backend.calls) == 1
