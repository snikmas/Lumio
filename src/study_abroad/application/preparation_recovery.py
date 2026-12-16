"""One conservative recovery policy for public results and durable task controls.

Messages are allowlisted: backend exception text is never a presentation source.
An execution generation is not a retry allowance. Controls recheck this policy
under the workspace transaction, in addition to their ownership/version guards.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from study_abroad.application.preparation_contracts import PreparationError
from study_abroad.application.preparation_workflows import PreparationWorkflow


@dataclass(frozen=True)
class RecoveryRule:
    category: str
    message: str
    correction: str
    retry: bool = False
    refresh: bool = False


def rule_for(code: str | None) -> RecoveryRule:
    if code == "fixture_snapshot_unavailable":
        return RecoveryRule(
            "input",
            "The recorded fixture files are missing, unreadable or changed. "
            "Restore the matching fixture set before retrying.",
            "Restore the original fixture files, or run with the matching shipped fixtures "
            "before retrying this job.",
            retry=True,
        )
    if code == "worker_mode_held":
        return RecoveryRule(
            "permission",
            "Research is held because its saved provider or source policy "
            "differs from this launch.",
            "Deliberately launch with the saved mode and source policy to resume this queued job.",
        )
    if code in {"workflow_corrupt", "job_corrupt"}:
        return RecoveryRule(
            "storage",
            "Stored task identity or revision failed validation; no work was dispatched.",
            "Inspect the retained records before attempting local repair.",
        )
    if code == "research_job_busy":
        return RecoveryRule(
            "pending",
            "A background research job owns this task.",
            "Inspect or cancel the job through research job controls.",
        )
    if code in {"provider_timeout", "subscription_timeout", "source_timeout"}:
        return RecoveryRule(
            "transient",
            "Research timed out. No new preview was produced.",
            "You can explicitly retry if attempts remain.",
            True,
            True,
        )
    if code in {"provider_network_error", "source_network_error", "fetch_failed"}:
        return RecoveryRule(
            "transient",
            "A research connection failed. No new preview was produced.",
            "You can explicitly retry if attempts remain.",
            True,
            True,
        )
    if code in {"interrupted", "stopped"}:
        return RecoveryRule(
            "interruption",
            "Preparation was interrupted. No new preview is confirmed.",
            "Continue committed work, or explicitly retry unknown work if permitted.",
            True,
            True,
        )
    if code in {"refresh_required", "stale_evidence"}:
        return RecoveryRule(
            "stale_evidence",
            "The source snapshot needs a fresh check.",
            "Explicitly refresh before continuing or saving, if attempts remain.",
            refresh=True,
        )
    if code in {"artifact_unavailable", "stage_artifact_unavailable"}:
        return RecoveryRule(
            "storage",
            "Preserved preparation content is missing or failed validation.",
            "It cannot be reused. Explicitly refresh if attempts remain.",
            refresh=True,
        )
    if code in {
        "cache_invalid",
        "cache_unavailable",
        "storage_unavailable",
        "application_storage_error",
        "application_unavailable",
    }:
        return RecoveryRule(
            "storage",
            "Preparation storage could not be validated or accessed.",
            "Correct storage access before requesting a new inspection.",
        )
    if code in {
        "provider_insufficient_funds",
        "subscription_quota_exceeded",
        "funds_unavailable",
        "budget_exhausted",
        "development_budget_exceeded",
        "development_budget_unavailable",
    }:
        return RecoveryRule(
            "external_block",
            "The selected research route has no available or verified budget/quota.",
            "Correct the budget or quota before a new inspection. No fallback was used.",
        )
    if code in {
        "cloud_consent_required",
        "cloud_consent_revoked",
        "consent_required",
        "consent_revoked",
        "session_stopped",
    }:
        return RecoveryRule(
            "permission",
            "Current session permission blocks research.",
            "Restore the required scoped consent before requesting a new inspection.",
        )
    if code in {
        "provider_auth_unavailable",
        "provider_model_unavailable",
        "provider_unavailable",
        "provider_configuration_error",
        "provider_route_guard",
        "provider_search_unavailable",
        "subscription_unavailable",
        "subscription_model_unavailable",
        "search_unavailable",
        "inspection_unavailable",
        "source_url_blocked",
        "source_access_denied",
        "source_mode_conflict",
    }:
        return RecoveryRule(
            "external_block",
            "The selected research route or source access is unavailable.",
            "Correct configuration, access or source before a new inspection. "
            "No fallback was used.",
        )
    if code == "source_intake_mismatch":
        return RecoveryRule(
            "scope",
            "The source evidence establishes a different intake from the requested one.",
            "Correct the source or target; existing requirements cannot be relabelled.",
            refresh=True,
        )
    if code in {
        "source_scope_mismatch",
        "missing_source",
        "missing_scope",
        "missing_evidence",
        "invalid_provenance",
        "unsupported_evidence",
        "unsupported_identity",
        "invalid_research",
        "invalid_provider_output",
        "invalid_search_output",
        "provider_output_limit",
    }:
        return RecoveryRule(
            "validation",
            "Research failed evidence, identity or structure validation.",
            "Correct the source or target, or explicitly refresh; "
            "rejected evidence cannot be reused.",
            refresh=True,
        )
    if code in {"source_not_found", "source_unavailable", "invalid_arguments"}:
        return RecoveryRule(
            "input",
            "The selected source or request could not be used.",
            "Verify and correct the programme URL and intake before a new inspection.",
        )
    return RecoveryRule(
        "unknown",
        "Preparation could not be completed. No new preview is confirmed.",
        "Inspect the task and correct the cause before requesting new research.",
    )


def safe_error(
    code: str | None,
    *,
    previous_evidence_available: bool | None = None,
    cached_evidence_stale: bool | None = None,
) -> PreparationError:
    # Preserve bounded machine codes, including legacy extension codes; never raw messages.
    if (
        not isinstance(code, str)
        or not code.isascii()
        or not code.replace("_", "").isalnum()
        or len(code) > 120
    ):
        code = "unknown_error"
    rule = rule_for(code)
    return PreparationError(
        code=code,
        message=rule.message,
        next_action=rule.correction,
        previous_evidence_available=previous_evidence_available
        if type(previous_evidence_available) is bool
        else None,
        cached_evidence_stale=cached_evidence_stale
        if type(cached_evidence_stale) is bool
        else None,
    )


def allowed_actions(
    workflow: PreparationWorkflow,
    *,
    code: str | None = None,
    stale: bool = False,
    can_continue: bool = False,
    busy: bool = False,
) -> list[str]:
    actions = ["show"]
    if workflow.phase == "completed" or busy:
        return actions
    if workflow.phase == "awaiting_clarification":
        return [*actions, "answer"]
    if code == "source_mode_conflict":
        return actions
    if workflow.phase == "preview_ready" and code in {None, "refresh_required"}:
        if not stale and code is None:
            actions.append("save")
        return [*actions, "refresh"]
    rule = rule_for(code or workflow.last_error_code or "interrupted")
    prior = rule_for(workflow.last_error_code)
    if workflow.phase == "failed" and not (prior.retry or prior.refresh):
        return actions
    remaining = workflow.retry_count < 2
    if can_continue and not stale:
        actions.append("continue")
    if remaining:
        if rule.retry and not stale:
            actions.append("retry")
        if rule.refresh:
            actions.append("refresh")
    return actions


def next_action(
    code: str | None, actions: Sequence[str], *, retry_count: int = 0, historical: bool = False
) -> str:
    rule = rule_for(code)
    if "continue" in actions:
        text = "Continue from committed work without repeating the previous operation."
    elif "retry" in actions:
        text = "You can explicitly retry."
    elif "refresh" in actions:
        text = "Explicitly refresh sources before continuing."
    elif retry_count >= 2 and (rule.retry or rule.refresh):
        text = (
            "Two additional attempts have been used; "
            "no further research is permitted for this scope."
        )
    else:
        text = rule.correction
    if historical:
        text += (
            " The previous preview remains historical with its original check date; "
            "it has not been verified again."
        )
    return text
