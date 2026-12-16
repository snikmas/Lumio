"""Durable synthetic portal dispatch with separate disclosure and submission approval."""

from datetime import timedelta
from typing import Protocol
from uuid import UUID

from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot import PortalPilot
from study_abroad.application.portal_pilot_contracts import digest
from study_abroad.domain.json_data import json_object
from study_abroad.domain.portal_execution import (
    ExecutionCommand,
    ExecutionOriginal,
    ExecutionPlan,
    ExecutionReceipt,
    PortalExecution,
)
from study_abroad.domain.portal_pilot import PortalAction, PortalHandoff, PortalPackage
from study_abroad.domain.workflow import Document
from study_abroad.infrastructure.browser_actions import BrowserActions
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction


class PortalTransportError(Exception):
    """The portal may have accepted the operation; reconcile before another dispatch."""


class PortalExecutionAdapter(Protocol):
    def prepare(self, plan: ExecutionPlan, documents: dict[UUID, bytes]) -> ExecutionReceipt: ...
    def dispatch(self, plan: ExecutionPlan) -> ExecutionReceipt: ...
    def reconcile(self, plan: ExecutionPlan) -> ExecutionReceipt: ...


class PortalExecutor:
    def __init__(self, pilot: PortalPilot, adapter: PortalExecutionAdapter) -> None:
        self.pilot = pilot
        self.adapter = adapter

    def _owned(
        self, tx: WorkflowTransaction, application_id: UUID, handoff_id: UUID
    ) -> PortalHandoff:
        self.pilot._owned(tx, application_id)
        handoff = tx.get("portal_handoff", handoff_id, PortalHandoff)
        if handoff.application_id != application_id or handoff.actor != self.pilot.actor:
            raise WorkflowConflict("Execution belongs to another application's handoff.")
        return handoff

    def view(self, application_id: UUID, handoff_id: UUID) -> PortalExecution | None:
        with self.pilot.records.transaction(write=False) as tx:
            return self._owned(tx, application_id, handoff_id).execution

    def _current_package(
        self, tx: WorkflowTransaction, application_id: UUID, handoff: PortalHandoff
    ) -> PortalPackage:
        record, app = self.pilot._bound(tx, application_id)
        state = tx.preparation(application_id)
        if state.paused or state.archived:
            raise WorkflowConflict("Resume the application before executing portal actions.")
        package = tx.get("portal_package", handoff.package_id, PortalPackage)
        return self.pilot._checked_package(tx, record, app, package.package_id, package.digest)

    def _save(
        self, tx: WorkflowTransaction, handoff: PortalHandoff, execution: PortalExecution
    ) -> None:
        execution.revision += 1
        handoff.execution = execution
        handoff.version += 1
        tx.put("portal_handoff", handoff.handoff_id, handoff, handoff.application_id)

    def command(self, application_id: UUID, command: ExecutionCommand) -> PortalExecution:
        workspace = self.pilot.workflow.documents.workspace
        with BrowserActions(workspace).claim("portal-execution-" + str(application_id)):
            return self._command(application_id, command)

    def _command(self, application_id: UUID, command: ExecutionCommand) -> PortalExecution:
        request = {"application_id": str(application_id), **command.model_dump(mode="json")}
        network_action = False
        documents: dict[UUID, bytes] = {}
        with self.pilot.records.transaction() as tx:
            handoff = self._owned(tx, application_id, command.handoff_id)
            previous = tx.maybe("portal_action", command.action_id, PortalAction)
            if previous:
                if (
                    previous.application_id != application_id
                    or previous.actor != self.pilot.actor
                    or previous.operation != "synthetic_portal_execution"
                    or previous.request_digest != digest(request)
                ):
                    raise WorkflowConflict("Action identity belongs to a different request.")
                if handoff.execution is None:
                    raise WorkflowConflict("The saved execution is missing.")
                return handoff.execution
            execution = handoff.execution
            if command.action == "create":
                if execution is not None or command.expected_revision != 0:
                    raise WorkflowConflict("This handoff already has an execution; reload it.")
                package = self._current_package(tx, application_id, handoff)
                plan = ExecutionPlan(
                    package_id=package.package_id,
                    package_digest=package.digest,
                    fields={fact.key: fact.value for fact in package.facts},
                    documents=[
                        ExecutionOriginal.model_validate(doc.model_dump())
                        for doc in package.documents
                    ],
                )
                plan.digest = digest(plan.model_dump(mode="json", exclude={"digest"}))
                execution = PortalExecution(plan=plan)
            else:
                if execution is None or execution.revision != command.expected_revision:
                    raise WorkflowConflict("Portal execution changed; reload the saved review.")
                if command.plan_digest != execution.plan.digest:
                    raise WorkflowConflict("Review this exact execution package first.")
                if execution.plan.digest != digest(
                    execution.plan.model_dump(mode="json", exclude={"digest"})
                ):
                    raise WorkflowConflict("The execution package failed its integrity check.")
                if command.action not in {"reconcile", "revoke"}:
                    self._current_package(tx, application_id, handoff)
                network_action, documents = self._transition(tx, execution, command)
            self._save(tx, handoff, execution)
            tx.put(
                "portal_action",
                command.action_id,
                PortalAction(
                    application_id=application_id,
                    actor=self.pilot.actor,
                    created_at=self.pilot.clock(),
                    operation="synthetic_portal_execution",
                    request_digest=digest(request),
                    result=json_object(execution.model_dump(mode="json")),
                ),
                application_id,
            )
        if network_action:
            return self._perform(application_id, command, execution, documents)
        return execution

    def _transition(
        self, tx: WorkflowTransaction, execution: PortalExecution, command: ExecutionCommand
    ) -> tuple[bool, dict[UUID, bytes]]:
        state, now = execution.state, self.pilot.clock()
        if command.action == "authorize_preparation":
            if state != "review" or not command.confirmed_exact_package:
                raise WorkflowConflict("Explicitly approve the exact form and upload disclosure.")
            execution.preparation_authorized_at = now
            execution.state = "authorized"
        elif command.action == "prepare":
            if state != "authorized":
                raise WorkflowConflict("Authorize the exact form and files before preparation.")
            documents = {
                original.document_id: self.pilot.workflow.documents.read(
                    tx.get("document", original.document_id, Document)
                )
                for original in execution.plan.documents
            }
            execution.state = "preparing"
            return True, documents
        elif command.action == "approve_dispatch":
            if (
                state not in {"human_pause", "not_received"}
                or not command.confirmed_exact_package
                or not command.human_steps_completed
            ):
                raise WorkflowConflict("Complete the human steps and approve the exact submission.")
            package = tx.get("portal_package", execution.plan.package_id, PortalPackage)
            execution.approved_at = now
            execution.approval_expires_at = min(now + timedelta(hours=24), package.expires_at)
            execution.approval_consumed_at = None
            execution.state = "approved"
        elif command.action == "dispatch":
            if (
                state != "approved"
                or execution.approved_at is None
                or execution.approved_at > now
                or execution.approval_expires_at is None
                or execution.approval_expires_at <= now
                or execution.approval_consumed_at is not None
            ):
                raise WorkflowConflict("Dispatch needs a current, unused exact-package approval.")
            execution.approval_consumed_at = now
            execution.state = "dispatching"
            return True, {}
        elif command.action == "reconcile":
            if state not in {"preparing", "preparation_unknown", "dispatching", "outcome_unknown"}:
                raise WorkflowConflict("Only an uncertain portal action can be reconciled.")
            return True, {}
        elif command.action == "revoke":
            if state in {
                "preparing",
                "preparation_unknown",
                "dispatching",
                "outcome_unknown",
                "received",
            }:
                raise WorkflowConflict(
                    "Reconcile the in-flight operation before changing authority."
                )
            execution.state = "revoked"
        return False, {}

    @staticmethod
    def _checked_receipt(plan: ExecutionPlan, receipt: ExecutionReceipt) -> ExecutionReceipt:
        if (
            receipt.operation_id != plan.operation_id
            or receipt.plan_digest != plan.digest
            or receipt.destination != plan.destination
            or (receipt.status == "received" and not receipt.receipt_id)
        ):
            raise PortalTransportError("Portal evidence did not match the authorized operation.")
        return receipt

    def _perform(
        self,
        application_id: UUID,
        command: ExecutionCommand,
        execution: PortalExecution,
        documents: dict[UUID, bytes],
    ) -> PortalExecution:
        receipt: ExecutionReceipt | None = None
        try:
            if command.action == "prepare":
                receipt = self.adapter.prepare(execution.plan, documents)
            elif command.action == "dispatch":
                receipt = self.adapter.dispatch(execution.plan)
            else:
                receipt = self.adapter.reconcile(execution.plan)
            receipt = self._checked_receipt(execution.plan, receipt)
        except PortalTransportError:
            # Persist uncertainty; adapter failures never restore a consumed approval.
            receipt = None
        with self.pilot.records.transaction() as tx:
            handoff = self._owned(tx, application_id, command.handoff_id)
            current = handoff.execution
            if current is None or current.revision != execution.revision:
                raise WorkflowConflict("Execution changed while portal evidence was being checked.")
            preparing = current.state in {"preparing", "preparation_unknown"}
            current.receipt = receipt
            if receipt is None or receipt.status == "unknown":
                current.state = "preparation_unknown" if preparing else "outcome_unknown"
            elif receipt.status == "received":
                current.state = "received"
            elif receipt.status == "draft":
                current.state = "human_pause" if preparing else "not_received"
            else:
                current.state = "authorized" if preparing else "not_received"
            self._save(tx, handoff, current)
            return current
