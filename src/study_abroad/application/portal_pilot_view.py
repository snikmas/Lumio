"""View operations behind the PortalPilot interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot_contracts import (
    PortalView,
)
from study_abroad.domain.json_data import json_object
from study_abroad.domain.portal_pilot import PortalPackage, PortalPreparation
from study_abroad.domain.workflow import Approval

if TYPE_CHECKING:
    from study_abroad.application import portal_pilot as _module


def view(self: _module.PortalPilot, application_id: UUID) -> PortalView:
    with self.records.transaction(write=False) as tx:
        app = tx.application(application_id)
        if not tx.maybe("portal_preparation", application_id, PortalPreparation):
            return {
                "available": False,
                "reason": (
                    "No named preparation is bound to this application. "
                    "Use manual source checks and human handoff."
                ),
            }
        record, app = self._owned(tx, application_id)
        history = self._history(tx, application_id)
        handoffs = [
            {
                **h.model_dump(mode="json"),
                "package": tx.get("portal_package", h.package_id, PortalPackage).model_dump(
                    mode="json"
                ),
            }
            for h in history
        ]
        state = tx.preparation(application_id)
        available, reason = True, None
        try:
            self._bound(tx, application_id)
        except WorkflowConflict as error:
            available, reason = False, str(error)
        package = (
            tx.maybe("portal_package", record.package_id, PortalPackage)
            if record.package_id
            else None
        )
        current = False
        if available and package:
            try:
                self._checked_package(tx, record, app, package.package_id, package.digest)
                current = not state.paused and not state.archived
            except (WorkflowConflict, ValueError):
                pass
        approval = (
            tx.maybe("portal_approval", record.approval_id, Approval)
            if record.approval_id
            else None
        )
        linked_state = (
            tx.preparation(record.linked_admission_id)
            if record.linked_admission_id and available
            else None
        )
        return {
            "available": available,
            "reason": reason,
            "route": json_object(hit.public_route()),
            "record": record.model_dump(mode="json"),
            "application_version": app.version,
            "scope": self._scope(tx, record, app),
            "lifecycle": state.lifecycle.model_dump(mode="json"),
            "package": package.model_dump(mode="json") if package else None,
            "package_current": current,
            "approval": approval.model_dump(mode="json") if approval else None,
            "handoffs": handoffs,
            "pending_steps": self._pending(history),
            "review_issues": self._review_issues(tx, record, app, state),
            "warnings": self._warnings(tx, record, app)[0],
            "confirmed_application_facts": {
                k: f.model_dump(mode="json") for k, f in state.facts.items() if k in hit.FACT_LABELS
            },
            "fact_conflicts": {
                key: values for key, values in state.conflicts.items() if key in hit.FACT_LABELS
            },
            "linked_application_facts": {
                k: f.model_dump(mode="json")
                for k, f in linked_state.facts.items()
                if k in hit.FACT_LABELS and k not in linked_state.conflicts
            }
            if linked_state
            else {},
        }
