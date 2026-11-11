"""Public operations for the six workflows, composed from explicit local adapters.

These are shared application operations, not an HTTP authentication boundary or
an autonomous agent. Applicant confirmations and approvals must come through a
trusted client. No operation invokes a cloud model or a live submission route.
"""

import hashlib
import json
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

from study_abroad.application import preparation
from study_abroad.application.errors import ApplicationStorageError, WorkflowConflict
from study_abroad.domain.models import EvidenceState, SourceMode
from study_abroad.domain.workflow import (
    AdministrativeAnswer,
    Approval,
    Confirmations,
    ConfirmedFact,
    Document,
    Opportunity,
    Readiness,
    ReviewPackage,
    Submission,
    SubmissionHandoff,
    SubmissionStatus,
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


def package_digest(package: ReviewPackage) -> str:
    content = package.model_dump(mode="json", exclude={"digest"})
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

    def inspect_programme(self, source_url, intake=None):
        return preparation.inspect_programme(source_url, intake, source_adapter=self.source_adapter)

    def preview_preparation(self, input_data):
        return preparation.preview_preparation(input_data)

    def save_application(self, draft):
        return preparation.save_application(draft, repository=self.applications)

    def get_application(self, application_id):
        return preparation.get_application(application_id, repository=self.applications)

    def list_applications(self):
        return preparation.list_applications(repository=self.applications)

    def get_application_status(self, application_id):
        # Load preparation and readiness in one read transaction so an intervening
        # edit cannot pair old version metadata with newer blockers.
        with self.records.transaction(write=False) as tx:
            app = tx.application(UUID(str(application_id)))
            status = preparation.build_application_status(app)
            readiness = self._readiness(tx, app, tx.preparation(app.application_id))
        status.blockers = list(dict.fromkeys([*status.blockers, *readiness.blockers]))
        status.unknowns = list(dict.fromkeys([*status.unknowns, *readiness.unknowns]))
        return status

    def register_document(self, path: Path, *, kind: str, mode: str = "local") -> Document:
        """Register an explicitly selected original without parsing or cloud processing."""
        # Resolve earlier uncertain registrations before creating another copy.
        for pending in self.documents.registrations_to_recover():
            with self.records.transaction(write=False) as tx:
                saved = tx.maybe("document", pending.document_id, Document)
            if saved is None:
                self.documents.discard(pending)
            elif saved != pending:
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

    def _editable(self, tx, application_id, expected_version):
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
        return application, tx.preparation(application.application_id)

    def attach_document(self, application_id, document_id, *, expected_version=None):
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version)
            document = tx.get("document", UUID(str(document_id)), Document)
            self.documents.verify(document)
            if document.document_id not in state.document_ids:
                state.document_ids.append(document.document_id)
                state.answers = []
                tx.save_preparation(state, app.version)
        return self.get_application(application_id)

    def confirm_applicant_facts(self, application_id, confirmations, *, expected_version=None):
        data = Confirmations.model_validate(
            confirmations.model_dump()
            if isinstance(confirmations, Confirmations)
            else confirmations
        )
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, expected_version)
            previous = state.model_dump(mode="json", exclude={"history"})
            for fact in data.facts:
                if fact.document_id is not None and fact.document_id not in state.document_ids:
                    raise ValueError(
                        "A fact's source document must be attached to this application."
                    )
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
                if existing and (
                    existing.value != fact.value or existing.document_id != fact.document_id
                ):
                    for rid in list(state.confirmations):
                        if fact.key in state.confirmations[rid].fact_keys:
                            del state.confirmations[rid]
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
            state.history.append({"kind": "confirmation", "previous": previous})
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
        # Fetch/parse outside the transaction; apply only to the version fetched.
        refreshed = self.inspect_programme(
            str(before.draft.target.candidate_url), before.draft.target.intake
        )
        identity = ("institution", "programme", "qualification", "intake", "campus", "study_mode")
        if (
            before.draft.application_kind != refreshed.application_kind
            or before.draft.scholarship_target_id != refreshed.scholarship_target_id
        ):
            raise WorkflowConflict("Refresh must preserve the admission or scholarship target.")
        if any(getattr(before.draft.target, k) != getattr(refreshed.target, k) for k in identity):
            raise WorkflowConflict("A different destination needs a separate application.")
        with self.records.transaction() as tx:
            app, state = self._editable(tx, application_id, before.version)
            # Compare aware datetime values, not different textual UTC offsets.
            old = app.draft.model_dump(exclude={"created_at", "draft_id"})
            new = refreshed.model_dump(exclude={"created_at", "draft_id"})
            if old != new:
                state.history.append(
                    {
                        "kind": "requirements_refresh",
                        "previous_draft": app.draft.model_dump(mode="json"),
                    }
                )
                state.confirmations = {}
                state.answers = []
                refreshed.draft_id = app.draft.draft_id
                refreshed.created_at = app.draft.created_at
                tx.save_preparation(state, app.version, refreshed)
        return self.get_application(application_id)

    def _readiness(self, tx, app, state):
        blockers = []
        unknowns = ["No verified live submission route is configured."]
        if not app.draft.target.has_core_identity:
            blockers.append("Consequential target identity or intake is missing.")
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
        for requirement in app.draft.requirements:
            if requirement.evidence_state != EvidenceState.SUPPORTED:
                blockers.append(f"Requirement evidence needs review: {requirement.text}")
            if str(requirement.requirement_id) not in state.confirmations:
                blockers.append(f"Applicant fulfilment is unconfirmed: {requirement.text}")
            confirmation = state.confirmations.get(str(requirement.requirement_id))
            if requirement.fulfilment in {"unassessed", "human"}:
                blockers.append(
                    f"Requirement needs source review or human action: {requirement.text}"
                )
            elif confirmation and requirement.fulfilment == "fact" and not confirmation.fact_keys:
                blockers.append(f"Required confirmed facts are missing: {requirement.text}")
            elif confirmation and requirement.fulfilment == "document":
                documents = [tx.get("document", did, Document) for did in confirmation.document_ids]
                if not any(doc.kind == requirement.document_kind for doc in documents):
                    blockers.append(f"Required original is missing: {requirement.text}")
        now = self.clock()
        if any(
            e.checked_at > now or now - e.checked_at > timedelta(days=7) for e in app.draft.evidence
        ):
            blockers.append("Source checks are stale or future-dated; refresh the requirements.")
        if state.conflicts:
            blockers.append("Conflicting applicant facts require resolution.")
        for document_id in state.document_ids:
            document = tx.get("document", document_id, Document)
            try:
                self.documents.verify(document)
            except ValueError as exc:
                blockers.append(str(exc))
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
                deadline=deadline,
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
        except Exception:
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
            return SubmissionStatus(
                application_id=app.application_id, submissions=submissions, state=state
            )
