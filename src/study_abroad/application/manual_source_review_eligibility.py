"""Pure availability policy shared by research projections and source-review saves."""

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


def manual_review_available(job, workflow, application=None, *, active=False):
    """No storage, transport, model invocation or mutation occurs in this predicate."""
    if (
        job.configuration.provider == "fixture"
        or active
        or workflow.request_revision != job.request_revision
        or workflow.request != job.request
    ):
        return False
    if job.state in {"failed", "interrupted"}:
        return job.error_code in SOURCE_REVIEW_FAILURES
    return bool(
        job.state == "completed"
        and workflow.result_application_id is not None
        and application is not None
        and application.application_id == workflow.result_application_id
        and (application.draft.target.intake is None or not application.draft.requirements_complete)
    )
