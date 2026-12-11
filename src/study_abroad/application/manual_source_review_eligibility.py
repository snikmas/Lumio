"""Availability policy shared by research projections and source-review saves."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application.preparation_workflows import PreparationWorkflow
from study_abroad.domain.models import Application
from study_abroad.domain.workflow import Submission
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application.research_jobs import ResearchJob


SOURCE_REVIEW_FAILURES = frozenset(
    {
        "source_access_denied",
        "source_timeout",
        "provider_timeout",
        "subscription_timeout",
        "source_network_error",
        "source_unavailable",
        "fetch_failed",
        "source_not_found",
    }
)


def manual_review_candidate(
    job: ResearchJob, workflow: PreparationWorkflow, *, active: bool = False
) -> bool:
    if (
        job.configuration.provider == "fixture"
        or active
        or workflow.request_revision != job.request_revision
        or workflow.request != job.request
    ):
        return False
    if job.state in {"failed", "interrupted"}:
        return job.error_code in SOURCE_REVIEW_FAILURES
    return job.state == "completed" and workflow.result_application_id is not None


def manual_review_available(
    job: ResearchJob, workflow: PreparationWorkflow, application: Application | None = None
) -> bool:
    return manual_review_candidate(job, workflow) and (
        job.state != "completed"
        or (
            application is not None
            and application.application_id == workflow.result_application_id
            and (
                application.draft.target.intake is None
                or not application.draft.requirements_complete
            )
        )
    )


def manual_review_edit_block(tx: WorkflowTransaction, application_id: UUID) -> str | None:
    state = tx.preparation(application_id)
    submissions = tx.list("submission", Submission, application_id)
    if state.paused or any(
        submission.state in {"dispatching", "outcome_unknown", "simulated_success"}
        for submission in submissions
    ):
        return "Resume or reconcile the saved application before editing it."
    if state.archived or tx.pending_saved_refresh(application_id):
        return "The application is archived or has an unresolved saved refresh."
    return None
