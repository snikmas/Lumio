"""Public operations for the six workflows, composed from explicit local adapters.

These are shared application operations, not an HTTP authentication boundary or
an autonomous agent. Applicant confirmations and approvals must come through a
trusted client. No operation invokes a cloud model or a live submission route.

Freshness policy: ordinary inspection may use its adapter's 24-hour cache;
preparation start and refresh always bypass it. Resume rechecks missing,
future-dated or older-than-24-hour evidence, and any prior failed refresh.
Readiness uses the same 24-hour limit. Only fetched evidence timestamps establish
freshness; a successful check does not relabel an old fixture as current.

Refresh retains both snapshots and transfers fulfilment confirmations only for
unambiguous identical rules, scope, support state and cited excerpts. IDs, source
versions and check timestamps alone do not change a rule's fulfilment. Answers
based on unchanged confirmed fact versions survive requirement changes.
"""

from collections.abc import Callable, Iterable, Mapping
from datetime import datetime
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import JsonValue

from study_abroad.application import document_registration, preparation
from study_abroad.application import workflow_facts as _facts
from study_abroad.application import workflow_readiness as _readiness
from study_abroad.application import workflow_refresh as _refresh
from study_abroad.application import workflow_status as _status
from study_abroad.application import workflow_submission as _submission
from study_abroad.application import workflow_targets as _targets
from study_abroad.application.ports import (
    ApplicationRepository,
    ProgrammeSource,
    WorkflowRepository,
)
from study_abroad.application.preparation_contracts import (
    PreparationResult,
)
from study_abroad.application.preparation_inspection import (
    prepare_programme,
)
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.application.workflow_policy import (
    ADMINISTRATIVE_FIELDS as ADMINISTRATIVE_FIELDS,
)
from study_abroad.application.workflow_policy import (
    HUMAN_STEPS as HUMAN_STEPS,
)
from study_abroad.application.workflow_policy import (
    SOURCE_MAX_AGE as SOURCE_MAX_AGE,
)
from study_abroad.application.workflow_policy import (
    DocumentIntegrity as DocumentIntegrity,
)
from study_abroad.application.workflow_policy import (
    EvidenceSignature as EvidenceSignature,
)
from study_abroad.application.workflow_policy import (
    RefreshCallback as RefreshCallback,
)
from study_abroad.application.workflow_policy import (
    RuleSignature as RuleSignature,
)
from study_abroad.application.workflow_policy import (
    deadline_source_needs_review as deadline_source_needs_review,
)
from study_abroad.application.workflow_policy import (
    package_digest as package_digest,
)
from study_abroad.domain.models import (
    Application,
    ApplicationDraft,
    Requirement,
    SourceEvidence,
)
from study_abroad.domain.public_link import PublicSourceLink
from study_abroad.domain.workflow import (
    AdministrativeAnswer,
    Approval,
    Comparison,
    Confirmations,
    Document,
    FactConfirmation,
    Opportunity,
    PreparationRecord,
    Readiness,
    RequirementsView,
    ReviewPackage,
    SearchFilters,
    Submission,
    SubmissionHandoff,
    SubmissionStatus,
    TargetClarifications,
    TargetMatch,
    TargetResolution,
    University,
    WorkflowStatus,
    utcnow,
)
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction
from study_abroad.infrastructure.sources.catalogue import FixtureCatalogue
from study_abroad.infrastructure.submissions import FixtureSubmissionAdapter


class WorkflowService:
    def __init__(
        self,
        *,
        applications: ApplicationRepository,
        workflow_repository: WorkflowRepository,
        catalogue: FixtureCatalogue | None,
        source_adapter: ProgrammeSource | None,
        document_store: LocalDocumentStore,
        submission_adapter: FixtureSubmissionAdapter | None,
        actor: str = "local-applicant",
        clock: Callable[[], datetime] = utcnow,
        inspection_service: LiveProgrammeInspectionService | None = None,
    ) -> None:
        if not actor.strip():
            raise ValueError("The trusted client must supply an applicant identity.")
        self.applications = applications
        self.records = workflow_repository
        self.catalogue = catalogue
        self.source_adapter = source_adapter
        self.documents = document_store
        self.submissions = submission_adapter
        self.actor = actor
        self.clock = clock
        self.inspection_service = inspection_service

    def _catalogue(self) -> FixtureCatalogue:
        if self.catalogue is None:
            raise ValueError("Catalogue access is not configured for this workflow.")
        return self.catalogue

    def search_programmes(
        self, filters: SearchFilters | Mapping[str, JsonValue] | None = None
    ) -> list[Opportunity]:
        return self._catalogue().search(
            "programme",
            filters if isinstance(filters, SearchFilters) or filters is None else dict(filters),
        )

    def search_scholarships(
        self, filters: SearchFilters | Mapping[str, JsonValue] | None = None
    ) -> list[Opportunity]:
        return self._catalogue().search(
            "scholarship",
            filters if isinstance(filters, SearchFilters) or filters is None else dict(filters),
        )

    def get_university(self, university_id: UUID | str) -> University:
        return self._catalogue().university(university_id)

    def get_programme(self, programme_id: UUID | str) -> Opportunity:
        result = self._catalogue().get(programme_id)
        if result.kind != "programme":
            raise ValueError("The selected ID identifies a scholarship, not a programme.")
        return result

    def get_scholarship(self, scholarship_id: UUID | str) -> Opportunity:
        result = self._catalogue().get(scholarship_id)
        if result.kind != "scholarship":
            raise ValueError("The selected ID identifies a programme, not a scholarship.")
        return result

    def get_requirements(self, target: UUID | str, intake: str | None = None) -> RequirementsView:
        return self._catalogue().requirements(target, intake)

    def save_opportunity(self, opportunity_id: UUID | str) -> UUID:
        opportunity = self._catalogue().get(opportunity_id)
        with self.records.transaction() as tx:
            # A repeat save must preserve the original snapshot and personal note.
            if tx.maybe("bookmark", opportunity.opportunity_id, Opportunity) is None:
                tx.put("bookmark", opportunity.opportunity_id, opportunity)
        return opportunity.opportunity_id

    def remove_saved_opportunity(self, opportunity_id: UUID | str) -> None:
        with self.records.transaction() as tx:
            tx.remove_bookmark(UUID(str(opportunity_id)))

    def list_saved_opportunities(self) -> list[Opportunity]:
        with self.records.transaction(write=False) as tx:
            return sorted(tx.list("bookmark", Opportunity), key=lambda item: item.name)

    def compare_opportunities(self, opportunity_ids: list[UUID | str]) -> Comparison:
        return self._catalogue().compare(opportunity_ids)

    def inspect_programme(
        self,
        source_url: str | None = None,
        intake: str | None = None,
        *,
        refresh: bool = False,
        allow_provisional: bool = False,
        application_id: UUID | None = None,
        selected_application_id: UUID | str | None = None,
    ) -> PreparationResult:
        """Return an unsaved preview, targeted clarification, or structured failure.

        application_id explicitly requests an existing application's scope. Selection
        alone is context and never redirects an independent inspection to that record.
        """
        return prepare_programme(
            {
                "source_url": source_url,
                "intake": intake,
                "refresh": refresh,
                "allow_provisional": allow_provisional,
                "application_id": application_id,
            },
            source_adapter=self.source_adapter,
            inspection_service=self.inspection_service,
            repository=self.applications,
            selected_application_id=selected_application_id,
        )

    def _inspect_programme_draft(
        self,
        source_url: str,
        intake: str | None = None,
        *,
        refresh: bool = False,
        guard: Callable[[], None] | None = None,
    ) -> ApplicationDraft:
        """Strict source recheck for existing durable refresh operations."""
        if self.inspection_service is not None:
            if guard is None:
                return self.inspection_service.inspect(source_url, intake, refresh=refresh).draft
            return self.inspection_service.inspect(
                source_url, intake, refresh=refresh, guard=guard
            ).draft
        assert self.source_adapter is not None
        return preparation.inspect_programme(source_url, intake, source_adapter=self.source_adapter)

    def preview_preparation(
        self, input_data: Mapping[str, JsonValue] | ApplicationDraft
    ) -> ApplicationDraft:
        return preparation.preview_preparation(input_data)

    def save_application(self, draft: ApplicationDraft) -> UUID:
        return preparation.save_application(draft, repository=self.applications)

    def safe_save_application(self, draft: ApplicationDraft) -> UUID | TargetResolution:
        """Model-facing save: preserve retries and ask before any possible duplicate."""
        draft = preparation.preview_preparation(draft)
        with self.records.transaction() as tx:
            return self.save_application_in_transaction(tx, draft)

    def save_application_in_transaction(
        self, tx: WorkflowTransaction, draft: ApplicationDraft
    ) -> UUID | TargetResolution:
        return _targets.save_application_in_transaction(self, tx, draft)

    def get_application(self, application_id: UUID | str) -> Application:
        return preparation.get_application(application_id, repository=self.applications)

    def list_applications(self) -> list[Application]:
        return preparation.list_applications(repository=self.applications)

    def find_matching_applications(self, draft: ApplicationDraft) -> list[TargetMatch]:
        return _targets.find_matching_applications(self, draft)

    def resolve_target(
        self, draft: ApplicationDraft, *, application_id: UUID | str | None = None
    ) -> TargetResolution:
        return _targets.resolve_target(self, draft, application_id=application_id)

    def confirm_target_choice(
        self,
        resolution_id: UUID | str,
        choice: Literal["create", "resume", "correct_provisional", "different_target"],
        *,
        application_id: UUID | str | None = None,
        expected_version: int | None = None,
    ) -> TargetResolution:
        return _targets.confirm_target_choice(
            self,
            resolution_id,
            choice,
            application_id=application_id,
            expected_version=expected_version,
        )

    def _pending_choices(
        self, tx: WorkflowTransaction, application_id: UUID | str
    ) -> list[TargetResolution]:
        return _targets._pending_choices(self, tx, application_id)

    def list_target_choices(self) -> list[TargetResolution]:
        return _targets.list_target_choices(self)

    def _blocking_target_choices(
        self, tx: WorkflowTransaction, app: Application
    ) -> list[TargetResolution]:
        return _targets._blocking_target_choices(self, tx, app)

    def get_target_clarifications(self, application_id: UUID | str) -> TargetClarifications:
        return _targets.get_target_clarifications(self, application_id)

    def get_application_status(self, application_id: UUID | str) -> WorkflowStatus:
        # Preparation and readiness share one snapshot; read projections reuse
        # the same calculation inside their existing transaction.
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            return self.application_status(tx, app)

    def application_status(self, tx: WorkflowTransaction, app: Application) -> WorkflowStatus:
        return _status.application_status(self, tx, app)

    def register_document(
        self,
        path: Path,
        *,
        kind: Literal["transcript", "language_test", "identity", "statement", "cv", "other"],
        mode: Literal["fixture", "local"] = "local",
    ) -> Document:
        return document_registration.register_document(self, path, kind=kind, mode=mode)

    def _editable(
        self,
        tx: WorkflowTransaction,
        application_id: UUID | str,
        expected_version: int | None,
        *,
        allow_paused: bool = False,
    ) -> tuple[Application, PreparationRecord]:
        return _status._editable(
            self, tx, application_id, expected_version, allow_paused=allow_paused
        )

    def pause_application(
        self,
        application_id: UUID | str,
        *,
        reason: str | None = None,
        expected_version: int | None = None,
    ) -> WorkflowStatus:
        return _status.pause_application(
            self, application_id, reason=reason, expected_version=expected_version
        )

    def _sources_stale(self, draft: ApplicationDraft) -> bool:
        return _status._sources_stale(self, draft)

    def resume_application(
        self, application_id: UUID | str, *, expected_version: int | None = None
    ) -> WorkflowStatus:
        return _status.resume_application(self, application_id, expected_version=expected_version)

    def start_preparation(
        self, application_id: UUID | str, *, expected_version: int | None = None
    ) -> WorkflowStatus:
        # A cache hit from discovery is insufficient at preparation start.
        return _status.start_preparation(self, application_id, expected_version=expected_version)

    def confirm_application_deadline(
        self,
        application_id: UUID | str,
        deadline: datetime | str,
        evidence_id: UUID | str | None,
        *,
        applicant_confirmed: bool,
        deadline_link: PublicSourceLink | None = None,
        expected_version: int | None = None,
        timezone_label: str | None = None,
    ) -> WorkflowStatus:
        return _facts.confirm_application_deadline(
            self,
            application_id,
            deadline,
            evidence_id,
            applicant_confirmed=applicant_confirmed,
            deadline_link=deadline_link,
            expected_version=expected_version,
            timezone_label=timezone_label,
        )

    def confirm_local_application_deadline(
        self,
        application_id: UUID | str,
        *,
        date_text: str,
        time_text: str,
        timezone: str,
        evidence_id: UUID | str | None,
        applicant_confirmed: bool,
        deadline_link: PublicSourceLink | None = None,
        expected_version: int,
    ) -> WorkflowStatus:
        return _facts.confirm_local_application_deadline(
            self,
            application_id,
            date_text=date_text,
            time_text=time_text,
            timezone=timezone,
            evidence_id=evidence_id,
            applicant_confirmed=applicant_confirmed,
            deadline_link=deadline_link,
            expected_version=expected_version,
        )

    def attach_document(
        self,
        application_id: UUID | str,
        document_id: UUID | str,
        *,
        expected_version: int | None = None,
        expected_document_version: int | None = None,
    ) -> Application:
        return _facts.attach_document(
            self,
            application_id,
            document_id,
            expected_version=expected_version,
            expected_document_version=expected_document_version,
        )

    def _attach_document(
        self,
        tx: WorkflowTransaction,
        application_id: UUID | str,
        document_id: UUID | str,
        expected_version: int | None,
        expected_document_version: int | None = None,
    ) -> None:
        return _facts._attach_document(
            self, tx, application_id, document_id, expected_version, expected_document_version
        )

    def _confirm_facts(self, state: PreparationRecord, facts: Iterable[FactConfirmation]) -> None:
        return _facts._confirm_facts(self, state, facts)

    def confirm_applicant_facts(
        self,
        application_id: UUID | str,
        confirmations: Confirmations | Mapping[str, JsonValue],
        *,
        expected_version: int | None = None,
    ) -> PreparationRecord:
        return _facts.confirm_applicant_facts(
            self, application_id, confirmations, expected_version=expected_version
        )

    def prepare_administrative_answers(
        self, application_id: UUID | str, *, expected_version: int | None = None
    ) -> list[AdministrativeAnswer]:
        return _facts.prepare_administrative_answers(
            self, application_id, expected_version=expected_version
        )

    def refresh_requirements(
        self, application_id: UUID | str, *, expected_version: int | None = None
    ) -> Application:
        return _refresh.refresh_requirements(
            self, application_id, expected_version=expected_version
        )

    @staticmethod
    def _evidence_signature(evidence: SourceEvidence) -> EvidenceSignature:
        return _refresh._evidence_signature(evidence)

    def _refresh_requirements(
        self,
        before: Application,
        *,
        allow_paused: bool = False,
        action_callback: RefreshCallback | None = None,
        research_guard: Callable[[], None] | None = None,
    ) -> Application:
        return _refresh._refresh_requirements(
            self,
            before,
            allow_paused=allow_paused,
            action_callback=action_callback,
            research_guard=research_guard,
        )

    def _refresh_failure(
        self,
        before: Application,
        attempted_at: datetime,
        code: str,
        *,
        proposed: ApplicationDraft | None = None,
        allow_paused: bool = False,
        action_callback: RefreshCallback | None = None,
    ) -> None:
        return _refresh._refresh_failure(
            self,
            before,
            attempted_at,
            code,
            proposed=proposed,
            allow_paused=allow_paused,
            action_callback=action_callback,
        )

    def _original_integrity(
        self, tx: WorkflowTransaction, document_id: UUID, integrity: DocumentIntegrity
    ) -> tuple[Document | None, str | None]:
        return _readiness._original_integrity(self, tx, document_id, integrity)

    def _requirement_blockers(
        self,
        tx: WorkflowTransaction,
        app: Application,
        state: PreparationRecord,
        requirement: Requirement,
        integrity: DocumentIntegrity,
    ) -> tuple[list[str], list[str]]:
        return _readiness._requirement_blockers(self, tx, app, state, requirement, integrity)

    def _readiness(
        self,
        tx: WorkflowTransaction,
        app: Application,
        state: PreparationRecord,
        requirement_blockers: list[str] | None = None,
        *,
        integrity: DocumentIntegrity | None = None,
    ) -> Readiness:
        return _readiness._readiness(
            self, tx, app, state, requirement_blockers, integrity=integrity
        )

    def check_application_readiness(self, application_id: UUID | str) -> Readiness:
        return _readiness.check_application_readiness(self, application_id)

    def prepare_submission_review(
        self, application_id: UUID | str, *, deadline: datetime | None = None
    ) -> ReviewPackage:
        return _submission.prepare_submission_review(self, application_id, deadline=deadline)

    def _checked_package(self, tx: WorkflowTransaction, package_id: UUID | str) -> ReviewPackage:
        return _submission._checked_package(self, tx, package_id)

    def approve_submission(self, package_id: UUID | str, package_version: int) -> Approval:
        return _submission.approve_submission(self, package_id, package_version)

    def revoke_submission_approval(self, approval_id: UUID | str) -> None:
        return _submission.revoke_submission_approval(self, approval_id)

    def submit_application(self, package_id: UUID | str, approval_id: UUID | str) -> Submission:
        return _submission.submit_application(self, package_id, approval_id)

    def create_submission_handoff(self, application_id: UUID | str) -> SubmissionHandoff:
        return _submission.create_submission_handoff(self, application_id)

    def get_submission_status(self, application_id: UUID | str) -> SubmissionStatus:
        return _submission.get_submission_status(self, application_id)
