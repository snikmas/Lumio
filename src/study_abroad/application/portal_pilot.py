"""Durable, target-bound local preparation. No network, browser driver or submission adapter."""

from __future__ import annotations

from uuid import UUID

from study_abroad.application import portal_pilot_commands as _commands
from study_abroad.application import portal_pilot_progress as _progress
from study_abroad.application import portal_pilot_review as _review
from study_abroad.application import portal_pilot_view as _view
from study_abroad.application.portal_pilot_contracts import (
    ApplicantInput as ApplicantInput,
)
from study_abroad.application.portal_pilot_contracts import (
    AwardPhaseAction as AwardPhaseAction,
)
from study_abroad.application.portal_pilot_contracts import (
    PendingStep as PendingStep,
)
from study_abroad.application.portal_pilot_contracts import (
    PortalCommand as PortalCommand,
)
from study_abroad.application.portal_pilot_contracts import (
    PortalReceipt as PortalReceipt,
)
from study_abroad.application.portal_pilot_contracts import (
    PortalView as PortalView,
)
from study_abroad.application.portal_pilot_contracts import (
    ProgressAction as ProgressAction,
)
from study_abroad.application.portal_pilot_contracts import (
    ReconcileAction as ReconcileAction,
)
from study_abroad.application.portal_pilot_contracts import (
    ReviewAction as ReviewAction,
)
from study_abroad.application.portal_pilot_contracts import (
    SavePreparation as SavePreparation,
)
from study_abroad.application.portal_pilot_contracts import (
    StartPreparation as StartPreparation,
)
from study_abroad.application.portal_pilot_contracts import (
    digest as digest,
)
from study_abroad.application.portal_pilot_contracts import (
    package_digest as package_digest,
)
from study_abroad.application.workflow import WorkflowService
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application
from study_abroad.domain.portal_pilot import (
    PackageOriginal,
    PortalHandoff,
    PortalPackage,
    PortalPreparation,
)
from study_abroad.domain.workflow import (
    AwardPhase,
    ConfirmedFact,
    PreparationRecord,
)
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction


class PortalPilot:
    def __init__(self, workflow: WorkflowService) -> None:
        self.workflow = workflow
        self.actor = workflow.actor
        self.clock = workflow.clock
        self.records = workflow.records

    def _replay(
        self,
        tx: WorkflowTransaction,
        action_id: UUID,
        request: JsonObject,
        application_id: UUID | None = None,
    ) -> PortalReceipt | None:
        return _review._replay(self, tx, action_id, request, application_id)

    def _record(
        self,
        tx: WorkflowTransaction,
        action_id: UUID,
        request: JsonObject,
        record: PortalPreparation,
    ) -> PortalReceipt:
        return _review._record(self, tx, action_id, request, record)

    def start(self, request: StartPreparation) -> PortalReceipt:
        return _review.start(self, request)

    def _owned(
        self, tx: WorkflowTransaction, application_id: UUID
    ) -> tuple[PortalPreparation, Application]:
        return _review._owned(self, tx, application_id)

    @staticmethod
    def _history(tx: WorkflowTransaction, application_id: UUID) -> list[PortalHandoff]:
        return _review._history(tx, application_id)

    @staticmethod
    def _facts(state: PreparationRecord, record: PortalPreparation) -> list[ConfirmedFact]:
        return _review._facts(state, record)

    def _identity_issues(self, tx: WorkflowTransaction, record: PortalPreparation) -> list[str]:
        return _review._identity_issues(self, tx, record)

    @staticmethod
    def _registration_issues(state: PreparationRecord, record: PortalPreparation) -> list[str]:
        return _review._registration_issues(state, record)

    def _review_issues(
        self,
        tx: WorkflowTransaction,
        record: PortalPreparation,
        app: Application,
        state: PreparationRecord,
    ) -> list[str]:
        return _review._review_issues(self, tx, record, app, state)

    def _bound(
        self, tx: WorkflowTransaction, application_id: UUID
    ) -> tuple[PortalPreparation, Application]:
        return _review._bound(self, tx, application_id)

    def _conflicts(
        self,
        tx: WorkflowTransaction,
        record: PortalPreparation,
        app: Application,
        phase: AwardPhase,
    ) -> tuple[list[str], str]:
        return _review._conflicts(self, tx, record, app, phase)

    def _originals(
        self, tx: WorkflowTransaction, record: PortalPreparation
    ) -> list[PackageOriginal]:
        return _review._originals(self, tx, record)

    def _warnings(
        self, tx: WorkflowTransaction, record: PortalPreparation, app: Application
    ) -> tuple[list[str], str]:
        return _review._warnings(self, tx, record, app)

    def _scope(
        self, tx: WorkflowTransaction, record: PortalPreparation, app: Application
    ) -> JsonObject:
        return _review._scope(self, tx, record, app)

    def _checked_package(
        self,
        tx: WorkflowTransaction,
        record: PortalPreparation,
        app: Application,
        package_id: UUID,
        expected_digest: str,
    ) -> PortalPackage:
        return _review._checked_package(self, tx, record, app, package_id, expected_digest)

    def _finish(
        self,
        tx: WorkflowTransaction,
        record: PortalPreparation,
        command: PortalCommand,
        payload: JsonObject,
    ) -> PortalReceipt:
        return _progress._finish(self, tx, record, command, payload)

    @staticmethod
    def _pending(history: list[PortalHandoff]) -> list[PendingStep]:
        return _progress._pending(history)

    def _guard_preparation(
        self,
        tx: WorkflowTransaction,
        app: Application,
        state: PreparationRecord,
        history: list[PortalHandoff],
    ) -> None:
        return _progress._guard_preparation(self, tx, app, state, history)

    def _progress(
        self,
        tx: WorkflowTransaction,
        record: PortalPreparation,
        app: Application,
        command: ProgressAction | ReconcileAction,
        payload: JsonObject,
    ) -> PortalReceipt:
        # Past external truth belongs to its operation, even after replacement or target edits.
        return _progress._progress(self, tx, record, app, command, payload)

    def command(self, application_id: UUID, command: PortalCommand) -> PortalReceipt:
        return _commands.command(self, application_id, command)

    def view(self, application_id: UUID) -> PortalView:
        return _view.view(self, application_id)
