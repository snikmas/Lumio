"""Explicit tool composition; no settings, credentials, or source-mode fallback."""

from __future__ import annotations

import builtins
import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Unpack
from uuid import UUID, uuid5

from alembic.util.exc import CommandError
from langchain_core.tools import BaseTool
from sqlalchemy.exc import SQLAlchemyError

from study_abroad.agent.tools import build_tools
from study_abroad.application.errors import ApplicationStorageBusy, ApplicationStorageError
from study_abroad.application.operation_context import OperationContext
from study_abroad.application.ports import ProgrammeSource
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.models import Application, ApplicationDraft
from study_abroad.domain.workflow import TargetResolution, WorkflowStatus
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
    sqlite_storage_busy,
)
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

if TYPE_CHECKING:
    from study_abroad.application.workflow import WorkflowService


# One development allowance across chat sessions and temporary application
# workspaces. Tests can inject their own ledger without contacting a provider.
def default_development_ledger() -> Path:
    project = Path(__file__).resolve().parents[3]
    if (project / "pyproject.toml").is_file() and (project / "src/study_abroad").is_dir():
        # Preserve existing source installs' allowance, including web/terminal sharing.
        return project / "data/development-costs.sqlite3"
    configured = os.environ.get("XDG_DATA_HOME")
    data = (
        Path(configured)
        if configured and Path(configured).is_absolute()
        else Path.home() / ".local/share"
    )
    # One per-user allowance for packaged clients, never one per chat/workspace.
    return data / "lumio/development-costs.sqlite3"


DEFAULT_DEVELOPMENT_LEDGER = default_development_ledger()
# Public multi-page extraction has a larger bounded wall-time allowance than
# ordinary chat (90s) or source discovery (30s). This includes OMP startup and
# stays below the browser proxy's 300s timeout. Wire/token/budget policy is unchanged.
DEEPSEEK_EXTRACTION_TIMEOUT_SECONDS = 180


class WorkspaceApplications:
    """Open storage on demand; reads migrate existing databases but never create them."""

    def __init__(
        self,
        path: Path,
        *,
        source_adapter: ProgrammeSource | None = None,
        inspection_service: LiveProgrammeInspectionService | None = None,
    ) -> None:
        self.path = path
        self.source_adapter = source_adapter
        self.inspection_service = inspection_service

    @contextmanager
    def _open(self, *, initialize: bool = False) -> Iterator[SQLiteApplicationRepository]:
        try:
            if not initialize and not self.path.is_file():
                raise ApplicationStorageError("No workspace database exists at the selected path.")
            initialize_database(self.path, require_existing=not initialize)
            engine = create_sqlite_engine(self.path)
        except (OSError, SQLAlchemyError, CommandError, ValueError) as error:
            if sqlite_storage_busy(error):
                raise ApplicationStorageBusy("Application storage is temporarily busy.") from None
            raise ApplicationStorageError("Application storage could not be opened.") from None
        try:
            yield SQLiteApplicationRepository(engine)
        finally:
            engine.dispose()

    def save(self, draft: ApplicationDraft) -> UUID:
        with self._open(initialize=True) as repository:
            return repository.save(draft)

    def get(self, application_id: UUID) -> Application:
        with self._open() as repository:
            return repository.get(application_id)

    def list(self) -> list[Application]:
        # A new workspace has no applications yet. stat() distinguishes absence
        # from inaccessible storage; existing invalid files still go through _open.
        try:
            self.path.stat()
        except FileNotFoundError:
            return []
        except OSError:
            raise ApplicationStorageError("Application storage could not be opened.") from None
        with self._open() as repository:
            return repository.list()

    def _workflow(self, repository: SQLiteApplicationRepository) -> WorkflowService:
        from study_abroad.application.workflow import WorkflowService
        from study_abroad.infrastructure.documents import LocalDocumentStore
        from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository

        return WorkflowService(
            applications=repository,
            workflow_repository=SQLiteWorkflowRepository(repository.engine),
            catalogue=None,
            source_adapter=self.source_adapter,
            inspection_service=self.inspection_service,
            document_store=LocalDocumentStore(self.path.parent),
            submission_adapter=None,
        )

    def safe_save(self, draft: ApplicationDraft) -> UUID | TargetResolution:
        with self._open(initialize=True) as repository:
            return self._workflow(repository).safe_save_application(draft)

    def status(self, application_id: UUID) -> WorkflowStatus:
        with self._open() as repository:
            return self._workflow(repository).get_application_status(application_id)

    def review_findings(self, application_id: UUID, version: int) -> builtins.list[JsonObject]:
        from study_abroad.application.errors import WorkflowConflict
        from study_abroad.application.manual_source_review import application_reviews
        from study_abroad.infrastructure.persistence.preparation_workflows import (
            WorkspacePreparationRepository,
        )

        with WorkspacePreparationRepository(self).transaction(write=False) as tx:
            application = tx.application(application_id)
            if application.version != version:
                raise WorkflowConflict("Application changed while reading its source reviews.")
            evidence_ids = {e.evidence_id for e in application.draft.evidence}
            reviews = []
            for receipt in application_reviews(tx, application_id):
                review_id = UUID(receipt["review_id"])
                findings = [
                    {
                        **finding,
                        "in_current_draft": uuid5(review_id, f"evidence:{index}") in evidence_ids,
                    }
                    for index, finding in enumerate(receipt["findings"])
                ]
                reviews.append(
                    {
                        "operator_kind": receipt["operator_kind"],
                        "checked_on": receipt["checked_on"],
                        "reviewed_at_application_version": receipt["application_version"],
                        "findings": findings,
                        "unknowns_at_review": receipt["unknowns"],
                        "reviewed_intakes": receipt["reviewed_intakes"],
                    }
                )
            return [json_object(review) for review in reviews]

    def prepare_inquiry_draft(
        self, arguments: object, **context: Unpack[OperationContext]
    ) -> JsonObject:
        from study_abroad.application.gmail_drafts import prepare_inquiry

        return json_object(
            prepare_inquiry(
                self,
                arguments,
                action_id=context.get("action_id"),
                selected_application_id=context.get("selected_application_id"),
                chat_id=context.get("chat_id"),
                expected_binding_revision=context.get("expected_binding_revision"),
                permission_check=context.get("permission_check"),
            )
        )

    def saved_preparation(
        self, operation: str, arguments: object, **context: Unpack[OperationContext]
    ) -> JsonObject:
        from study_abroad.application.saved_preparation import SavedPreparationAccess, failure
        from study_abroad.infrastructure.persistence.preparation_workflows import (
            PreparationTransaction,
        )

        try:
            with self._open() as repository:
                return SavedPreparationAccess(
                    self._workflow(repository),
                    source_mode="fixture" if self.source_adapter is not None else "live",
                    context_transaction=lambda tx: PreparationTransaction(
                        tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
                    ),
                ).perform(operation, arguments, **context)
        except ApplicationStorageError:
            return failure("application_storage_error").model_dump(mode="json")

    def portal_review(
        self, **context: Unpack[OperationContext]
    ) -> tuple[JsonObject, JsonObject | None]:
        from study_abroad.application.portal_assistant import read_portal_review

        @contextmanager
        def access() -> Iterator[WorkflowService]:
            with self._open() as repository:
                yield self._workflow(repository)

        result, reference = read_portal_review(access, **context)
        return json_object(result), json_object(reference) if reference is not None else None


def fixture_tools(*, database: Path, fixtures: Path) -> list[BaseTool]:
    source = FixtureProgrammeSource(fixtures)
    repository = WorkspaceApplications(database, source_adapter=source)
    return build_tools(
        repository=repository,
        source_adapter=source,
        save_handler=repository.safe_save,
        status_reader=repository.status,
        review_reader=repository.review_findings,
        saved_preparation_access=repository.saved_preparation,
        portal_review_access=repository.portal_review,
        inquiry_draft_access=repository.prepare_inquiry_draft,
    )


def live_inspection_service(
    *,
    provider: str,
    cache: Path,
    source_hosts: list[str],
    budget_ledger: Path | None = None,
    search_provider: str = "none",
) -> LiveProgrammeInspectionService:
    from study_abroad.infrastructure.providers.codex_subscription import (
        SUBSCRIPTION_MODELS,
        CodexSubscriptionClient,
    )
    from study_abroad.infrastructure.sources.deepseek_search import DeepSeekSearch
    from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch
    from study_abroad.infrastructure.sources.public_web import PublicWebFetcher

    if search_provider not in {"none", "deepseek"}:
        raise ValueError("Select none or deepseek search explicitly.")
    search = (
        DeepSeekSearch(ledger_path=budget_ledger or DEFAULT_DEVELOPMENT_LEDGER, timeout_seconds=30)
        if search_provider == "deepseek"
        else None
    )
    hosts = frozenset(host.lower() for host in source_hosts)
    if not hosts:
        raise ValueError("Live inspection requires explicit source hosts.")
    if provider in SUBSCRIPTION_MODELS:
        client: CodexSubscriptionClient | DeepSeekClient = CodexSubscriptionClient(
            model=SUBSCRIPTION_MODELS[provider]
        )
        route = "codex-subscription:" + SUBSCRIPTION_MODELS[provider] + ":high"
    elif provider == "deepseek":
        from study_abroad.infrastructure.providers.deepseek import DeepSeekClient

        client = DeepSeekClient(
            ledger_path=budget_ledger or DEFAULT_DEVELOPMENT_LEDGER,
            timeout_seconds=DEEPSEEK_EXTRACTION_TIMEOUT_SECONDS,
        )
        route = "deepseek:deepseek-flash:high"
    else:
        raise ValueError(
            "Select codex-subscription, codex-subscription-sol, "
            "codex-subscription-astra or deepseek explicitly."
        )
    return LiveProgrammeInspectionService(
        LiveProgrammeResearch(
            fetcher=PublicWebFetcher(allowed_hosts=hosts),
            client=client,
            allow_search=search is not None,
            search=search,
        ),
        cache_path=cache,
        cache_namespace=route
        + ":requirements-v3:"
        + search_provider
        + ":"
        + ",".join(sorted(hosts)),
    )


def live_tools(
    *,
    database: Path,
    cache: Path,
    source_hosts: list[str],
    provider: str,
    budget_ledger: Path | None = None,
    search_provider: str = "none",
) -> list[BaseTool]:
    service = live_inspection_service(
        provider=provider,
        cache=cache,
        source_hosts=source_hosts,
        budget_ledger=budget_ledger,
        search_provider=search_provider,
    )
    repository = WorkspaceApplications(database, inspection_service=service)
    return build_tools(
        repository=repository,
        inspection_service=service,
        save_handler=repository.safe_save,
        status_reader=repository.status,
        review_reader=repository.review_findings,
        saved_preparation_access=repository.saved_preparation,
        portal_review_access=repository.portal_review,
        inquiry_draft_access=repository.prepare_inquiry_draft,
    )
