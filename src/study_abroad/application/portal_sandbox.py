"""Disposable, fixed-input portal exercise with no access to the applicant workspace."""

from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import UUID, uuid4

import httpx

from study_abroad.application.errors import SourceNotFound, WorkflowConflict
from study_abroad.application.portal_execution import PortalExecutor
from study_abroad.application.portal_pilot import (
    PortalPilot,
    ReviewAction,
    SavePreparation,
    StartPreparation,
)
from study_abroad.application.runtime import open_workflow
from study_abroad.domain.json_data import ModelData
from study_abroad.domain.portal_execution import ExecutionCommand, PortalExecution
from study_abroad.domain.portal_pilot import PortalPackage, PortalPreparation, SelectedOriginal
from study_abroad.infrastructure.portal_execution import SyntheticPortalHttpAdapter
from study_abroad.infrastructure.synthetic_portal import SyntheticPortal


class NoNetworkSource:
    def read(self, source_url: str) -> ModelData:
        raise SourceNotFound("The isolated portal exercise never reads external sources.")


class PortalSandbox:
    def __init__(self) -> None:
        self.lock = Lock()
        self.resources = ExitStack()
        self.executor: PortalExecutor | None = None
        self.application_id: UUID | None = None
        self.handoff_id: UUID | None = None
        self.portal = SyntheticPortal()

    def close(self) -> None:
        self.resources.close()

    def start(self) -> tuple[UUID, UUID]:
        with self.lock:
            if (
                self.executor is not None
                and self.application_id is not None
                and self.handoff_id is not None
            ):
                current = self.executor.view(self.application_id, self.handoff_id)
                if current and current.state in {
                    "preparing",
                    "preparation_unknown",
                    "dispatching",
                    "outcome_unknown",
                }:
                    return self.application_id, self.handoff_id
                pilot = self.executor.pilot
                with pilot.records.transaction(write=False) as tx:
                    record = tx.get("portal_preparation", self.application_id, PortalPreparation)
                    package = (
                        tx.maybe("portal_package", record.package_id, PortalPackage)
                        if record.package_id
                        else None
                    )
                if package is None:
                    raise WorkflowConflict("The saved synthetic review package is missing.")
                now = pilot.clock()
                expired = package.expires_at <= now or (
                    current is not None
                    and current.state == "approved"
                    and current.approval_expires_at is not None
                    and current.approval_expires_at <= now
                )
                if not expired and (
                    current is None or current.state not in {"received", "revoked"}
                ):
                    return self.application_id, self.handoff_id
            portal = self.portal if self.executor is None else SyntheticPortal()
            with ExitStack() as resources:
                directory = resources.enter_context(
                    TemporaryDirectory(prefix="lumio-portal-sandbox-")
                )
                workflow = resources.enter_context(
                    open_workflow(Path(directory), source_adapter=NoNetworkSource())
                )
                workflow.actor = "synthetic-applicant"
                pilot = PortalPilot(workflow)
                result = pilot.start(
                    StartPreparation(
                        action_id=uuid4(),
                        application_kind="admission",
                        instruction_language="English",
                        confirmed_exact_route=True,
                    )
                )
                app_id = UUID(result["application_id"])
                workflow.documents.inbox.mkdir(parents=True)
                path = workflow.documents.inbox / "SYNTHETIC-passport.pdf"
                path.write_bytes(b"%PDF-1.4\nSYNTHETIC EXERCISE ONLY - NO PERSONAL DATA\n%%EOF")
                doc = workflow.register_document(path, kind="identity", mode="local")
                workflow.attach_document(app_id, doc.document_id)
                with pilot.records.transaction(write=False) as tx:
                    record = tx.get("portal_preparation", app_id, PortalPreparation)
                    version = tx.application(app_id).version
                pilot.command(
                    app_id,
                    SavePreparation(
                        action="save",
                        action_id=uuid4(),
                        expected_revision=record.revision,
                        expected_application_version=version,
                        facts={
                            "legal_name": "Synthetic Applicant",
                            "passport_number": "SYNTHETIC-ONLY",
                            "registration_email": "synthetic@example.invalid",
                        },
                        confirmed_facts=True,
                        confirmed_sources=True,
                        studying_in_china=False,
                        registration_mode="first_time",
                        award_phase="unknown",
                        documents={
                            "passport": [SelectedOriginal(document_id=doc.document_id, version=1)]
                        },
                    ),
                )
                for action in ("freeze", "approve", "handoff"):
                    self._review(pilot, app_id, action)
                with pilot.records.transaction(write=False) as tx:
                    record = tx.get("portal_preparation", app_id, PortalPreparation)
                if record.handoff_id is None:
                    raise WorkflowConflict("Synthetic handoff initialization did not complete.")
                executor = PortalExecutor(
                    pilot, SyntheticPortalHttpAdapter(httpx.MockTransport(portal))
                )
                self.resources.close()
                self.resources = resources.pop_all()
                self.application_id, self.handoff_id = app_id, record.handoff_id
                self.executor, self.portal = executor, portal
            return app_id, record.handoff_id

    @staticmethod
    def _review(pilot: PortalPilot, app_id: UUID, action: str) -> None:
        with pilot.records.transaction(write=False) as tx:
            record = tx.get("portal_preparation", app_id, PortalPreparation)
            version = tx.application(app_id).version
            package = (
                tx.maybe("portal_package", record.package_id, PortalPackage)
                if record.package_id
                else None
            )
        # All arguments originate from the validated local preparation, never browser input.
        command = ReviewAction.model_validate(
            {
                "action": action,
                "action_id": uuid4(),
                "expected_revision": record.revision,
                "expected_application_version": version,
                **(
                    {
                        "package_id": record.package_id,
                        "package_digest": package.digest if package else None,
                    }
                    if action != "freeze"
                    else {}
                ),
                **({"approval_id": record.approval_id} if action == "handoff" else {}),
            }
        )
        pilot.command(app_id, command)

    def view(self, handoff_id: UUID) -> PortalExecution | None:
        with self.lock:
            if (
                self.executor is None
                or self.application_id is None
                or handoff_id != self.handoff_id
            ):
                raise WorkflowConflict("Start this isolated synthetic exercise first.")
            return self.executor.view(self.application_id, handoff_id)

    def command(self, command: ExecutionCommand) -> PortalExecution:
        with self.lock:
            if (
                self.executor is None
                or self.application_id is None
                or command.handoff_id != self.handoff_id
            ):
                raise WorkflowConflict("The command belongs to another synthetic exercise.")
            if command.action == "approve_dispatch" and command.human_steps_completed:
                current = self.executor.view(self.application_id, command.handoff_id)
                if current is not None:
                    self.portal.human_completed.add(current.plan.operation_id)
            return self.executor.command(self.application_id, command)
