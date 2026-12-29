"""Compose explicit preparation controls using the selected source/provider policy."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

from study_abroad.application.runtime import open_workflow
from study_abroad.application.tool_runtime import live_inspection_service
from study_abroad.application.workflow import WorkflowService
from study_abroad.infrastructure.providers.routes import SUBSCRIPTION_MODELS


@contextmanager
def open_preparation_workflow(
    workspace: Path,
    *,
    provider: str = "fixture",
    fixtures: Path | None = None,
    source_hosts: list[str] | None = None,
    fixture_outcome: Literal["success", "rejection", "timeout", "handoff"] = "handoff",
    budget_ledger: Path | None = None,
    search_provider: str = "none",
) -> Iterator[WorkflowService]:
    inspection = None
    if provider == "fixture":
        if fixtures is None or source_hosts or search_provider != "none":
            raise ValueError("Fixture preparation requires only a fixture directory.")
    elif provider in SUBSCRIPTION_MODELS or provider == "deepseek":
        if fixtures is not None or not source_hosts:
            raise ValueError("Live preparation requires source hosts without fixtures.")
        inspection = live_inspection_service(
            provider=provider,
            cache=workspace / "programme-evidence",
            source_hosts=source_hosts,
            budget_ledger=budget_ledger,
            search_provider=search_provider,
        )
    else:
        raise ValueError(
            "Select fixture, codex-subscription, codex-subscription-sol, "
            "codex-subscription-astra or deepseek."
        )
    with open_workflow(
        workspace, fixtures, fixture_outcome=fixture_outcome, inspection_service=inspection
    ) as service:
        yield service
