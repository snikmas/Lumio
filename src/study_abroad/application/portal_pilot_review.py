"""Review operations behind the PortalPilot interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot_contracts import (
    PortalReceipt,
    StartPreparation,
    digest,
    package_digest,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.models import Application
from study_abroad.domain.portal_pilot import (
    DocumentSlot,
    FactKey,
    PackageOriginal,
    PortalAction,
    PortalHandoff,
    PortalPackage,
    PortalPreparation,
)
from study_abroad.domain.workflow import AwardPhase, ConfirmedFact, Document, PreparationRecord
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import portal_pilot as _module


def _replay(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    action_id: UUID,
    request: JsonObject,
    application_id: UUID | None = None,
) -> PortalReceipt | None:
    previous = tx.maybe("portal_action", action_id, PortalAction)
    if previous:
        if (
            previous.actor != self.actor
            or previous.request_digest != digest(request)
            or (application_id is not None and previous.application_id != application_id)
        ):
            raise WorkflowConflict("Operation identity belongs to a different request or target.")
        return TypeAdapter(PortalReceipt).validate_python(previous.result)
    return None


def _record(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    action_id: UUID,
    request: JsonObject,
    record: PortalPreparation,
) -> PortalReceipt:
    result: PortalReceipt = {
        "application_id": str(record.application_id),
        "revision": record.revision,
    }
    tx.put(
        "portal_action",
        action_id,
        PortalAction(
            application_id=record.application_id,
            actor=self.actor,
            created_at=self.clock(),
            operation=TypeAdapter(str).validate_python(request.get("action", "start_preparation")),
            request_digest=digest(request),
            result=json_object(result),
        ),
        record.application_id,
    )
    return result


def start(self: _module.PortalPilot, request: StartPreparation) -> PortalReceipt:
    payload = request.model_dump(mode="json")
    if not request.resume_existing:
        # Requests retained before the resume option have no such field in their digest.
        payload.pop("resume_existing")
    with self.records.transaction() as tx:
        if previous := self._replay(tx, request.action_id, payload):
            return previous
        if request.linked_admission_id:
            admission, _ = self._bound(tx, request.linked_admission_id)
            app = tx.application(admission.application_id)
            if app.draft.application_kind != "admission":
                raise WorkflowConflict("Select the exact linked admission application.")
            if request.instruction_language != admission.instruction_language:
                raise WorkflowConflict("Use the linked admission's instruction language.")
        if request.resume_existing:
            matches = [
                item
                for item in tx.list("portal_preparation", PortalPreparation)
                if item.actor == self.actor
                and item.route_id == hit.ROUTE_ID
                and item.instruction_language == request.instruction_language
                and item.linked_admission_id == request.linked_admission_id
                and tx.application(item.application_id).draft.application_kind
                == request.application_kind
                and not tx.preparation(item.application_id).archived
            ]
            if len(matches) > 1:
                raise WorkflowConflict(
                    "Several saved preparations match. Choose the intended record in Applications."
                )
            if matches:
                existing, _ = self._bound(tx, matches[0].application_id)
                return self._record(tx, request.action_id, payload, existing)
        # Named route is a real independently owned application, not a fixture ID.
        app = tx.create_application(hit.named_draft(request.application_kind))
        record = PortalPreparation(
            application_id=app.application_id,
            route_id=hit.ROUTE_ID,
            actor=self.actor,
            instruction_language=request.instruction_language,
            linked_admission_id=request.linked_admission_id,
        )
        tx.put("portal_preparation", app.application_id, record, app.application_id)
        return self._record(tx, request.action_id, payload, record)


def _owned(
    self: _module.PortalPilot, tx: WorkflowTransaction, application_id: UUID
) -> tuple[PortalPreparation, Application]:
    app = tx.application(application_id)
    record = tx.get("portal_preparation", application_id, PortalPreparation)
    if record.actor != self.actor or record.route_id != hit.ROUTE_ID:
        raise WorkflowConflict("This preparation belongs to a different applicant or route.")
    return record, app


def _history(tx: WorkflowTransaction, application_id: UUID) -> list[PortalHandoff]:
    return sorted(
        tx.list("portal_handoff", PortalHandoff, application_id),
        key=lambda handoff: handoff.number,
    )


def _facts(state: PreparationRecord, record: PortalPreparation) -> list[ConfirmedFact]:
    return [state.facts[key] for key in record.fact_keys if key in state.facts]


def _identity_issues(
    self: _module.PortalPilot, tx: WorkflowTransaction, record: PortalPreparation
) -> list[str]:
    if not record.linked_admission_id:
        return []
    linked_record = tx.get("portal_preparation", record.linked_admission_id, PortalPreparation)
    own = tx.preparation(record.application_id)
    linked = tx.preparation(record.linked_admission_id)
    issues = []
    if linked_record.instruction_language != record.instruction_language:
        issues.append("Instruction language differs from the linked admission.")
    if record.registration_mode and record.registration_mode != linked_record.registration_mode:
        issues.append("Use the same HIT account route as the linked admission.")
    required_keys: list[FactKey] = ["legal_name", "passport_number"]
    if record.registration_mode == "first_time":
        required_keys.append("registration_email")
    for key in (*required_keys, "nationality", "date_of_birth"):
        required = key in required_keys
        if not required and key not in record.fact_keys:
            continue
        first, second = own.facts.get(key), linked.facts.get(key)
        if not first or not second:
            issues.append(f"Confirm {hit.FACT_LABELS[key]} in both linked applications.")
        elif first.value.strip() != second.value.strip() or key in linked.conflicts:
            issues.append(f"Resolve {hit.FACT_LABELS[key]} with the linked admission.")
    return issues


def _registration_issues(state: PreparationRecord, record: PortalPreparation) -> list[str]:
    if record.registration_mode is None:
        return ["Choose first-time registration or your existing HIT student account."]
    email = state.facts.get("registration_email")
    if (
        record.registration_mode == "first_time"
        and email
        and (email.value.rpartition("@")[2].casefold() in {"gmail.com", "googlemail.com"})
    ):
        return ["HIT asks first-time applicants to register with a non-Gmail email."]
    return []


def _review_issues(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    record: PortalPreparation,
    app: Application,
    state: PreparationRecord,
) -> list[str]:
    issues = self._identity_issues(tx, record) + self._registration_issues(state, record)
    if (
        state.conflicts
        or state.deadline_needs_review
        or self.workflow._blocking_target_choices(tx, app)
    ):
        issues.append("Resolve conflicting facts, deadline evidence or target choices.")
    return issues


def _bound(
    self: _module.PortalPilot, tx: WorkflowTransaction, application_id: UUID
) -> tuple[PortalPreparation, Application]:
    record, app = self._owned(tx, application_id)
    if not hit.matches_route(app):
        raise WorkflowConflict(
            "This exact application, destination, intake or award is unsupported."
        )
    if record.linked_admission_id:
        linked = tx.application(record.linked_admission_id)
        if linked.draft.application_kind != "admission" or not hit.matches_route(linked):
            raise WorkflowConflict("The linked admission target changed; research the route again.")
        linked_record = tx.get("portal_preparation", record.linked_admission_id, PortalPreparation)
        if linked_record.actor != self.actor:
            raise WorkflowConflict("The linked admission belongs to another applicant.")
    return record, app


def _conflicts(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    record: PortalPreparation,
    app: Application,
    phase: AwardPhase,
) -> tuple[list[str], str]:
    """Only aggregate relevant rule outcomes escape this boundary; no other record IDs/text."""
    if app.draft.application_kind != "scholarship":
        return [], digest([])
    relevant = []
    for other in tx.applications():
        if (
            other.application_id == app.application_id
            or other.draft.application_kind != "scholarship"
        ):
            continue
        state = tx.preparation(other.application_id)
        if state.archived:
            continue
        other_phase = state.lifecycle.award_phase
        if state.lifecycle.applicant_reported_at and other_phase == "unknown":
            other_phase = "applying"
        if other_phase == "inactive":
            continue
        relevant.append(
            (
                str(other.application_id),
                other.version,
                other.draft.target.intake,
                other_phase,
                state.lifecycle.award_phase_recorded_at.isoformat()
                if state.lifecycle.award_phase_recorded_at
                else None,
            )
        )
    warnings = []
    if relevant:
        same_intake = [r for r in relevant if r[2] == hit.INTAKE]
        if phase == "applying" and any(r[3] == "applying" for r in same_intake):
            warnings.append(
                "Applying conflict: another active scholarship application in this "
                "intake requires resolution. The HIT guide prohibits simultaneous "
                "scholarship applications."
            )
        if phase == "holding" and any(r[3] == "holding" for r in same_intake):
            warnings.append(
                "Holding conflict: another scholarship benefit is recorded for "
                "this intake. The HIT guide prohibits multiple scholarship "
                "benefits."
            )
        warnings.append(
            "Other potentially relevant scholarship records exist. Check timing, "
            "award and applicant scope privately before applying or receiving "
            "benefits; unknown/different intakes do not establish a safe "
            "combination."
        )
    if phase == "accepting":
        warnings.append(
            "Accepting: no separate accepting prohibition is evidenced. Check "
            "whether acceptance creates simultaneous applications or overlapping "
            "benefits before any commitment."
        )
    if phase == "unknown":
        warnings.append(
            "Scholarship phase is unknown. Confirm applying, accepting or holding "
            "before the affected external action."
        )
    return warnings, digest(sorted(relevant))


def _originals(
    self: _module.PortalPilot, tx: WorkflowTransaction, record: PortalPreparation
) -> list[PackageOriginal]:
    state = tx.preparation(record.application_id)
    originals = []
    for slot, selected in record.documents.items():
        seen = set()
        for choice in selected:
            if choice.document_id in seen or choice.document_id not in state.document_ids:
                raise WorkflowConflict(
                    "Select distinct originals already attached to this application."
                )
            seen.add(choice.document_id)
            document = tx.get("document", choice.document_id, Document)
            if document.version != choice.version:
                raise WorkflowConflict("A selected original changed version; select it again.")
            self.workflow.documents.verify(document)
            originals.append(
                PackageOriginal(
                    document_id=document.document_id,
                    version=document.version,
                    sha256=document.sha256,
                    filename=document.display_name or document.filename,
                    slot=slot,
                )
            )
    return originals


def _warnings(
    self: _module.PortalPilot, tx: WorkflowTransaction, record: PortalPreparation, app: Application
) -> tuple[list[str], str]:
    warnings, conflict_digest = self._conflicts(
        tx, record, app, tx.preparation(app.application_id).lifecycle.award_phase
    )
    for rule in hit.DOCUMENTS:
        minimum = rule["minimum"]
        if rule["slot"] == "china_study" and record.studying_in_china:
            minimum = 2
        if (
            len(record.documents.get(TypeAdapter(DocumentSlot).validate_python(rule["slot"]), []))
            < minimum
        ):
            warnings.append(
                f"Incomplete reference package: {hit.DOCUMENT_LABELS[rule['slot']]} "
                f"needs {minimum} "
                "explicitly selected original(s), or a human/referee handoff."
            )
    if not record.documents.get("language"):
        warnings.append(
            "Language evidence/exemption unassessed; verify instruction-language "
            "requirements individually."
        )
    return [*hit.WARNINGS, *warnings], conflict_digest


def _scope(
    self: _module.PortalPilot, tx: WorkflowTransaction, record: PortalPreparation, app: Application
) -> JsonObject:
    linked = tx.application(record.linked_admission_id) if record.linked_admission_id else None
    return {
        "route_id": hit.ROUTE_ID,
        "institution": hit.INSTITUTION,
        "faculty": hit.FACULTY,
        "programme": hit.PROGRAMME,
        "qualification": "master",
        "intake": hit.INTAKE,
        "application_kind": app.draft.application_kind,
        "award": hit.AWARD if app.draft.application_kind == "scholarship" else None,
        "scholarship_target_id": str(app.draft.scholarship_target_id)
        if app.draft.scholarship_target_id
        else None,
        "linked_admission_id": str(record.linked_admission_id) if linked else None,
        "linked_admission_version": linked.version if linked else None,
        "award_phase": tx.preparation(app.application_id).lifecycle.award_phase,
        "registration_mode": record.registration_mode,
        "readiness": "reference_only_eligibility_unassessed",
    }


def _checked_package(
    self: _module.PortalPilot,
    tx: WorkflowTransaction,
    record: PortalPreparation,
    app: Application,
    package_id: UUID,
    expected_digest: str,
) -> PortalPackage:
    state = tx.preparation(app.application_id)
    if issues := self._review_issues(tx, record, app, state):
        raise WorkflowConflict(" ".join(issues))
    package = tx.get("portal_package", package_id, PortalPackage)
    if (
        package.application_id != app.application_id
        or package.actor != self.actor
        or record.package_id != package.package_id
        or package.digest != expected_digest
        or package.digest != package_digest(package)
    ):
        raise WorkflowConflict("Review the exact package for this application and applicant.")
    if package.expires_at <= self.clock() or package.created_at > self.clock():
        raise WorkflowConflict("The reference review expired; recheck sources and prepare again.")
    if (
        package.application_version != app.version
        or package.preparation_revision != record.content_revision
        or package.scope != self._scope(tx, record, app)
        or package.documents != self._originals(tx, record)
        or package.facts != self._facts(state, record)
        or package.conflict_digest != self._warnings(tx, record, app)[1]
    ):
        raise WorkflowConflict(
            "Upstream facts, target, scholarship context or document versions "
            "changed; review a new package."
        )
    return package
