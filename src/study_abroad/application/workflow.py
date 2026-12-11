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

import hashlib
import json
from collections.abc import Callable
from datetime import date, datetime, time, timedelta
from pathlib import Path
from uuid import UUID

from study_abroad.application import preparation
from study_abroad.application.diagnostics import report_unexpected
from study_abroad.application.errors import ApplicationStorageError, DraftConflict, WorkflowConflict
from study_abroad.application.preparation_contracts import PreparationResult
from study_abroad.application.preparation_inspection import (
    has_requested_intake_evidence_task,
    prepare_programme,
)
from study_abroad.application.source_dates import source_timezone
from study_abroad.application.target_resolution import (
    CORE_FIELDS,
    IDENTITY_FIELDS,
    award_identity,
    independently_owned_draft,
    normalized,
    requirement_signature,
    target_matches,
)
from study_abroad.domain.models import EvidenceState, NextAction, SourceEvidence, SourceMode
from study_abroad.domain.workflow import (
    AdministrativeAnswer,
    Approval,
    Confirmations,
    ConfirmedFact,
    Document,
    Opportunity,
    PreparationRecord,
    Readiness,
    ReviewPackage,
    Submission,
    SubmissionHandoff,
    SubmissionStatus,
    TargetClarifications,
    TargetResolution,
    WorkflowStatus,
    utcnow,
)

# Explicit administrative field allowlist. Applicant-written statements and
# cover letters are never generated, rewritten or translated here.
ADMINISTRATIVE_FIELDS = {
    "legal_name",
    "email",
    "nationality",
    "current_qualification",
    "graduation_date",
    "grade",
    "grading_scale",
    "language_test",
    "admission_reference",
}
HUMAN_STEPS = [
    "Applicant completes declarations of truth, signatures, payments and CAPTCHA when required.",
    "Applicant supplies their own personal statement or cover letter when required.",
]
SOURCE_MAX_AGE = timedelta(hours=24)


def deadline_source_needs_review(
    state: PreparationRecord, source: SourceEvidence | None, now: datetime
) -> bool:
    return (
        bool(state.refresh_error)
        or source is None
        or source.mode != SourceMode.LIVE
        or not timedelta(0) <= now - source.checked_at <= SOURCE_MAX_AGE
    )


def package_digest(package: ReviewPackage) -> str:
    content = package.model_dump(mode="json", exclude={"digest"})
    # Preserve hashes of stored packages from before source-gap metadata existed.
    # Nonempty gaps remain bound to the reviewed content.
    if not content["draft"]["source_gaps"]:
        content["draft"].pop("source_gaps")
    return hashlib.sha256(
        json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class WorkflowService:
    def __init__(
        self,
        *,
        applications,
        workflow_repository,
        catalogue,
        source_adapter,
        document_store,
        submission_adapter,
        actor: str = "local-applicant",
        clock: Callable[[], datetime] = utcnow,
        inspection_service=None,
    ):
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

    def search_programmes(self, filters=None):
        return self.catalogue.search("programme", filters)

    def search_scholarships(self, filters=None):
        return self.catalogue.search("scholarship", filters)

    def get_university(self, university_id):
        return self.catalogue.university(university_id)

    def get_programme(self, programme_id):
        result = self.catalogue.get(programme_id)
        if result.kind != "programme":
            raise ValueError("The selected ID identifies a scholarship, not a programme.")
        return result

    def get_scholarship(self, scholarship_id):
        result = self.catalogue.get(scholarship_id)
        if result.kind != "scholarship":
            raise ValueError("The selected ID identifies a programme, not a scholarship.")
        return result

    def get_requirements(self, target, intake=None):
        return self.catalogue.requirements(target, intake)

    def save_opportunity(self, opportunity_id):
        opportunity = self.catalogue.get(opportunity_id)
        with self.records.transaction() as tx:
            # A repeat save must preserve the original snapshot and personal note.
            if tx.maybe("bookmark", opportunity.opportunity_id, Opportunity) is None:
                tx.put("bookmark", opportunity.opportunity_id, opportunity)
        return opportunity.opportunity_id

    def remove_saved_opportunity(self, opportunity_id):
        with self.records.transaction() as tx:
            tx.remove_bookmark(UUID(str(opportunity_id)))

    def list_saved_opportunities(self):
        with self.records.transaction(write=False) as tx:
            return sorted(tx.list("bookmark", Opportunity), key=lambda item: item.name)

    def compare_opportunities(self, opportunity_ids):
        return self.catalogue.compare(opportunity_ids)

    def inspect_programme(
        self,
        source_url=None,
        intake=None,
        *,
        refresh=False,
        allow_provisional=False,
        application_id=None,
        selected_application_id=None,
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

    def _inspect_programme_draft(self, source_url, intake=None, *, refresh=False, guard=None):
        """Strict source recheck for existing durable refresh operations."""
        if self.inspection_service is not None:
            options = {"guard": guard} if guard is not None else {}
            return self.inspection_service.inspect(
                source_url, intake, refresh=refresh, **options
            ).draft
        return preparation.inspect_programme(source_url, intake, source_adapter=self.source_adapter)

    def preview_preparation(self, input_data):
        return preparation.preview_preparation(input_data)

    def save_application(self, draft):
        return preparation.save_application(draft, repository=self.applications)

    def safe_save_application(self, draft):
        """Model-facing save: preserve retries and ask before any possible duplicate."""
        draft = preparation.preview_preparation(draft)
        with self.records.transaction() as tx:
            return self.save_application_in_transaction(tx, draft)

    def save_application_in_transaction(self, tx, draft):
        """Reuse safe-save rules inside a caller-owned application transaction."""
        decisions = [
            item
            for item in tx.list("target_resolution", TargetResolution)
            if item.draft == draft and item.actor == self.actor and item.state == "resolved"
        ]
        if decisions:
            if len({item.application_id for item in decisions}) != 1:
                raise WorkflowConflict(
                    "This draft has conflicting target choices; select a record."
                )
            decision = decisions[-1]
            tx.application(decision.application_id)
            return decision
        applications = tx.applications()
        existing = next((a for a in applications if a.draft.draft_id == draft.draft_id), None)
        if existing:
            if existing.draft != draft:
                raise DraftConflict("This draft already has different saved content.")
            return existing.application_id
        matches = target_matches(draft, applications)
        if matches:
            # Repeated tool retries return the same unanswered choice.
            pending = next(
                (
                    r
                    for r in tx.list("target_resolution", TargetResolution)
                    if r.state == "pending" and r.draft == draft
                ),
                None,
            )
            if pending:
                return pending
            resolution = TargetResolution(
                actor=self.actor,
                created_at=self.clock(),
                draft=draft,
                matches=matches,
                question="A saved application may match. Explicitly choose which record "
                "to resume before saving or combining this work.",
            )
            tx.put("target_resolution", resolution.resolution_id, resolution)
            return resolution
        return tx.create_application(draft).application_id

    def get_application(self, application_id):
        return preparation.get_application(application_id, repository=self.applications)

    def list_applications(self):
        return preparation.list_applications(repository=self.applications)

    def find_matching_applications(self, draft):
        draft = preparation.preview_preparation(draft)
        with self.records.transaction(write=False) as tx:
            return target_matches(draft, tx.applications())

    def resolve_target(self, draft, *, application_id=None):
        """Save an unresolved choice; never merge or create on a guessed match."""
        draft = preparation.preview_preparation(draft)
        with self.records.transaction() as tx:
            origin = tx.application(UUID(str(application_id))) if application_id else None
            matches = target_matches(draft, tx.applications())
            resolution = TargetResolution(
                actor=self.actor,
                created_at=self.clock(),
                draft=draft,
                originating_application_id=origin.application_id if origin else None,
                matches=matches,
                question=(
                    "A saved target may match. Choose the application to resume, or explicitly "
                    "choose a different target; uncertain matches are not merged."
                    if matches
                    else "Confirm this target, correct the provisional record, or "
                    "explicitly choose a different target."
                ),
            )
            tx.put(
                "target_resolution",
                resolution.resolution_id,
                resolution,
                resolution.originating_application_id,
            )
            return resolution

    def confirm_target_choice(
        self, resolution_id, choice, *, application_id=None, expected_version=None
    ):
        if choice not in {"create", "resume", "correct_provisional", "different_target"}:
            raise ValueError("Choose create, resume, correct_provisional or different_target.")
        with self.records.transaction() as tx:
            resolution = tx.get("target_resolution", UUID(str(resolution_id)), TargetResolution)
            selected = UUID(str(application_id)) if application_id else None
            if resolution.state == "resolved":
                if resolution.choice != choice or (
                    selected is not None and selected != resolution.application_id
                ):
                    raise WorkflowConflict("This target choice was already resolved differently.")
                return resolution
            previous = [
                item
                for item in tx.list("target_resolution", TargetResolution)
                if item.state == "resolved"
                and item.actor == resolution.actor
                and item.draft == resolution.draft
                and item.originating_application_id == resolution.originating_application_id
            ]
            if previous:
                if (
                    len({item.application_id for item in previous}) != 1
                    or any(item.choice != choice for item in previous)
                    or (selected is not None and selected != previous[-1].application_id)
                ):
                    raise WorkflowConflict(
                        "This proposed draft already has another confirmed choice."
                    )
                resolved = previous[-1]
                tx.application(resolved.application_id)
                resolution.state = "resolved"
                resolution.choice = choice
                resolution.application_id = resolved.application_id
                resolution.matches = resolved.matches
                tx.put(
                    "target_resolution",
                    resolution.resolution_id,
                    resolution,
                    resolution.originating_application_id,
                )
                return resolution
            # Match again inside the creation transaction, closing concurrent re-entry races.
            matches = target_matches(resolution.draft, tx.applications())
            if choice == "resume":
                if selected is None or selected not in {m.application_id for m in matches}:
                    raise WorkflowConflict("Explicitly select a matching saved application.")
                app = tx.application(selected)
                if expected_version is not None and app.version != expected_version:
                    raise WorkflowConflict("The application changed; reload before choosing.")
            elif choice == "correct_provisional":
                selected = selected or resolution.originating_application_id
                if selected is None:
                    raise ValueError("Select the provisional application to correct.")
                app, state = self._editable(tx, selected, expected_version)
                if (
                    app.draft.application_kind != resolution.draft.application_kind
                    or award_identity(app.draft) != award_identity(resolution.draft)
                ):
                    raise WorkflowConflict("An admission or award change needs a separate record.")
                if app.draft.target.has_core_identity and (
                    app.draft.preparation_state != "needs_target_clarification"
                ):
                    raise WorkflowConflict("A deliberate target change needs a separate record.")
                if any(m.application_id != selected for m in matches):
                    raise WorkflowConflict("Another saved target may match; choose it to resume.")
                replacement = resolution.draft.model_copy(deep=True)
                replacement.draft_id = app.draft.draft_id
                replacement.created_at = app.draft.created_at
                state.history.append(
                    {
                        "kind": "target_correction",
                        "actor": self.actor,
                        "at": self.clock().isoformat(),
                        "previous_draft": app.draft.model_dump(mode="json"),
                    }
                )
                # Target corrections do not transfer old eligibility/fulfilment assertions.
                state.confirmations = {}
                state.refresh_error = None
                state.last_refresh_succeeded_at = None
                state.preparation_started = False
                state.deadline = None
                state.deadline_evidence_id = None
                state.deadline_needs_review = False
                tx.save_preparation(state, app.version, replacement)
            else:
                if any(match.match == "exact" for match in matches) or (
                    matches and choice != "different_target"
                ):
                    raise WorkflowConflict("A saved target may match; choose it to resume first.")
                if choice == "different_target":
                    origin_id = resolution.originating_application_id
                    if origin_id is None:
                        raise ValueError(
                            "A different target choice needs its original application."
                        )
                    origin = tx.application(origin_id)
                    if expected_version is not None and origin.version != expected_version:
                        raise WorkflowConflict("The original application changed; reload it.")
                    if (
                        origin.draft.application_kind == resolution.draft.application_kind
                        and award_identity(origin.draft) == award_identity(resolution.draft)
                        and all(
                            normalized(getattr(origin.draft.target, k))
                            == normalized(getattr(resolution.draft.target, k))
                            for k in IDENTITY_FIELDS
                        )
                    ):
                        raise WorkflowConflict("The same target should resume its saved record.")
                elif resolution.originating_application_id is not None:
                    raise WorkflowConflict(
                        "Use correction or different_target for an existing record."
                    )
                app = tx.create_application(independently_owned_draft(resolution.draft))
            resolution.state = "resolved"
            resolution.choice = choice
            resolution.application_id = app.application_id
            resolution.matches = matches
            tx.put(
                "target_resolution",
                resolution.resolution_id,
                resolution,
                resolution.originating_application_id,
            )
            return resolution

    def _pending_choices(self, tx, application_id):
        return [
            r
            for r in tx.list("target_resolution", TargetResolution)
            if r.state == "pending"
            and (
                r.originating_application_id == application_id
                or application_id in {m.application_id for m in r.matches}
            )
        ]

    def list_target_choices(self):
        with self.records.transaction(write=False) as tx:
            return tx.list("target_resolution", TargetResolution)

    def _blocking_target_choices(self, tx, app):
        return [
            r
            for r in self._pending_choices(tx, app.application_id)
            if app.application_id in {m.application_id for m in r.matches}
            or app.draft.preparation_state == "needs_target_clarification"
        ]

    def get_target_clarifications(self, application_id):
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            missing = [key for key in CORE_FIELDS if getattr(app.draft.target, key) is None]
            questions = [
                f"Confirm the target {key} needed for route-specific preparation."
                for key in missing
            ]
            if not missing and app.draft.preparation_state == "needs_target_clarification":
                questions.append(
                    "Resolve the programme, campus or study-mode ambiguity against "
                    "the selected official route."
                )
            return TargetClarifications(
                application_id=app.application_id,
                missing_fields=missing,
                questions=questions,
                pending_choices=self._pending_choices(tx, app.application_id),
            )

    def get_application_status(self, application_id):
        # Preparation and readiness share one snapshot; read projections reuse
        # the same calculation inside their existing transaction.
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            return self.application_status(tx, app)

    def application_status(self, tx, app):
        """Derive current status for an application loaded in the caller's transaction."""
        from study_abroad.application.home_journey import journey_status

        state = tx.preparation(app.application_id)
        readiness = self._readiness(tx, app, state)
        unresolved_target = bool(self._blocking_target_choices(tx, app))
        journey = journey_status(
            tx,
            app,
            state,
            unresolved_target=(
                unresolved_target
                or not app.draft.target.has_core_identity
                or app.draft.preparation_state == "needs_target_clarification"
            ),
            ready_for_review=readiness.ready_for_review,
        )
        status = WorkflowStatus(
            **preparation.build_application_status(app).model_dump(),
            journey=journey,
            paused=state.paused,
            pause_reason=state.pause_reason,
            sources=app.draft.evidence,
            changes=state.history,
            pending_target_choices=self._pending_choices(tx, app.application_id),
            last_refresh_attempt_at=state.last_refresh_attempt_at,
            last_refresh_succeeded_at=state.last_refresh_succeeded_at,
            refresh_error=state.refresh_error,
            deadline=state.deadline,
        )
        status.blockers = list(dict.fromkeys([*status.blockers, *readiness.blockers]))
        status.unknowns = list(dict.fromkeys([*status.unknowns, *readiness.unknowns]))
        next_action = app.draft.next_action
        owner = "applicant"
        reason = "Derived from the durable preparation state."
        blocker = status.blockers[0] if status.blockers else None
        if journey.stage == "result":
            status.progress = "An application result is recorded."
            description = "Review the recorded application result."
            blocker = None
        elif (
            not journey.closed and journey.submission
            and journey.submission.state == "outcome_unknown"
        ):
            status.progress = "The submission outcome is unknown; no retry is authorized."
            description = "Check the exact portal handoff and reconcile the uncertain action."
            blocker = "Reconcile the uncertain submission before retrying."
        elif journey.closed:
            status.progress = "This application record is archived."
            description = "Review the archived application record."
            blocker = None
        elif journey.stage == "waiting":
            status.progress = "Submission is recorded. An application result is pending."
            description = (
                "Follow up with the institution on the recorded date."
                if journey.follow_up_at
                else "Check the institution application portal for an update."
            )
            blocker = None
        elif state.paused:
            description = "Resume this paused application before starting preparation work."
        elif state.refresh_error:
            description = (
                "Recheck the official source or provide an allowed excerpt for human review."
            )
        elif not unresolved_target and has_requested_intake_evidence_task(app.draft):
            description = next_action.description
            owner = next_action.owner
            reason = next_action.reason
        elif not app.draft.target.has_core_identity or unresolved_target:
            description = (
                "Resolve the consequential target choice before route-specific preparation."
            )
        elif self._sources_stale(app.draft):
            description = "Refresh the source requirements before continuing preparation."
        elif status.blockers:
            description = "Review the listed source gaps and missing evidence with the applicant."
        else:
            description = "Review the current application package and applicant-owned actions."
        status.next_action = NextAction(
            action_id=app.draft.next_action.action_id,
            description=description,
            owner=owner,
            reason=reason,
            blocker=blocker,
        )
        return status

    def register_document(self, path: Path, *, kind: str, mode: str = "local") -> Document:
        """Register an explicitly selected original without parsing or cloud processing."""
        # Resolve earlier uncertain registrations before creating another copy.
        for pending in self.documents.registrations_to_recover():
            with self.records.transaction(write=False) as tx:
                saved = tx.maybe("document", pending.document_id, Document)
            if saved is None:
                self.documents.discard(pending)
            else:
                # An alias can change after registration without invalidating the copy.
                mutable = {"display_name", "metadata_version"}
                if saved.model_dump(exclude=mutable) != pending.model_dump(exclude=mutable):
                    raise WorkflowConflict("Stored document and recovery metadata do not match.")
            self.documents.clear_registration_recovery(pending)
        document = self.documents.register(Path(path), kind=kind, mode=mode)
        try:
            with self.records.transaction() as tx:
                tx.put("document", document.document_id, document)
        except BaseException:
            persisted = None
            try:
                with self.records.transaction(write=False) as tx:
                    persisted = tx.maybe("document", document.document_id, Document) is not None
            except Exception:
                # Keep a completed read even if closing that read transaction
                # fails. If the read itself failed, the outcome remains unknown.
                pass
            needs_recovery = persisted is None
            if persisted is False:
                try:
                    self.documents.discard(document)
                except (OSError, ValueError):
                    needs_recovery = True
            if needs_recovery:
                try:
                    self.documents.keep_registration_for_recovery(document)
                except (OSError, ValueError):
                    raise ApplicationStorageError(
                        "Document outcome could not be checked. Its copy was kept for recovery "
                        f"with ID {document.document_id}; no new save was confirmed."
                    ) from None
            raise
        return document

    def _editable(self, tx, application_id, expected_version, *, allow_paused=False):
        application = tx.application(UUID(str(application_id)))
        if expected_version is not None and application.version != expected_version:
            raise WorkflowConflict("The application changed; reload before editing.")
        attempts = tx.list("submission", Submission, application.application_id)
        if any(
            a.state in {"dispatching", "outcome_unknown", "simulated_success"} for a in attempts
        ):
            raise WorkflowConflict(
                "Preserve the submitted/uncertain record; reconcile or start a new application."
            )
        state = tx.preparation(application.application_id)
        if state.paused and not allow_paused:
            raise WorkflowConflict("This application is paused; resume it before preparation work.")
        return application, state

    def pause_application(self, application_id, *, reason=None, expected_version=None):
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version, allow_paused=True)
            state.paused = True
            if reason and reason.strip():
                state.pause_reason = reason.strip()
            # A repeated pause must also stop a concurrently dispatched resume fetch.
            state.history.append(
                {
                    "kind": "paused",
                    "actor": self.actor,
                    "at": self.clock().isoformat(),
                    "reason": state.pause_reason,
                }
            )
            tx.save_preparation(state, app.version)
        return self.get_application_status(application_id)

    def _sources_stale(self, draft):
        now = self.clock()
        return not draft.evidence or any(
            e.checked_at > now or now - e.checked_at > SOURCE_MAX_AGE for e in draft.evidence
        )

    def resume_application(self, application_id, *, expected_version=None):
        before = self.get_application(application_id)
        if expected_version is not None and before.version != expected_version:
            raise WorkflowConflict("The application changed; reload before resuming.")
        with self.records.transaction(write=False) as tx:
            state = tx.preparation(before.application_id)
        if self._sources_stale(before.draft) or state.refresh_error:
            before = self._refresh_requirements(before, allow_paused=True)
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, before.version, allow_paused=True)
            if state.paused:
                state.paused = False
                state.pause_reason = None
                state.history.append(
                    {"kind": "resumed", "actor": self.actor, "at": self.clock().isoformat()}
                )
                tx.save_preparation(state, app.version)
        return self.get_application_status(application_id)

    def start_preparation(self, application_id, *, expected_version=None):
        # A cache hit from discovery is insufficient at preparation start.
        before = self.get_application(application_id)
        if expected_version is not None and before.version != expected_version:
            raise WorkflowConflict("The application changed; reload before preparing.")
        with self.records.transaction(write=False) as tx:
            self._editable(tx, application_id, before.version)
            if not before.draft.target.has_core_identity or self._blocking_target_choices(
                tx, before
            ):
                raise WorkflowConflict(
                    "Resolve consequential target information before preparation."
                )
        refreshed = self._refresh_requirements(before)
        if self._sources_stale(refreshed.draft):
            raise WorkflowConflict("The rechecked source is still stale; obtain current evidence.")
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, refreshed.version)
            state.preparation_started = True
            state.history.append(
                {"kind": "preparation_started", "actor": self.actor, "at": self.clock().isoformat()}
            )
            tx.save_preparation(state, app.version)
        return self.get_application_status(application_id)

    def confirm_application_deadline(
        self,
        application_id,
        deadline,
        evidence_id,
        *,
        applicant_confirmed,
        expected_version=None,
        timezone_label=None,
    ):
        from pydantic import AwareDatetime, TypeAdapter

        if applicant_confirmed is not True:
            raise ValueError(
                "A consequential date/time zone needs explicit applicant confirmation."
            )
        deadline = TypeAdapter(AwareDatetime).validate_python(deadline)
        evidence_id = UUID(str(evidence_id))
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version)
            if evidence_id not in {e.evidence_id for e in app.draft.evidence}:
                raise ValueError("The deadline must reference this target's source evidence.")
            state.history.append(
                {
                    "kind": "deadline_confirmed",
                    "actor": self.actor,
                    "at": self.clock().isoformat(),
                    "previous_deadline": (state.deadline.isoformat() if state.deadline else None),
                    "previous_deadline_timezone": state.deadline_timezone,
                }
            )
            state.deadline, state.deadline_evidence_id = deadline, evidence_id
            state.deadline_timezone = timezone_label
            state.deadline_needs_review = False
            tx.save_preparation(state, app.version)
        return self.get_application_status(application_id)

    def confirm_local_application_deadline(
        self,
        application_id,
        *,
        date_text,
        time_text,
        timezone,
        evidence_id,
        applicant_confirmed,
        expected_version,
    ):
        zone = source_timezone(timezone)
        if zone is None:
            raise ValueError("Use an IANA zone or the source's explicit UTC offset.")
        deadline = datetime.combine(
            date.fromisoformat(date_text), time.fromisoformat(time_text), zone
        )
        if deadline.utcoffset() != deadline.replace(fold=1).utcoffset():
            raise ValueError("This local time needs an explicit offset from the source.")
        # Preserve the source offset through serialization. Comparing instants across a
        # repeated hour must not use Python's same-ZoneInfo wall-clock comparison.
        deadline = datetime.fromisoformat(deadline.isoformat())
        return self.confirm_application_deadline(
            application_id,
            deadline,
            evidence_id,
            applicant_confirmed=applicant_confirmed,
            expected_version=expected_version,
            timezone_label=timezone,
        )

    def attach_document(
        self, application_id, document_id, *, expected_version=None, expected_document_version=None
    ):
        with self.records.transaction() as tx:
            self._attach_document(
                tx, application_id, document_id, expected_version, expected_document_version
            )
        return self.get_application(application_id)

    def _attach_document(
        self, tx, application_id, document_id, expected_version, expected_document_version=None
    ):
        app, state = self._editable(tx, application_id, expected_version)
        document = tx.get("document", UUID(str(document_id)), Document)
        if expected_document_version is not None and document.version != expected_document_version:
            raise WorkflowConflict("The document changed; reload it before attaching.")
        self.documents.verify(document)
        if document.document_id not in state.document_ids:
            state.document_ids.append(document.document_id)
            state.answers = []
            tx.save_preparation(state, app.version)

    def _confirm_facts(self, state, facts):
        """Apply the same fact/provenance conflict rules inside an existing transaction."""
        for fact in facts:
            if fact.document_id is not None and fact.document_id not in state.document_ids:
                raise ValueError("A fact's source document must be attached to this application.")
            existing = state.facts.get(fact.key)
            changed = existing and (
                existing.value != fact.value or existing.document_id != fact.document_id
            )
            if changed and not fact.replace_existing:
                state.conflicts[fact.key] = [
                    f"{existing.value} (source: {existing.document_id})",
                    f"{fact.value} (source: {fact.document_id})",
                ]
                for rid in list(state.confirmations):
                    if fact.key in state.confirmations[rid].fact_keys:
                        del state.confirmations[rid]
                continue
            state.facts[fact.key] = ConfirmedFact(
                key=fact.key,
                value=fact.value,
                version=existing.version + 1 if existing else 1,
                confirmed_at=self.clock(),
                document_id=fact.document_id,
            )
            state.conflicts.pop(fact.key, None)
            if changed:
                for rid in list(state.confirmations):
                    if fact.key in state.confirmations[rid].fact_keys:
                        del state.confirmations[rid]

    def confirm_applicant_facts(self, application_id, confirmations, *, expected_version=None):
        data = Confirmations.model_validate(
            confirmations.model_dump()
            if isinstance(confirmations, Confirmations)
            else confirmations
        )
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version)
            previous = state.model_dump(mode="json", exclude={"history"})
            self._confirm_facts(state, data.facts)
            requirements = {item.requirement_id for item in app.draft.requirements}
            for item in data.requirements:
                if item.requirement_id not in requirements:
                    raise ValueError("A confirmation refers to another application's requirement.")
                if not set(item.fact_keys) <= state.facts.keys():
                    raise ValueError("Requirement confirmation refers to unconfirmed facts.")
                if set(item.fact_keys) & state.conflicts.keys():
                    raise ValueError(
                        "Resolve conflicting facts before confirming their requirements."
                    )
                if not set(item.document_ids) <= set(state.document_ids):
                    raise ValueError("Requirement confirmation refers to unattached originals.")
                state.confirmations[str(item.requirement_id)] = item
            state.history.append(
                {
                    "kind": "confirmation",
                    "actor": self.actor,
                    "at": self.clock().isoformat(),
                    "previous": previous,
                }
            )
            state.answers = []
            tx.save_preparation(state, app.version)
            return state

    def prepare_administrative_answers(self, application_id, *, expected_version=None):
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version)
            if state.conflicts:
                raise WorkflowConflict("Resolve conflicting facts before preparing answers.")
            state.answers = [
                AdministrativeAnswer(
                    field=key, value=fact.value, fact_key=key, fact_version=fact.version
                )
                for key, fact in sorted(state.facts.items())
                if key in ADMINISTRATIVE_FIELDS
            ]
            tx.save_preparation(state, app.version)
            return state.answers

    def refresh_requirements(self, application_id, *, expected_version=None):
        before = self.get_application(application_id)
        if expected_version is not None and before.version != expected_version:
            raise WorkflowConflict("The application changed before refresh.")
        return self._refresh_requirements(before)

    @staticmethod
    def _evidence_signature(evidence):
        return (str(evidence.url), evidence.excerpt, evidence.applicable_scope, evidence.mode)

    def _refresh_requirements(
        self, before, *, allow_paused=False, action_callback=None, research_guard=None
    ):
        application_id = before.application_id
        with self.records.transaction(write=False) as tx:
            self._editable(tx, application_id, before.version, allow_paused=allow_paused)
        attempted_at = self.clock()
        # Network/parse outside the write transaction; recheck pause/version before applying.
        try:
            refreshed = self._inspect_programme_draft(
                str(before.draft.target.candidate_url),
                before.draft.target.intake,
                refresh=True,
                **({"guard": research_guard} if research_guard is not None else {}),
            )
        except Exception as error:
            from study_abroad.application.errors import SourceIntakeMismatch
            from study_abroad.application.programme_inspection import ResearchFailure

            code = (
                error.code
                if isinstance(error, ResearchFailure)
                else "source_intake_mismatch"
                if isinstance(error, SourceIntakeMismatch)
                else "source_unavailable"
            )
            self._refresh_failure(
                before,
                attempted_at,
                code,
                allow_paused=allow_paused,
                action_callback=action_callback,
            )
            raise
        if before.draft.application_kind != refreshed.application_kind or award_identity(
            before.draft
        ) != award_identity(refreshed):
            self._refresh_failure(
                before,
                attempted_at,
                "target_kind_mismatch",
                proposed=refreshed,
                allow_paused=allow_paused,
                action_callback=action_callback,
            )
            raise WorkflowConflict("Refresh must preserve the admission or scholarship target.")
        if any(
            normalized(getattr(before.draft.target, k)) != normalized(getattr(refreshed.target, k))
            for k in IDENTITY_FIELDS
        ):
            self._refresh_failure(
                before,
                attempted_at,
                "target_scope_mismatch",
                proposed=refreshed,
                allow_paused=allow_paused,
                action_callback=action_callback,
            )
            raise WorkflowConflict(
                "A different destination needs a separate application or an "
                "explicit provisional target correction."
            )
        with self.records.transaction() as tx:
            app, state = self._editable(
                tx, application_id, before.version, allow_paused=allow_paused
            )
            unchanged_draft = app.draft.model_dump(exclude={"draft_id", "created_at"}) == (
                refreshed.model_dump(exclude={"draft_id", "created_at"})
            )
            audit_fields = {"history", "last_refresh_attempt_at", "last_refresh_succeeded_at"}
            previous_preparation = state.model_dump(exclude=audit_fields)

            def signature(requirement, draft):
                evidence = {e.evidence_id: e for e in draft.evidence}
                return (
                    requirement_signature(requirement),
                    tuple(
                        sorted(
                            self._evidence_signature(evidence[eid])
                            for eid in requirement.evidence_ids
                        )
                    ),
                )

            old_rules = {}
            for requirement in app.draft.requirements:
                old_rules.setdefault(signature(requirement, app.draft), []).append(requirement)
            new_rules = {}
            for requirement in refreshed.requirements:
                new_rules.setdefault(signature(requirement, refreshed), []).append(requirement)
            confirmations = {}
            affected = []
            unchanged_old_ids = set()
            for rule in refreshed.requirements:
                key = signature(rule, refreshed)
                old_matches = old_rules.get(key, [])
                # Duplicate descriptions/support are ambiguous: require a fresh confirmation.
                if len(old_matches) == 1 and len(new_rules[key]) == 1:
                    old_rule = old_matches[0]
                    unchanged_old_ids.add(old_rule.requirement_id)
                    old_confirmation = state.confirmations.get(str(old_rule.requirement_id))
                    if old_confirmation:
                        confirmations[str(rule.requirement_id)] = old_confirmation.model_copy(
                            update={"requirement_id": rule.requirement_id}, deep=True
                        )
                else:
                    affected.append(str(rule.requirement_id))
            state.confirmations = confirmations
            # These answers depend on confirmed fact versions, not requirement IDs.
            # Changed/removed rules therefore do not discard unrelated administrative work.
            if state.deadline_evidence_id:
                old_evidence = next(
                    (e for e in app.draft.evidence if e.evidence_id == state.deadline_evidence_id),
                    None,
                )
                matches = [
                    e
                    for e in refreshed.evidence
                    if old_evidence
                    and self._evidence_signature(e) == self._evidence_signature(old_evidence)
                ]
                if len(matches) == 1:
                    state.deadline_evidence_id = matches[0].evidence_id
                else:
                    state.deadline_needs_review = True
            state.history.append(
                {
                    "kind": "requirements_refresh",
                    "actor": self.actor,
                    "at": self.clock().isoformat(),
                    "previous_draft": app.draft.model_dump(mode="json"),
                    "new_draft": refreshed.model_dump(mode="json"),
                    "affected_requirement_ids": affected,
                    "removed_or_changed_requirement_ids": [
                        str(r.requirement_id)
                        for r in app.draft.requirements
                        if r.requirement_id not in unchanged_old_ids
                    ],
                    "preserved_confirmation_count": len(confirmations),
                }
            )
            state.last_refresh_attempt_at = attempted_at
            state.last_refresh_succeeded_at = self.clock()
            state.refresh_error = None
            refreshed.draft_id = app.draft.draft_id
            refreshed.created_at = app.draft.created_at
            if unchanged_draft and previous_preparation == state.model_dump(exclude=audit_fields):
                # Pure check/audit metadata does not invalidate an identical review package.
                tx.put("preparation", app.application_id, state, app.application_id)
            else:
                tx.save_preparation(state, app.version, refreshed)
            if action_callback:
                action_callback(tx)
        return self.get_application(application_id)

    def _refresh_failure(
        self, before, attempted_at, code, *, proposed=None, allow_paused=False, action_callback=None
    ):
        with self.records.transaction() as tx:
            app, state = self._editable(
                tx, before.application_id, before.version, allow_paused=allow_paused
            )
            state.last_refresh_attempt_at = attempted_at
            state.refresh_error = f"{code}: current source applicability is unverified."
            state.history.append(
                {
                    "kind": "requirements_refresh_failed",
                    "actor": self.actor,
                    "at": self.clock().isoformat(),
                    "code": code,
                    "previous_draft": app.draft.model_dump(mode="json"),
                    "proposed_draft": proposed.model_dump(mode="json") if proposed else None,
                }
            )
            tx.save_preparation(state, app.version)
            if action_callback:
                action_callback(tx, code)

    def _original_integrity(self, tx, document_id, integrity):
        if document_id not in integrity:
            document = tx.maybe("document", document_id, Document)
            problem = None
            if document is None:
                problem = "The registered document is missing or unreadable."
            else:
                try:
                    self.documents.verify(document)
                except ValueError as exc:
                    problem = str(exc)
            integrity[document_id] = (document, problem)
        return integrity[document_id]

    def _requirement_blockers(self, tx, app, state, requirement, integrity):
        evidence = []
        fulfilment = []
        if any(
            value and normalized(value) not in normalized(requirement.applicable_scope)
            for value in (app.draft.target.programme, app.draft.target.intake)
        ):
            evidence.append(
                f"Requirement scope does not establish this programme/intake: {requirement.text}"
            )
        if requirement.evidence_state != EvidenceState.SUPPORTED:
            evidence.append(f"Requirement evidence needs review: {requirement.text}")
            return evidence, fulfilment

        confirmation = state.confirmations.get(str(requirement.requirement_id))
        if not confirmation:
            fulfilment.append(f"Applicant fulfilment is unconfirmed: {requirement.text}")
        if requirement.fulfilment in {"unassessed", "human"}:
            fulfilment.append(
                f"Requirement needs source review or human action: {requirement.text}"
            )
        elif confirmation and requirement.fulfilment == "fact" and not confirmation.fact_keys:
            fulfilment.append(f"Required confirmed facts are missing: {requirement.text}")
        elif confirmation and requirement.fulfilment == "document":
            originals = (
                self._original_integrity(tx, did, integrity) for did in confirmation.document_ids
            )
            if not any(
                document is not None and document.kind == requirement.document_kind and not problem
                for document, problem in originals
            ):
                fulfilment.append(f"Required original is missing: {requirement.text}")
        return evidence, fulfilment

    def _readiness(self, tx, app, state, requirement_blockers=None, *, integrity=None):
        integrity = integrity if integrity is not None else {}
        blockers = []
        if state.lifecycle.applicant_reported_at or state.lifecycle.institution_receipt:
            blockers.append("Submission is already recorded; no new dispatch is authorized.")
        if state.lifecycle.submission_unknown_at:
            blockers.append("Reconcile the uncertain submission before any retry.")
        unknowns = [
            *app.draft.source_gaps,
            "No verified live submission route is configured.",
        ]
        if state.paused:
            blockers.append("Application preparation is paused; explicitly resume it to continue.")
        if state.refresh_error:
            blockers.append(f"Source refresh failed: {state.refresh_error}")
        if self._blocking_target_choices(tx, app):
            blockers.append("A consequential target choice is unresolved; select its resolution.")
        if state.deadline_needs_review:
            blockers.append("The deadline source changed; confirm its date and time zone again.")
        if state.deadline and state.deadline <= self.clock():
            blockers.append(
                "The confirmed application deadline has passed; check the official route."
            )
        if state.deadline is None:
            unknowns.append("No exact application deadline/time zone has been confirmed.")
        if not app.draft.target.has_core_identity:
            blockers.append("Consequential target identity or intake is missing.")
        if app.draft.preparation_state == "needs_target_clarification":
            blockers.append("The programme or route identity still needs explicit clarification.")
        if app.draft.application_kind == "scholarship":
            selected = next(
                s
                for s in app.draft.scholarships
                if s.scholarship_id == app.draft.scholarship_target_id
            )
            if selected.application_url is None:
                blockers.append("The selected scholarship's application destination is unknown.")
            if selected.consideration_state == "not_applicable":
                blockers.append("The selected scholarship is not applicable to this application.")
            elif selected.consideration_state != "applicable":
                blockers.append(
                    "The selected scholarship's applicability is unassessed or needs review."
                )
            if selected.evidence_state != EvidenceState.SUPPORTED:
                blockers.append("The selected scholarship's terms are not supported.")
        if not app.draft.requirements_complete:
            blockers.append(
                "The source checklist is partial; completeness has not been established."
            )
        if not app.draft.requirements:
            blockers.append("No sourced requirements have been established.")
        if requirement_blockers is None:
            requirement_blockers = []
            for requirement in app.draft.requirements:
                evidence, fulfilment = self._requirement_blockers(
                    tx, app, state, requirement, integrity
                )
                requirement_blockers.extend(evidence + fulfilment)
        blockers.extend(requirement_blockers)
        if self._sources_stale(app.draft):
            blockers.append("Source checks are stale or future-dated; refresh the requirements.")
        if state.conflicts:
            blockers.append("Conflicting applicant facts require resolution.")
        for document_id in state.document_ids:
            _, problem = self._original_integrity(tx, document_id, integrity)
            if problem:
                blockers.append(problem)
        if not app.draft.fees:
            unknowns.append("Fees and other costs are unknown.")
        for fee in app.draft.fees:
            if fee.evidence_state != EvidenceState.SUPPORTED or fee.money.amount is None:
                unknowns.append(f"Fee needs review: {fee.description}")
        if (
            any(fact.key in ADMINISTRATIVE_FIELDS for fact in state.facts.values())
            and not state.answers
        ):
            blockers.append("Prepare administrative answers from the current confirmed facts.")
        return Readiness(
            application_id=app.application_id,
            application_version=app.version,
            ready_for_review=not blockers,
            blockers=list(dict.fromkeys(blockers)),
            unknowns=unknowns,
            verification="applicant_confirmed" if state.confirmations else "unassessed",
        )

    def check_application_readiness(self, application_id):
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            return self._readiness(tx, app, tx.preparation(app.application_id))

    def prepare_submission_review(self, application_id, *, deadline=None):
        with self.records.transaction() as tx:
            app = tx.application(UUID(str(application_id)))
            state = tx.preparation(app.application_id)
            if state.paused:
                raise WorkflowConflict(
                    "This application is paused; resume it before preparing a review."
                )
            readiness = self._readiness(tx, app, state)
            fixture = bool(app.draft.evidence) and all(
                e.mode == SourceMode.FIXTURE for e in app.draft.evidence
            )
            destination = str(app.draft.target.candidate_url)
            if app.draft.application_kind == "scholarship":
                selected = next(
                    s
                    for s in app.draft.scholarships
                    if s.scholarship_id == app.draft.scholarship_target_id
                )
                destination = (
                    str(selected.application_url)
                    if selected.application_url
                    else "Unknown scholarship application destination"
                )
            package = ReviewPackage(
                package_version=app.version,
                application_id=app.application_id,
                application_version=app.version,
                created_at=self.clock(),
                destination=destination,
                route="fixture" if fixture else "human_handoff",
                draft=app.draft,
                documents=[tx.get("document", did, Document) for did in state.document_ids],
                facts=list(state.facts.values()),
                answers=state.answers,
                readiness=readiness,
                human_steps=HUMAN_STEPS,
                deadline=deadline or state.deadline,
            )
            package.digest = package_digest(package)
            tx.put("package", package.package_id, package, app.application_id)
            return package

    def _checked_package(self, tx, package_id):
        package = tx.get("package", UUID(str(package_id)), ReviewPackage)
        if package.digest != package_digest(package):
            raise WorkflowConflict("The review package failed its integrity check.")
        app = tx.application(package.application_id)
        if app.version != package.application_version:
            raise WorkflowConflict("The application changed; review a new package.")
        readiness = self._readiness(tx, app, tx.preparation(app.application_id))
        if not readiness.ready_for_review:
            raise WorkflowConflict(
                "Resolve current readiness blockers before final approval or dispatch."
            )
        if package.deadline and package.deadline <= self.clock():
            raise WorkflowConflict("The package deadline has passed.")
        return package

    def approve_submission(self, package_id, package_version):
        if type(package_version) is not int or package_version < 1:
            raise ValueError("Approval needs an explicit positive integer package version.")
        with self.records.transaction() as tx:
            package = self._checked_package(tx, package_id)
            if package.package_version != package_version:
                raise WorkflowConflict("Approval must identify the exact reviewed package version.")
            now = self.clock()
            expiry = (
                min(now + timedelta(hours=24), package.deadline)
                if package.deadline
                else now + timedelta(hours=24)
            )
            approval = Approval(
                package_id=package.package_id,
                package_version=package.package_version,
                package_digest=package.digest,
                application_version=package.application_version,
                actor=self.actor,
                created_at=now,
                expires_at=expiry,
            )
            tx.put("approval", approval.approval_id, approval, package.application_id)
            return approval

    def revoke_submission_approval(self, approval_id):
        with self.records.transaction() as tx:
            approval = tx.get("approval", UUID(str(approval_id)), Approval)
            if approval.actor != self.actor or approval.consumed_at:
                raise WorkflowConflict(
                    "Approval cannot be revoked by this actor or after dispatch."
                )
            approval.revoked_at = self.clock()
            package = tx.get("package", approval.package_id, ReviewPackage)
            tx.put("approval", approval.approval_id, approval, package.application_id)

    def submit_application(self, package_id, approval_id):
        with self.records.transaction() as tx:
            package = tx.get("package", UUID(str(package_id)), ReviewPackage)
            if package.digest != package_digest(package):
                raise WorkflowConflict("The review package failed its integrity check.")
            attempts = tx.list("submission", Submission, package.application_id)
            existing = next((a for a in attempts if a.package_id == package.package_id), None)
            if existing:
                if existing.approval_id != UUID(str(approval_id)):
                    raise WorkflowConflict("Replay must identify the original approval.")
                original_approval = tx.get("approval", existing.approval_id, Approval)
                if original_approval.actor != self.actor:
                    raise WorkflowConflict("This approval belongs to another applicant.")
                return existing
            # Freshness, deadline and current readiness govern a new dispatch,
            # never a read of the durable result of an earlier dispatch.
            approval = tx.get("approval", UUID(str(approval_id)), Approval)
            if approval.expires_at <= self.clock():
                raise WorkflowConflict("Approval expired or its deadline has passed.")
            package = self._checked_package(tx, package_id)
            if any(
                a.state in {"dispatching", "outcome_unknown", "simulated_success"} for a in attempts
            ):
                raise WorkflowConflict("Reconcile the previous outcome before any new submission.")
            approval = tx.get("approval", UUID(str(approval_id)), Approval)
            now = self.clock()
            if (
                approval.package_id != package.package_id
                or approval.package_version != package.package_version
                or approval.package_digest != package.digest
                or approval.application_version != package.application_version
                or approval.actor != self.actor
                or approval.expires_at <= now
                or approval.created_at > now
                or approval.consumed_at
                or approval.revoked_at
            ):
                raise WorkflowConflict(
                    "Approval is expired, revoked, consumed or does not match this package."
                )
            if package.route != "fixture" or getattr(self.submissions, "mode", None) != "fixture":
                raise WorkflowConflict(
                    "No verified live route is configured; create a human handoff."
                )
            if any(document.mode != "fixture" for document in package.documents):
                raise WorkflowConflict("Simulated submission requires synthetic fixture originals.")
            approval.consumed_at = now
            submission = Submission(
                attempt=max((a.attempt for a in attempts), default=0) + 1,
                application_id=package.application_id,
                package_id=package.package_id,
                application_version=package.application_version,
                approval_id=approval.approval_id,
                created_at=now,
                state="dispatching",
                detail="Durable intent recorded; outcome not yet known.",
            )
            tx.put("approval", approval.approval_id, approval, package.application_id)
            tx.put("submission", submission.submission_id, submission, package.application_id)
        # Adapter runs after commit, outside all database transactions. A crash
        # leaves dispatching visible as unknown and cannot cause blind retry.
        try:
            state, receipt, detail = self.submissions.submit(package, submission.submission_id)
            if state not in {"simulated_success", "failed", "human_handoff"}:
                raise ValueError("Adapter returned an unsupported result.")
            if state == "simulated_success" and not receipt:
                raise ValueError("A simulated success needs its fixture receipt.")
            result = Submission.model_validate(
                {
                    **submission.model_dump(),
                    "state": state,
                    "receipt": receipt,
                    "detail": detail,
                }
            )
        except Exception as error:
            report_unexpected("submission_adapter", error)
            result = Submission.model_validate(
                {
                    **submission.model_dump(),
                    "state": "outcome_unknown",
                    "receipt": None,
                    "detail": (
                        "Outcome unknown; reconcile before retrying. "
                        "No live submission is established."
                    ),
                }
            )
        with self.records.transaction() as tx:
            tx.put("submission", result.submission_id, result, result.application_id)
        return result

    def create_submission_handoff(self, application_id):
        package = self.prepare_submission_review(application_id)
        return SubmissionHandoff(
            application_id=package.application_id,
            destination=package.destination,
            documents=package.documents,
            answers=package.answers,
            steps=[
                *package.readiness.blockers,
                *HUMAN_STEPS,
                "Open the official destination and check its current intake and route.",
                "Review the named originals and answers, then complete any applicant-owned action.",
            ],
            return_instructions=(
                "Return the institution's receipt or independently verifiable status. "
                "A reported completion is not verified submission."
            ),
        )

    def get_submission_status(self, application_id):
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            submissions = sorted(
                tx.list("submission", Submission, app.application_id),
                key=lambda a: a.attempt,
            )
            state = submissions[-1].state if submissions else "not_submitted"
            if state == "dispatching":
                state = "outcome_unknown"
            lifecycle = tx.preparation(app.application_id).lifecycle
            if lifecycle.institution_receipt:
                state = "institution_acknowledged"
            elif lifecycle.applicant_reported_at:
                state = "applicant_reported"
            elif lifecycle.submission_unknown_at:
                state = "outcome_unknown"
            return SubmissionStatus(
                application_id=app.application_id, submissions=submissions, state=state
            )
