"""Commands operations behind the PortalPilot interface."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot_contracts import (
    PortalCommand,
    PortalReceipt,
    ProgressAction,
    ReconcileAction,
    package_digest,
)
from study_abroad.domain.json_data import json_object
from study_abroad.domain.portal_pilot import FactKey, PortalHandoff, PortalPackage
from study_abroad.domain.workflow import Approval, FactConfirmation

if TYPE_CHECKING:
    from study_abroad.application import portal_pilot as _module


def command(
    self: _module.PortalPilot, application_id: UUID, command: PortalCommand
) -> PortalReceipt:
    payload = {"application_id": str(application_id), **command.model_dump(mode="json")}
    with self.records.transaction() as tx:
        if previous := self._replay(tx, command.action_id, payload, application_id):
            return previous
        record, app = self._owned(tx, application_id)
        if isinstance(command, (ProgressAction, ReconcileAction)):
            return self._progress(tx, record, app, command, payload)
        if (
            record.revision != command.expected_revision
            or app.version != command.expected_application_version
        ):
            raise WorkflowConflict("Preparation changed; reload before acting.")
        state = tx.preparation(application_id)
        now = self.clock()
        if command.action != "revoke":
            record, app = self._bound(tx, application_id)
            if state.paused or state.archived:
                raise WorkflowConflict("Resume the application before editing preparation.")
        history = self._history(tx, application_id)
        if command.action in {"save", "freeze", "approve", "handoff"}:
            self._guard_preparation(tx, app, state, history)
        if command.action == "save":
            previous_facts = {
                key: fact.model_dump(mode="json")
                for key, fact in state.facts.items()
                if key in hit.FACT_LABELS
            }
            self.workflow._confirm_facts(
                state,
                [
                    FactConfirmation(
                        key=key,
                        value=value.strip(),
                        applicant_confirmed=True,
                        replace_existing=True,
                    )
                    for key, value in command.facts.items()
                ],
            )
            record.fact_keys = list(command.facts)
            record.registration_mode = command.registration_mode
            if issues := self._registration_issues(state, record):
                raise WorkflowConflict(" ".join(issues))
            record.documents = command.documents
            record.studying_in_china = command.studying_in_china
            record.sources_reviewed_at = now
            state.lifecycle.award_phase = command.award_phase
            state.lifecycle.award_phase_recorded_at = now
            self._originals(tx, record)
            record.content_revision += 1
            record.package_id = record.approval_id = None
            state.history.append(
                {
                    "kind": "confirmation",
                    "actor": self.actor,
                    "at": now.isoformat(),
                    "previous": json_object(previous_facts),
                    "purpose": "portal_preparation",
                }
            )
            state.answers = []
            tx.save_preparation(state, app.version)
        elif command.action == "freeze":
            if issues := self._review_issues(tx, record, app, state):
                raise WorkflowConflict(" ".join(issues))
            required_keys: list[FactKey] = ["legal_name", "passport_number"]
            if record.registration_mode == "first_time":
                required_keys.append("registration_email")
            if record.studying_in_china is None or not all(
                key in record.fact_keys and key in state.facts for key in required_keys
            ):
                raise WorkflowConflict(
                    "Confirm registration details and China-study applicability first."
                )
            if not record.sources_reviewed_at or not timedelta(
                0
            ) <= now - record.sources_reviewed_at < timedelta(hours=24):
                raise WorkflowConflict("Recheck the cited official sources before a new review.")
            expiry = now + timedelta(hours=24)
            if state.deadline:
                expiry = min(expiry, state.deadline)
            if app.draft.application_kind == "scholarship":
                expiry = min(expiry, datetime(2027, 4, 20, tzinfo=UTC))
            if expiry <= now:
                raise WorkflowConflict("Local review cutoff passed; recheck official dates.")
            warnings, conflicts = self._warnings(tx, record, app)
            package = PortalPackage(
                application_id=application_id,
                application_version=app.version,
                preparation_revision=record.content_revision,
                actor=self.actor,
                created_at=now,
                expires_at=expiry,
                scope=self._scope(tx, record, app),
                destination=hit.PORTAL,
                instruction_language=record.instruction_language,
                facts=self._facts(state, record),
                documents=self._originals(tx, record),
                studying_in_china=record.studying_in_china,
                warnings=warnings,
                conflict_digest=conflicts,
                sources=[json_object(source) for source in hit.sources()],
                human_steps=[json_object(step) for step in hit.HUMAN_STEPS],
            )
            package.digest = package_digest(package)
            tx.put("portal_package", package.package_id, package, application_id)
            record.package_id, record.approval_id = package.package_id, None
        elif command.action in {"approve", "revoke", "handoff"}:
            assert command.package_id is not None
            assert command.package_digest is not None
            if command.action == "revoke":
                package = tx.get("portal_package", command.package_id, PortalPackage)
                if (
                    package.application_id != application_id
                    or package.digest != command.package_digest
                ):
                    raise WorkflowConflict("Revocation belongs to a different package.")
            else:
                package = self._checked_package(
                    tx, record, app, command.package_id, command.package_digest
                )
            if command.action == "approve":
                if record.approval_id:
                    previous_approval = tx.get("portal_approval", record.approval_id, Approval)
                    if not previous_approval.consumed_at:
                        previous_approval.revoked_at = now
                        tx.put(
                            "portal_approval",
                            previous_approval.approval_id,
                            previous_approval,
                            application_id,
                        )
                approval = Approval(
                    package_id=package.package_id,
                    package_version=record.content_revision,
                    package_digest=package.digest,
                    application_version=app.version,
                    actor=self.actor,
                    created_at=now,
                    expires_at=min(now + timedelta(hours=24), package.expires_at),
                )
                tx.put("portal_approval", approval.approval_id, approval, application_id)
                record.approval_id = approval.approval_id
            else:
                assert command.approval_id is not None
                approval = tx.get("portal_approval", command.approval_id, Approval)
                if (
                    record.approval_id != approval.approval_id
                    or approval.package_id != package.package_id
                    or approval.actor != self.actor
                    or approval.package_digest != package.digest
                    or approval.consumed_at
                ):
                    raise WorkflowConflict(
                        "Approval is not active, belongs to another package or was consumed."
                    )
                if command.action == "revoke":
                    approval.revoked_at = now
                else:
                    if (
                        approval.revoked_at
                        or approval.expires_at <= now
                        or approval.created_at > now
                        or approval.application_version != app.version
                        or approval.package_version != record.content_revision
                    ):
                        raise WorkflowConflict("Approval expired, was revoked or changed.")
                    if any(h.package_id == package.package_id for h in history):
                        raise WorkflowConflict(
                            "This package already has a handoff; inspect it instead."
                        )
                    approval.consumed_at = now
                    handoff = PortalHandoff(
                        handoff_id=command.action_id,
                        application_id=application_id,
                        package_id=package.package_id,
                        approval_id=approval.approval_id,
                        actor=self.actor,
                        created_at=now,
                        number=len(history) + 1,
                    )
                    tx.put("portal_handoff", handoff.handoff_id, handoff, application_id)
                    record.handoff_id = handoff.handoff_id
                tx.put("portal_approval", approval.approval_id, approval, application_id)
        elif command.action == "award_phase":
            if app.draft.application_kind != "scholarship":
                raise WorkflowConflict("Award phase belongs to a separate scholarship application.")
            state.lifecycle.award_phase = command.phase
            state.lifecycle.award_phase_recorded_at = now
            tx.save_preparation(state, app.version)
        return self._finish(tx, record, command, payload)
