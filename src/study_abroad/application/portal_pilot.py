"""Durable, target-bound local preparation. No network, browser driver or submission adapter."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from pydantic import Field, field_validator, model_validator

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.errors import WorkflowConflict
from study_abroad.domain.models import DomainModel
from study_abroad.domain.portal_pilot import (
    DocumentSlot,
    FactKey,
    HumanProgress,
    HumanStep,
    PackageOriginal,
    PortalAction,
    PortalHandoff,
    PortalPackage,
    PortalPreparation,
    SelectedOriginal,
    StepReconciliation,
)
from study_abroad.domain.workflow import (
    Approval,
    AwardPhase,
    Document,
    FactConfirmation,
    Submission,
)


class ApplicantInput(DomainModel):
    @field_validator(
        "confirmed_exact_route",
        "confirmed_facts",
        "confirmed_sources",
        "checked_official_records",
        mode="before",
        check_fields=False,
    )
    @classmethod
    def explicit_confirmation(cls, value):
        if value is not True:
            raise ValueError("Explicit applicant confirmation is required.")
        return value


class StartPreparation(ApplicantInput):
    action_id: UUID
    application_kind: Literal["admission", "scholarship"]
    instruction_language: Literal["Chinese", "English"]
    linked_admission_id: UUID | None = None
    confirmed_exact_route: Literal[True]

    @model_validator(mode="after")
    def linked_award(self):
        if (self.application_kind == "scholarship") != (self.linked_admission_id is not None):
            raise ValueError("A linked award needs its admission; admission cannot link itself.")
        return self


class SavePreparation(ApplicantInput):
    action: Literal["save"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    facts: dict[FactKey, str] = Field(max_length=8)
    confirmed_facts: Literal[True]
    confirmed_sources: Literal[True]
    studying_in_china: bool = Field(strict=True)
    registration_mode: Literal["first_time", "existing_student"]
    documents: dict[DocumentSlot, list[SelectedOriginal]]
    award_phase: AwardPhase

    @model_validator(mode="after")
    def bounded_values(self):
        if any(not v.strip() or len(v) > 300 for v in self.facts.values()):
            raise ValueError("Enter bounded confirmed reference facts only.")
        if any(len(v) > 30 for v in self.documents.values()):
            raise ValueError("Select at most 30 originals per requirement.")
        return self


class ReviewAction(ApplicantInput):
    action: Literal["freeze", "approve", "revoke", "handoff"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    package_id: UUID | None = None
    package_digest: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    approval_id: UUID | None = None

    @model_validator(mode="after")
    def exact_operation(self):
        if self.action == "freeze":
            valid = self.package_id is self.package_digest is self.approval_id is None
        else:
            valid = self.package_id is not None and self.package_digest is not None
            valid = valid and (
                (self.action in {"revoke", "handoff"}) == (self.approval_id is not None)
            )
        if not valid:
            raise ValueError("Identify the exact reviewed operation.")
        return self


class ProgressAction(ApplicantInput):
    action: Literal["report"]
    action_id: UUID
    handoff_id: UUID
    expected_handoff_version: int = Field(ge=1, strict=True)
    step: HumanStep
    state: Literal["waiting", "user_reported", "outcome_unknown"]


class ReconcileAction(ApplicantInput):
    action: Literal["reconcile"]
    action_id: UUID
    handoff_id: UUID
    expected_handoff_version: int = Field(ge=1, strict=True)
    step: HumanStep
    result: Literal["not_sent", "reported_complete"]
    checked_official_records: Literal[True]


class AwardPhaseAction(ApplicantInput):
    action: Literal["award_phase"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    phase: AwardPhase
    confirmed_facts: Literal[True]


PortalCommand = SavePreparation | ReviewAction | ProgressAction | ReconcileAction | AwardPhaseAction


def digest(value) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def package_digest(package):
    return digest(package.model_dump(mode="json", exclude={"digest"}))


class PortalPilot:
    def __init__(self, workflow):
        self.workflow = workflow
        self.actor = workflow.actor
        self.clock = workflow.clock
        self.records = workflow.records

    def _replay(self, tx, action_id, request, application_id=None):
        previous = tx.maybe("portal_action", action_id, PortalAction)
        if previous:
            if (
                previous.actor != self.actor
                or previous.request_digest != digest(request)
                or (application_id is not None and previous.application_id != application_id)
            ):
                raise WorkflowConflict(
                    "Operation identity belongs to a different request or target."
                )
            return previous.result
        return None

    def _record(self, tx, action_id, request, record):
        result = {"application_id": str(record.application_id), "revision": record.revision}
        tx.put(
            "portal_action",
            action_id,
            PortalAction(
                application_id=record.application_id,
                actor=self.actor,
                created_at=self.clock(),
                operation=request.get("action", "start_preparation"),
                request_digest=digest(request),
                result=result,
            ),
            record.application_id,
        )
        return result

    def start(self, request: StartPreparation):
        payload = request.model_dump(mode="json")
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

    def _owned(self, tx, application_id):
        app = tx.application(application_id)
        record = tx.get("portal_preparation", application_id, PortalPreparation)
        if record.actor != self.actor or record.route_id != hit.ROUTE_ID:
            raise WorkflowConflict("This preparation belongs to a different applicant or route.")
        return record, app

    @staticmethod
    def _history(tx, application_id):
        return sorted(
            tx.list("portal_handoff", PortalHandoff, application_id),
            key=lambda handoff: handoff.number,
        )

    @staticmethod
    def _facts(state, record):
        return [state.facts[key] for key in record.fact_keys if key in state.facts]

    def _identity_issues(self, tx, record):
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
        required_keys = ["legal_name", "passport_number"]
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

    @staticmethod
    def _registration_issues(state, record):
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

    def _review_issues(self, tx, record, app, state):
        issues = self._identity_issues(tx, record) + self._registration_issues(state, record)
        if (
            state.conflicts
            or state.deadline_needs_review
            or self.workflow._blocking_target_choices(tx, app)
        ):
            issues.append("Resolve conflicting facts, deadline evidence or target choices.")
        return issues

    def _bound(self, tx, application_id):
        record, app = self._owned(tx, application_id)
        if not hit.matches_route(app):
            raise WorkflowConflict(
                "This exact application, destination, intake or award is unsupported."
            )
        if record.linked_admission_id:
            linked = tx.application(record.linked_admission_id)
            if linked.draft.application_kind != "admission" or not hit.matches_route(linked):
                raise WorkflowConflict(
                    "The linked admission target changed; research the route again."
                )
            linked_record = tx.get(
                "portal_preparation", record.linked_admission_id, PortalPreparation
            )
            if linked_record.actor != self.actor:
                raise WorkflowConflict("The linked admission belongs to another applicant.")
        return record, app

    def _conflicts(self, tx, record, app, phase):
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

    def _originals(self, tx, record):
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

    def _warnings(self, tx, record, app):
        warnings, conflict_digest = self._conflicts(
            tx, record, app, tx.preparation(app.application_id).lifecycle.award_phase
        )
        for rule in hit.DOCUMENTS:
            minimum = rule["minimum"]
            if rule["slot"] == "china_study" and record.studying_in_china:
                minimum = 2
            if len(record.documents.get(rule["slot"], [])) < minimum:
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

    def _scope(self, tx, record, app):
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

    def _checked_package(self, tx, record, app, package_id, expected_digest):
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
            raise WorkflowConflict(
                "The reference review expired; recheck sources and prepare again."
            )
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

    def _finish(self, tx, record, command, payload):
        record.revision += 1
        tx.put("portal_preparation", record.application_id, record, record.application_id)
        return self._record(tx, command.action_id, payload, record)

    @staticmethod
    def _pending(history):
        return [
            {"handoff_id": str(handoff.handoff_id), "step": step}
            for handoff in history
            for step, progress in handoff.progress.items()
            if progress.state == "outcome_unknown"
        ]

    def _guard_preparation(self, tx, app, state, history):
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

    def _progress(self, tx, record, app, command, payload):
        # Past external truth belongs to its operation, even after replacement or target edits.
        handoff = tx.maybe("portal_handoff", command.handoff_id, PortalHandoff)
        if (
            not handoff
            or handoff.application_id != app.application_id
            or handoff.actor != self.actor
        ):
            raise WorkflowConflict(
                "Progress must identify this exact application's handoff operation."
            )
        if command.expected_handoff_version != handoff.version:
            raise WorkflowConflict(
                "This handoff changed; reload it before recording another outcome."
            )
        package = tx.get("portal_package", handoff.package_id, PortalPackage)
        if package.application_id != app.application_id or package.digest != package_digest(
            package
        ):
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
                raise WorkflowConflict(
                    "Only this handoff's selected uncertain step can be reconciled."
                )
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

    def command(self, application_id: UUID, command: PortalCommand):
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
                previous = {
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
                        "previous": previous,
                        "purpose": "portal_preparation",
                    }
                )
                state.answers = []
                tx.save_preparation(state, app.version)
            elif command.action == "freeze":
                if issues := self._review_issues(tx, record, app, state):
                    raise WorkflowConflict(" ".join(issues))
                required_keys = ["legal_name", "passport_number"]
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
                    raise WorkflowConflict(
                        "Recheck the cited official sources before a new review."
                    )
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
                    sources=hit.sources(),
                    human_steps=hit.HUMAN_STEPS,
                )
                package.digest = package_digest(package)
                tx.put("portal_package", package.package_id, package, application_id)
                record.package_id, record.approval_id = package.package_id, None
            elif command.action in {"approve", "revoke", "handoff"}:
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
                        previous = tx.get("portal_approval", record.approval_id, Approval)
                        if not previous.consumed_at:
                            previous.revoked_at = now
                            tx.put(
                                "portal_approval", previous.approval_id, previous, application_id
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
                    raise WorkflowConflict(
                        "Award phase belongs to a separate scholarship application."
                    )
                state.lifecycle.award_phase = command.phase
                state.lifecycle.award_phase_recorded_at = now
                tx.save_preparation(state, app.version)
            return self._finish(tx, record, command, payload)

    def view(self, application_id: UUID):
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
                "route": hit.public_route(),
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
                    k: f.model_dump(mode="json")
                    for k, f in state.facts.items()
                    if k in hit.FACT_LABELS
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
