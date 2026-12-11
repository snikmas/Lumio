"""Durable research records, composition, and preserved policy fingerprints."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from study_abroad.application.preparation_contracts import ContractModel, InspectProgrammeRequest
from study_abroad.application.preparation_tasks import PreparationTasks
from study_abroad.application.preparation_workflows import (
    PendingQuestion,
)
from study_abroad.application.tool_runtime import WorkspaceApplications, live_inspection_service
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.preparation_workflows import (
    WorkspacePreparationRepository,
)

ACTIVE = {"queued", "running"}
SHIPPED_FIXTURES = ("tests", "fixtures", "programmes")


def now() -> datetime:
    return datetime.now(UTC)


def fingerprint(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class ResearchConfiguration(ContractModel):
    provider: Literal["fixture", "codex-subscription", "codex-subscription-sol", "deepseek"]
    fixtures: str | None = None
    source_hosts: list[Annotated[str, Field(min_length=1, max_length=253)]] = Field(
        default_factory=list
    )
    search_provider: Literal["none", "deepseek"] = "none"
    # Non-secret policy identity includes model/reasoning, prompts, schema and limits.
    policy: Annotated[str, Field(min_length=1, max_length=700)]
    runtime_version: Literal[1] = 1

    @model_validator(mode="after")
    def source_policy(self) -> Self:
        if self.provider == "fixture":
            if not self.fixtures or self.source_hosts or self.search_provider != "none":
                raise ValueError("Fixture jobs require only a fixture directory.")
        elif self.fixtures or not self.source_hosts:
            raise ValueError("Live jobs require explicit source hosts without fixtures.")
        if len(self.source_hosts) > 30 or any(
            any(c in host for c in "/:@?# ") for host in self.source_hosts
        ):
            raise ValueError("Supply bounded exact public source host names.")
        return self

    @classmethod
    def capture(
        cls,
        workspace: Path | str,
        *,
        provider: Literal[
            "fixture", "codex-subscription", "codex-subscription-sol", "deepseek"
        ] = "fixture",
        fixtures: Path | str | None = None,
        source_hosts: list[str] | None = None,
        search_provider: Literal["none", "deepseek"] = "none",
    ) -> Self:
        # Construction does not dispatch and does not open provider credentials.
        provisional = cls(
            provider=provider,
            fixtures=str(Path(fixtures).resolve()) if fixtures else None,
            source_hosts=sorted(set(h.lower() for h in (source_hosts or []))),
            search_provider=search_provider,
            policy="pending",
        )
        tasks = compose_tasks(Path(workspace), provisional)
        if (
            tasks.staged()
            and len(
                tasks.staged_service().cache_namespace
                + ":"
                + tasks.staged_backend().policy_identity()
            )
            > 500
        ):
            raise ValueError(
                "Source policy exceeds the preserved-stage limit; use fewer source hosts."
            )
        return cls.model_validate(
            {**provisional.model_dump(), "policy": policy_identity(tasks, provisional)}
        )


class ResearchJob(ContractModel):
    job_id: UUID
    chat_id: UUID
    workflow_id: UUID
    workflow_revision: int
    request_revision: int
    request: InspectProgrammeRequest
    configuration: ResearchConfiguration
    session_policy: JsonObject | None = None
    dispatch_prepared: bool = False
    opportunity_id: UUID | None = None
    session_route: str | None = None
    state: Literal[
        "queued",
        "running",
        "completed",
        "awaiting_clarification",
        "failed",
        "interrupted",
        "cancelled",
    ] = "queued"
    action_key: Annotated[str, Field(min_length=1, max_length=128)]
    attempts: Annotated[int, Field(ge=1, le=3)] = 1
    owner_token: UUID | None = None
    result_ref: UUID | None = None
    clarification: PendingQuestion | None = None
    error_code: str | None = None
    created_at: datetime = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)
    started_at: datetime | None = None
    finished_at: datetime | None = None


def _fixture_directory(configuration: ResearchConfiguration) -> Path:
    assert configuration.fixtures is not None
    return Path(configuration.fixtures)


def compose_tasks(workspace: Path, configuration: ResearchConfiguration) -> PreparationTasks:
    applications = WorkspaceApplications(workspace / "applications.sqlite3")
    source = None
    service = None
    if configuration.provider == "fixture":
        from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

        source = FixtureProgrammeSource(_fixture_directory(configuration))
    else:
        service = live_inspection_service(
            provider=configuration.provider,
            cache=workspace / "programme-evidence",
            source_hosts=configuration.source_hosts,
            search_provider=configuration.search_provider,
        )
    return PreparationTasks(
        repository=WorkspacePreparationRepository(applications),
        applications=applications,
        source_mode="fixture" if configuration.provider == "fixture" else "live",
        source_adapter=source,
        inspection_service=service,
    )


def policy_identity(tasks: PreparationTasks, configuration: ResearchConfiguration) -> str:
    if tasks.staged():
        client = tasks.staged_backend().client
        return _live_policy_identity(tasks, getattr(client, "timeout_seconds", None))
    return _fixture_policy(_fixture_directory(configuration))


def _live_policy_identity(tasks: PreparationTasks, timeout_seconds: float | None) -> str:
    """Fingerprint every current policy field, with one explicit model deadline."""
    client = tasks.staged_backend().client
    from study_abroad.infrastructure.providers import codex_subscription, deepseek

    return "live:" + fingerprint(
        [
            tasks.staged_service().cache_namespace,
            tasks.staged_backend().policy_identity(),
            [
                timeout_seconds,
                getattr(client, "login_timeout_seconds", None),
                getattr(client, "context_scope", None),
            ],
            [
                getattr(client, "model", codex_subscription.MODEL),
                codex_subscription.REASONING_EFFORT,
                codex_subscription.MAX_INPUT_BYTES,
                codex_subscription.MAX_OUTPUT_BYTES,
            ],
            [deepseek.MODEL, deepseek.MAX_TOKENS, deepseek.DAILY_LIMIT_MICROCNY],
        ]
    )


def _legacy_codex_policy_matches(tasks: PreparationTasks, policy: str) -> bool:
    from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient

    if not tasks.staged():
        return False
    client = tasks.staged_backend().client
    # Only the intentional 120 -> None default change is compatible. Model,
    # source/search/privacy policy, login timeout and limits still match exactly.
    return (
        isinstance(client, CodexSubscriptionClient)
        and client.timeout_seconds is None
        and _live_policy_identity(tasks, 120) == policy
    )


def _fixture_policy(directory: Path) -> str:
    # Retain the existing fingerprint format so saved jobs still verify.
    files = [
        [path.name, hashlib.sha256(path.read_bytes()).hexdigest()]
        for path in sorted(directory.glob("*.json"))
    ]
    return "fixture:" + hashlib.sha256(json.dumps(files).encode()).hexdigest()
