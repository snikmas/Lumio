"""Per-application progress for Home and replay-safe edits from the application plan."""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application, DomainModel
from study_abroad.domain.portal_pilot import PortalPreparation
from study_abroad.domain.workflow import (
    ApplicationJourneyStatus,
    AwardPhase,
    InterimEvent,
    InterimKind,
    JourneySubmission,
    PreparationRecord,
    RecordedLifecycleText,
    Submission,
)
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.workflow import DocumentIntegrity, WorkflowService


class LifecycleAction(DomainModel):
    application_id: UUID
    operation: str = "application_lifecycle"
    fingerprint: str
    result: JsonObject


def next_follow_up(state: PreparationRecord) -> date | None:
    lifecycle = state.lifecycle
    dates = [
        event.follow_up_at
        for event in lifecycle.interim_events
        if event.follow_up_at and not event.followed_up_at
    ]
    if lifecycle.follow_up_at:
        dates.append(lifecycle.follow_up_at)
    return min(dates, default=None)


def journey_status(
    tx: WorkflowTransaction,
    app: Application,
    state: PreparationRecord,
    *,
    unresolved_target: bool,
    ready_for_review: bool,
    submissions: list[Submission] | None = None,
) -> ApplicationJourneyStatus:
    lifecycle = state.lifecycle
    submission = None
    if lifecycle.submission_unknown_at:
        submission = JourneySubmission(
            state="outcome_unknown",
            provenance="applicant_report",
            receipt=lifecycle.institution_receipt.text if lifecycle.institution_receipt else None,
            recorded_at=lifecycle.submission_unknown_at,
        )
    elif lifecycle.institution_receipt:
        submission = JourneySubmission(
            state="institution_acknowledged",
            provenance="institution_receipt_entered_by_applicant",
            receipt=lifecycle.institution_receipt.text,
            recorded_at=lifecycle.institution_receipt.recorded_at,
        )
    elif lifecycle.applicant_reported_at:
        submission = JourneySubmission(
            state="applicant_reported",
            provenance="applicant_report",
            recorded_at=lifecycle.applicant_reported_at,
        )
    else:
        fixture = max(
            submissions
            if submissions is not None
            else tx.list("submission", Submission, app.application_id),
            key=lambda attempt: attempt.attempt,
            default=None,
        )
        if fixture:
            submission = JourneySubmission(
                state="outcome_unknown" if fixture.state == "dispatching" else fixture.state,
                provenance="fixture",
                receipt=fixture.receipt,
                recorded_at=fixture.created_at,
            )

    stage: Literal["choose", "prepare", "submit", "waiting", "result"]
    if lifecycle.submission_unknown_at:
        stage = "waiting"
    elif lifecycle.result:
        stage = "result"
    elif (
        lifecycle.institution_receipt
        or lifecycle.applicant_reported_at
        or lifecycle.submission_unknown_at
    ):
        stage = "waiting"
    elif unresolved_target:
        stage = "choose"
    else:
        stage = "submit" if ready_for_review else "prepare"

    return ApplicationJourneyStatus(
        stage=stage,
        closed=state.archived or stage == "result",
        applicant_reported=lifecycle.applicant_reported_at is not None,
        submission=submission,
        interim_events=lifecycle.interim_events,
        general_follow_up_at=lifecycle.follow_up_at,
        follow_up_at=next_follow_up(state),
        result=lifecycle.result,
        document_request=lifecycle.document_request,
        award_phase=lifecycle.award_phase,
        award_phase_recorded_at=lifecycle.award_phase_recorded_at,
    )


def application_journey(
    service: WorkflowService,
    tx: WorkflowTransaction,
    app: Application,
    state: PreparationRecord | None = None,
    *,
    integrity: DocumentIntegrity | None = None,
    submissions: list[Submission] | None = None,
) -> JsonObject:
    integrity = integrity if integrity is not None else {}
    state = state if state is not None else tx.preparation(app.application_id)
    lifecycle = state.lifecycle
    unresolved_target = (
        not app.draft.target.has_core_identity
        or app.draft.preparation_state == "needs_target_clarification"
        or bool(service._blocking_target_choices(tx, app))
    )
    requirements = []
    tasks = []
    requirement_blockers = []
    for requirement in app.draft.requirements:
        evidence_blockers, fulfilment_blockers = service._requirement_blockers(
            tx, app, state, requirement, integrity
        )
        blockers = evidence_blockers + fulfilment_blockers
        requirement_blockers.extend(blockers)
        row = {
            "requirement_id": str(requirement.requirement_id),
            "text": requirement.text,
            "complete": not blockers,
        }
        requirements.append(row)
        if (
            not evidence_blockers
            and fulfilment_blockers
            and requirement.fulfilment in {"fact", "document"}
        ):
            tasks.append(
                {
                    "kind": "requirement",
                    "requirement_id": row["requirement_id"],
                    "text": row["text"],
                }
            )

    ready_for_review = (
        not unresolved_target
        and not (
            lifecycle.result or lifecycle.institution_receipt or lifecycle.applicant_reported_at
        )
        and service._readiness(
            tx, app, state, requirement_blockers, integrity=integrity
        ).ready_for_review
    )
    progress = journey_status(
        tx,
        app,
        state,
        unresolved_target=unresolved_target,
        ready_for_review=ready_for_review,
        submissions=submissions,
    )
    stage = progress.stage
    if stage != "prepare" or state.paused or service._sources_stale(app.draft):
        tasks = []
    if stage == "waiting" and progress.follow_up_at:
        if progress.follow_up_at <= service.clock().astimezone().date():
            tasks = [
                {
                    "kind": "follow_up",
                    "requirement_id": None,
                    "text": "Follow up with the institution",
                }
            ]
    if stage == "submit" and (
        not progress.submission or progress.submission.state in {"failed", "human_handoff"}
    ):
        tasks = [
            {
                "kind": "submission_review",
                "requirement_id": None,
                "text": "Review the application before submitting",
            }
        ]
    if lifecycle.submission_unknown_at:
        tasks = [
            {
                "kind": "submission_review",
                "requirement_id": None,
                "text": "Reconcile the uncertain portal submission before retrying",
            }
        ]
    if stage == "waiting" and lifecycle.document_request and not lifecycle.submission_unknown_at:
        tasks.insert(
            0,
            {
                "kind": "document_request",
                "requirement_id": None,
                "text": lifecycle.document_request.text,
            },
        )
    if progress.closed:
        tasks = []

    scholarship_name = next(
        (
            award.name
            for award in app.draft.scholarships
            if award.scholarship_id == app.draft.scholarship_target_id
        ),
        None,
    )
    return {
        "application_id": str(app.application_id),
        "version": app.version,
        "target": app.draft.target.model_dump(mode="json"),
        "application_kind": app.draft.application_kind,
        "scholarship_name": scholarship_name,
        **progress.model_dump(mode="json"),
        "requirements": requirements,
        "tasks": tasks,
    }


def update_lifecycle(
    service: WorkflowService,
    identifier: UUID,
    action_id: str,
    expected_version: int,
    operation: str,
    value: str | bool | date | None,
    fingerprint: str,
    *,
    event_follow_up: date | None = None,
) -> JsonObject:
    key = f"application-lifecycle:{action_id}"
    with service.records.transaction() as tx:
        saved = tx.saved_action(key, LifecycleAction)
        if saved:
            if saved.application_id != identifier or saved.fingerprint != fingerprint:
                raise ChatError("action_conflict", "Action ID belongs to another request.")
            return saved.result

        app = tx.application(identifier)
        state = tx.preparation(identifier)
        if app.version != expected_version or state.archived:
            raise ChatError("application_conflict", "Reload the application before editing.")
        lifecycle = state.lifecycle
        before = lifecycle.model_dump()
        now = service.clock()
        if operation == "applicant_reported":
            if (
                not value
                and lifecycle.applicant_reported_at
                and tx.maybe("portal_preparation", identifier, PortalPreparation)
            ):
                raise ChatError(
                    "application_conflict",
                    "A recorded portal submission cannot be cleared to permit a retry.",
                )
            lifecycle.applicant_reported_at = (
                (lifecycle.applicant_reported_at or now) if value else None
            )
        elif operation == "institution_acknowledged":
            value = TypeAdapter(str | None).validate_python(value)
            if (
                not value
                and lifecycle.institution_receipt
                and tx.maybe("portal_preparation", identifier, PortalPreparation)
            ):
                lifecycle.applicant_reported_at = (
                    lifecycle.applicant_reported_at or lifecycle.institution_receipt.recorded_at
                )
            if lifecycle.institution_receipt is None or lifecycle.institution_receipt.text != value:
                lifecycle.institution_receipt = (
                    RecordedLifecycleText(text=value, recorded_at=now) if value else None
                )
        elif operation == "award_phase":
            value = TypeAdapter(AwardPhase).validate_python(value)
            if app.draft.application_kind != "scholarship" or value not in {
                "unknown",
                "inactive",
                "applying",
                "accepting",
                "holding",
            }:
                raise ChatError("application_conflict", "Select a valid scholarship phase.")
            lifecycle.award_phase = value
            lifecycle.award_phase_recorded_at = now
        elif operation in {"interview", "waitlist", "conditional_offer"}:
            if lifecycle.result or not (
                lifecycle.applicant_reported_at or lifecycle.institution_receipt
            ):
                raise ChatError(
                    "application_conflict", "Record submission on an open application first."
                )
            lifecycle.interim_events.append(
                InterimEvent(
                    event_id=UUID(action_id),
                    kind=TypeAdapter(InterimKind).validate_python(operation),
                    note=TypeAdapter(str | None).validate_python(value),
                    recorded_at=now,
                    follow_up_at=event_follow_up,
                )
            )
        elif operation == "complete_event_follow_up":
            event = next(
                (event for event in lifecycle.interim_events if str(event.event_id) == value),
                None,
            )
            if lifecycle.result or not event or not event.follow_up_at or event.followed_up_at:
                raise ChatError("application_conflict", "No open follow-up for this event.")
            event.followed_up_at = now
        elif operation == "document_request":
            text = TypeAdapter(str | None).validate_python(value)
            if text and (
                lifecycle.result
                or not (lifecycle.applicant_reported_at or lifecycle.institution_receipt)
            ):
                raise ChatError(
                    "application_conflict", "Record submission before adding a document request."
                )
            if lifecycle.document_request is None or lifecycle.document_request.text != text:
                lifecycle.document_request = (
                    RecordedLifecycleText(text=text, recorded_at=now) if text else None
                )
        elif operation == "follow_up":
            if value and not (lifecycle.applicant_reported_at or lifecycle.institution_receipt):
                raise ChatError(
                    "application_conflict",
                    "Record submission before planning a follow-up.",
                )
            lifecycle.follow_up_at = TypeAdapter(date | None).validate_python(value)
        elif operation == "result" and (lifecycle.result is None or lifecycle.result.text != value):
            text = TypeAdapter(str | None).validate_python(value)
            lifecycle.result = RecordedLifecycleText(text=text, recorded_at=now) if text else None

        if before != lifecycle.model_dump():
            tx.save_preparation(state, app.version)
            app = tx.application(identifier)
        row = application_journey(service, tx, app, state)
        tx.put_saved_action(
            key,
            LifecycleAction(application_id=identifier, fingerprint=fingerprint, result=row),
        )
        return row
