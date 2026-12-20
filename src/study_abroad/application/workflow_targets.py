"""Targets operations behind the WorkflowService interface."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal
from uuid import UUID

from study_abroad.application import preparation
from study_abroad.application.errors import DraftConflict, WorkflowConflict
from study_abroad.application.target_resolution import (
    CORE_FIELDS,
    IDENTITY_FIELDS,
    award_identity,
    independently_owned_draft,
    normalized,
    target_matches,
)
from study_abroad.domain.models import Application, ApplicationDraft
from study_abroad.domain.workflow import TargetClarifications, TargetMatch, TargetResolution
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

if TYPE_CHECKING:
    from study_abroad.application import workflow as _module


def save_application_in_transaction(
    self: _module.WorkflowService, tx: WorkflowTransaction, draft: ApplicationDraft
) -> UUID | TargetResolution:
    """Reuse safe-save rules inside a caller-owned application transaction."""
    decisions = [
        item
        for item in tx.list("target_resolution", TargetResolution)
        if item.draft == draft and item.actor == self.actor and item.state == "resolved"
    ]
    if decisions:
        if len({item.application_id for item in decisions}) != 1:
            raise WorkflowConflict("This draft has conflicting target choices; select a record.")
        decision = decisions[-1]
        assert decision.application_id is not None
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


def find_matching_applications(
    self: _module.WorkflowService, draft: ApplicationDraft
) -> list[TargetMatch]:
    draft = preparation.preview_preparation(draft)
    with self.records.transaction(write=False) as tx:
        return target_matches(draft, tx.applications())


def resolve_target(
    self: _module.WorkflowService,
    draft: ApplicationDraft,
    *,
    application_id: UUID | str | None = None,
) -> TargetResolution:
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
    self: _module.WorkflowService,
    resolution_id: UUID | str,
    choice: Literal["create", "resume", "correct_provisional", "different_target"],
    *,
    application_id: UUID | str | None = None,
    expected_version: int | None = None,
) -> TargetResolution:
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
                raise WorkflowConflict("This proposed draft already has another confirmed choice.")
            resolved = previous[-1]
            assert resolved.application_id is not None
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
            if app.draft.application_kind != resolution.draft.application_kind or award_identity(
                app.draft
            ) != award_identity(resolution.draft):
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
            state.deadline_timezone = None
            state.deadline_link = None
            state.deadline_recorded_only = False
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
                    raise ValueError("A different target choice needs its original application.")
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
                raise WorkflowConflict("Use correction or different_target for an existing record.")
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


def _pending_choices(
    self: _module.WorkflowService, tx: WorkflowTransaction, application_id: UUID | str
) -> list[TargetResolution]:
    return [
        r
        for r in tx.list("target_resolution", TargetResolution)
        if r.state == "pending"
        and (
            r.originating_application_id == application_id
            or application_id in {m.application_id for m in r.matches}
        )
    ]


def list_target_choices(self: _module.WorkflowService) -> list[TargetResolution]:
    with self.records.transaction(write=False) as tx:
        return tx.list("target_resolution", TargetResolution)


def _blocking_target_choices(
    self: _module.WorkflowService, tx: WorkflowTransaction, app: Application
) -> list[TargetResolution]:
    return [
        r
        for r in self._pending_choices(tx, app.application_id)
        if app.application_id in {m.application_id for m in r.matches}
        or app.draft.preparation_state == "needs_target_clarification"
    ]


def get_target_clarifications(
    self: _module.WorkflowService, application_id: UUID | str
) -> TargetClarifications:
    with self.records.transaction(write=False) as tx:
        app = tx.application(UUID(str(application_id)))
        missing = [key for key in CORE_FIELDS if getattr(app.draft.target, key) is None]
        questions = [
            f"Confirm the target {key} needed for route-specific preparation." for key in missing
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
