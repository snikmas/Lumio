"""Progress operations behind the PortalPilot interface."""

from __future__ import annotations

from typing import TYPE_CHECKING

from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot_contracts import (
    PendingStep,
    PortalCommand,
    PortalReceipt,
    ProgressAction,
    ReconcileAction,
    package_digest,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application
from study_abroad.domain.portal_pilot import (
    HumanProgress,
    PortalHandoff,
    PortalPackage,
    PortalPreparation,
    StepReconciliation,
)
from study_abroad.domain.workflow import PreparationRecord, Submission
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import portal_pilot as _module


def _finish(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    record: PortalPreparation,
    command: PortalCommand,
    payload: JsonObject,
) -> PortalReceipt:
    record.revision += 1
    tx.put("portal_preparation", record.application_id, record, record.application_id)
    return self._record(tx, command.action_id, payload, record)


def _pending(history: list[PortalHandoff]) -> list[PendingStep]:
    return [
        {"handoff_id": str(handoff.handoff_id), "step": step}
        for handoff in history
        for step, progress in handoff.progress.items()
        if progress.state == "outcome_unknown"
    ]


def _guard_preparation(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    app: Application,
    state: PreparationRecord,
    history: list[PortalHandoff],
) -> None:
    if any(
        h.execution
        and h.execution.state
        in {"preparing", "preparation_unknown", "dispatching", "outcome_unknown", "received"}
        for h in history
    ):
        raise WorkflowConflict(
            "Reconcile or preserve the portal execution before preparing any retry."
        )
    if (
        state.lifecycle.applicant_reported_at
        or state.lifecycle.institution_receipt
        or state.lifecycle.result
    ):
        raise WorkflowConflict("Preserve the reported submission; no new preparation retry.")
    if self._pending(history) or state.lifecycle.submission_unknown_at:
        raise WorkflowConflict(
            "Outcome unknown; reconcile official records before preparing any retry."
        )
    if any(
        attempt.state in {"dispatching", "outcome_unknown", "simulated_success"}
        for attempt in tx.list("submission", Submission, app.application_id)
    ):
        raise WorkflowConflict("Reconcile the previous submission before preparing any retry.")


def _progress(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    record: PortalPreparation,
    app: Application,
    command: ProgressAction | ReconcileAction,
    payload: JsonObject,
) -> PortalReceipt:
    # Past external truth belongs to its operation, even after replacement or target edits.
    handoff = tx.maybe("portal_handoff", command.handoff_id, PortalHandoff)
    if not handoff or handoff.application_id != app.application_id or handoff.actor != self.actor:
        raise WorkflowConflict("Progress must identify this exact application's handoff operation.")
    if handoff.execution and handoff.execution.state not in {"review", "revoked"}:
        raise WorkflowConflict("Use the saved execution controls for this automated operation.")
    if command.expected_handoff_version != handoff.version:
        raise WorkflowConflict("This handoff changed; reload it before recording another outcome.")
    package = tx.get("portal_package", handoff.package_id, PortalPackage)
    if package.application_id != app.application_id or package.digest != package_digest(package):
        raise WorkflowConflict("The historical review package failed its integrity check.")
    state = tx.preparation(app.application_id)
    now = self.clock()
    old = handoff.progress.get(command.step)
    if command.action == "report":
        if (
            old
            and old.state == "user_reported"
            and command.step == "submission"
            and command.state != "user_reported"
        ):
            raise WorkflowConflict("A reported submission cannot be reset to permit a retry.")
        if old and old.state == "outcome_unknown" and command.state != "outcome_unknown":
            raise WorkflowConflict("Use explicit reconciliation for this uncertain step.")
        handoff.progress[command.step] = HumanProgress(
            step=command.step, state=command.state, actor=self.actor, recorded_at=now
        )
        handoff.reconciliations.pop(command.step, None)
    else:
        if not old or old.state != "outcome_unknown":
            raise WorkflowConflict("Only this handoff's selected uncertain step can be reconciled.")
        handoff.progress[command.step] = HumanProgress(
            step=command.step,
            state="waiting" if command.result == "not_sent" else "user_reported",
            actor=self.actor,
            recorded_at=now,
        )
        handoff.reconciliations[command.step] = StepReconciliation(
            result=command.result, actor=self.actor, recorded_at=now
        )
    handoff.version += 1
    tx.put("portal_handoff", handoff.handoff_id, handoff, app.application_id)
    history = self._history(tx, app.application_id)
    submissions = [h.progress["submission"] for h in history if "submission" in h.progress]
    reported = [p.recorded_at for p in submissions if p.state == "user_reported"]
    unknown = [p.recorded_at for p in submissions if p.state == "outcome_unknown"]
    if reported:
        if (
            not state.lifecycle.applicant_reported_at
            and app.draft.application_kind == "scholarship"
            and state.lifecycle.award_phase in {"unknown", "inactive"}
        ):
            state.lifecycle.award_phase = "applying"
            state.lifecycle.award_phase_recorded_at = now
        state.lifecycle.applicant_reported_at = state.lifecycle.applicant_reported_at or min(
            reported
        )
    state.lifecycle.submission_unknown_at = min(unknown) if unknown else None
    state.history.append(
        {
            "kind": "portal_step_report",
            "actor": self.actor,
            "at": now.isoformat(),
            "handoff_id": str(handoff.handoff_id),
            "step": command.step,
            "state": handoff.progress[command.step].state,
            "provenance": "applicant_report",
        }
    )
    progress_only = (
        command.action == "report"
        and command.step != "submission"
        and command.state in {"waiting", "user_reported"}
        and handoff.handoff_id == record.handoff_id
        and handoff.package_id == record.package_id
        and not state.paused
        and not state.archived
    )
    if progress_only:
        try:
            self._bound(tx, app.application_id)
            self._guard_preparation(tx, app, state, history)
            self._checked_package(tx, record, app, package.package_id, package.digest)
        except (WorkflowConflict, ValueError):
            progress_only = False
    if progress_only:
        # Audit progress on an already-current operation does not edit its approved inputs.
        # Never roll a stale/uncertain/reconciled grant forward to a new application version.
        tx.put("preparation", app.application_id, state, app.application_id)
    else:
        tx.save_preparation(state, app.version)
    return self._finish(tx, record, command, payload)
