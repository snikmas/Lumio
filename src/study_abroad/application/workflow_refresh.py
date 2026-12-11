"""Refresh operations behind the WorkflowService interface."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import TYPE_CHECKING
from uuid import UUID

from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.target_resolution import (
    IDENTITY_FIELDS,
    award_identity,
    normalized,
    requirement_signature,
)
from study_abroad.application.workflow_policy import (
    EvidenceSignature,
    RefreshCallback,
    RuleSignature,
)
from study_abroad.domain.models import Application, ApplicationDraft, Requirement, SourceEvidence
from study_abroad.domain.workflow import RequirementConfirmation

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def refresh_requirements(
    self: _module.WorkflowService,
    application_id: UUID | str,
    *,
    expected_version: int | None = None,
) -> Application:
    before = self.get_application(application_id)
    if expected_version is not None and before.version != expected_version:
        raise WorkflowConflict("The application changed before refresh.")
    return self._refresh_requirements(before)


def _evidence_signature(evidence: SourceEvidence) -> EvidenceSignature:
    return (str(evidence.url), evidence.excerpt, evidence.applicable_scope, evidence.mode)


def _refresh_requirements(
    self: _module.WorkflowService,
    before: Application,
    *,
    allow_paused: bool = False,
    action_callback: RefreshCallback | None = None,
    research_guard: Callable[[], None] | None = None,
) -> Application:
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
            guard=research_guard,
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
        app, state = self._editable(tx, application_id, before.version, allow_paused=allow_paused)
        unchanged_draft = app.draft.model_dump(exclude={"draft_id", "created_at"}) == (
            refreshed.model_dump(exclude={"draft_id", "created_at"})
        )
        audit_fields = {"history", "last_refresh_attempt_at", "last_refresh_succeeded_at"}
        previous_preparation = state.model_dump(exclude=audit_fields)

        def signature(requirement: Requirement, draft: ApplicationDraft) -> RuleSignature:
            evidence = {e.evidence_id: e for e in draft.evidence}
            return (
                requirement_signature(requirement),
                tuple(
                    sorted(
                        self._evidence_signature(evidence[eid]) for eid in requirement.evidence_ids
                    )
                ),
            )

        old_rules: dict[RuleSignature, list[Requirement]] = {}
        for requirement in app.draft.requirements:
            old_rules.setdefault(signature(requirement, app.draft), []).append(requirement)
        new_rules: dict[RuleSignature, list[Requirement]] = {}
        for requirement in refreshed.requirements:
            new_rules.setdefault(signature(requirement, refreshed), []).append(requirement)
        confirmations: dict[str, RequirementConfirmation] = {}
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
                "affected_requirement_ids": [identifier for identifier in affected],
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
    self: _module.WorkflowService,
    before: Application,
    attempted_at: datetime,
    code: str,
    *,
    proposed: ApplicationDraft | None = None,
    allow_paused: bool = False,
    action_callback: RefreshCallback | None = None,
) -> None:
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
