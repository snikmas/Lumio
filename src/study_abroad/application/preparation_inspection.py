"""Unsaved preparation previews with explicit applicant and evidence scope."""

import json
from collections.abc import Mapping
from typing import Literal, Unpack
from uuid import UUID, uuid5

from pydantic import HttpUrl, JsonValue, TypeAdapter, ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    SourceIntakeMismatch,
    SourceNotFound,
)
from study_abroad.application.ports import ApplicationReader, ApplicationRepository, ProgrammeSource
from study_abroad.application.preparation import inspect_programme, preview_preparation
from study_abroad.application.preparation_contracts import (
    ContractModel,
    InspectProgrammeRequest,
    PreparationClarification,
    PreparationClarificationData,
    PreparationContext,
    PreparationError,
    PreparationFailure,
    PreparationPreview,
    PreparationPreviewData,
    PreparationProvenance,
    PreparationResult,
    intake_evidence_relation,
    intake_identity,
)
from study_abroad.application.preparation_recovery import safe_error
from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
    ResearchFailure,
    ResearchFailureMetadata,
)
from study_abroad.application.target_resolution import (
    IDENTITY_FIELDS,
    independently_owned_draft,
    normalized,
)
from study_abroad.domain.models import (
    ActionOwner,
    ApplicationDraft,
    NextAction,
    PreparationState,
    ProgrammeTarget,
    SourceMode,
)

_INTAKE_EVIDENCE_ACTION = "Find official evidence establishing the requested intake."
_INTAKE_GAP_PREFIX = "Requested intake "
_INTAKE_GAP_SUFFIX = " is not established by the source evidence."


def requested_intake_evidence_gap(intake: str) -> str:
    return f"{_INTAKE_GAP_PREFIX}{intake}{_INTAKE_GAP_SUFFIX}"


def has_requested_intake_evidence_task(draft: ApplicationDraft) -> bool:
    """Recognize the assembler's durable task without inferring a sourced intake."""
    action = draft.next_action
    if not (
        draft.preparation_state == PreparationState.NEEDS_TARGET_CLARIFICATION
        and all(
            getattr(draft.target, key) is not None
            for key in ("institution", "programme", "qualification")
        )
        and action.description == _INTAKE_EVIDENCE_ACTION
        and action.owner == "agent"
        and action.reason == action.blocker
        and action.reason in draft.source_gaps
        and action.reason.startswith(_INTAKE_GAP_PREFIX)
        and action.reason.endswith(_INTAKE_GAP_SUFFIX)
    ):
        return False
    requested = action.reason[len(_INTAKE_GAP_PREFIX) : -len(_INTAKE_GAP_SUFFIX)]
    return (
        bool(requested)
        and intake_evidence_relation(draft.target.intake, requested) == "unestablished"
    )


class ResolvedPreparation(ContractModel):
    request: InspectProgrammeRequest
    source_url: HttpUrl
    intake: str | None
    saved_target: ProgrammeTarget | None = None
    selected_application_id: UUID | None = None


def resolve_preparation(
    request: InspectProgrammeRequest | Mapping[str, JsonValue | UUID],
    *,
    repository: ApplicationReader | None = None,
    selected_application_id: UUID | str | None = None,
) -> ResolvedPreparation | PreparationClarification | PreparationFailure:
    """Resolve requested scope before any source or provider dispatch."""
    try:
        request = InspectProgrammeRequest.model_validate(
            request.model_dump(warnings=False)
            if isinstance(request, InspectProgrammeRequest)
            else request
        )
        selected_application_id = TypeAdapter(UUID | None).validate_python(selected_application_id)
    except ValidationError:
        return _failure("invalid_arguments", "Arguments do not match the input schema.")

    url, intake = request.source_url, request.intake
    saved_target = None
    if request.application_id is not None:
        if repository is None:
            return _failure("application_unavailable", "Saved application access is unavailable.")
        try:
            target = repository.get(request.application_id).draft.target
            saved_target = target
        except ApplicationNotFound:
            return _failure("application_not_found", "The selected application was not found.")
        except ApplicationStorageError:
            return _failure("storage_unavailable", "Saved application access is unavailable.")
        conflicts: list[Literal["source_url", "intake", "application_id"]] = []
        if url is not None and str(url) != str(target.candidate_url):
            conflicts.append("source_url")
        if (
            intake is not None
            and target.intake is not None
            and intake_identity(intake) != intake_identity(target.intake)
        ):
            conflicts.append("intake")
        if conflicts:
            return _clarify(
                request,
                selected_application_id,
                conflicts,
                "The supplied scope differs from the saved application. Should this be a "
                "separate inspection or a recheck of the saved scope? URL relation is unverified.",
                reason="scope_conflict",
            )
        url = url or target.candidate_url
        intake = intake or target.intake
    missing: list[Literal["source_url", "intake", "application_id"]] = []
    if url is None:
        missing.append("source_url")
    if intake is None and not request.allow_provisional:
        missing.append("intake")
    if missing:
        questions = []
        if "source_url" in missing:
            questions.append("Which official programme URL should I inspect?")
        if "intake" in missing:
            questions.append(
                "Which intake are you targeting (for example, September 2027)? "
                "If you are not sure yet, choose a provisional inspection with intake undecided."
            )
        return _clarify(request, selected_application_id, missing, " ".join(questions))
    assert url is not None
    return ResolvedPreparation(
        request=request,
        source_url=url,
        intake=intake,
        saved_target=saved_target,
        selected_application_id=selected_application_id,
    )


def _clarify(
    request: InspectProgrammeRequest,
    selected_application_id: UUID | None,
    fields: list[Literal["source_url", "intake", "application_id"]],
    question: str,
    *,
    reason: Literal["missing_scope", "scope_conflict"] = "missing_scope",
) -> PreparationClarification:
    return PreparationClarification(
        data=PreparationClarificationData(
            fields=fields,
            reason=reason,
            question=question,
            application_id=request.application_id,
            selected_application_id=selected_application_id,
        ),
        error=PreparationError(code="clarification_required", message=question),
    )


def prepare_programme(
    request: InspectProgrammeRequest | Mapping[str, JsonValue | UUID],
    *,
    source_adapter: ProgrammeSource | None = None,
    inspection_service: LiveProgrammeInspectionService | None = None,
    repository: ApplicationRepository | None = None,
    selected_application_id: UUID | str | None = None,
) -> PreparationResult:
    """Compose the same reusable resolution and preview validation operations."""
    resolved = resolve_preparation(
        request,
        repository=repository,
        selected_application_id=selected_application_id,
    )
    if not isinstance(resolved, ResolvedPreparation):
        return resolved
    request, url, intake = resolved.request, resolved.source_url, resolved.intake
    try:
        if inspection_service is not None:
            result = inspection_service.inspect(str(url), intake, refresh=request.refresh)
            draft = preview_preparation(result.draft)
            provenance = PreparationProvenance.model_validate(result.provenance)
        elif source_adapter is not None:
            # Read evidence in its own declared scope; do not relabel fixture evidence.
            draft = inspect_programme(str(url), source_adapter=source_adapter)
            provenance = PreparationProvenance(
                mode=SourceMode.FIXTURE,
                warnings=["Controlled fixture evidence; no current web fetch was performed."],
                requested_intake=intake,
                checked_at=min((e.checked_at for e in draft.evidence), default=None),
            )
        else:
            return _failure("inspection_unavailable", "No inspection provider is configured.")
    except ResearchFailure as error:
        return _failure(
            error.code,
            str(error),
            **error.metadata,
        )
    except SourceIntakeMismatch:
        return _failure("source_intake_mismatch", "The source evidence establishes another intake.")
    except OSError:
        return _failure("inspection_failed", "Programme inspection could not be completed.")
    except SourceNotFound:
        return _failure("source_not_found", "The selected source is unavailable.")
    except ValidationError:
        return _failure("invalid_research", "Research returned invalid structured records.")
    return assemble_preparation_preview(resolved, draft, provenance)


def assemble_preparation_preview(
    resolved: ResolvedPreparation, draft: ApplicationDraft, provenance: PreparationProvenance
) -> PreparationResult:
    """Apply B1 evidence scope rules to an already inspected, unsaved candidate."""
    request = resolved.request
    url, intake = resolved.source_url, resolved.intake
    saved_target = resolved.saved_target
    selected_application_id = resolved.selected_application_id
    source_intake = draft.target.intake
    relation = intake_evidence_relation(source_intake, intake)
    if relation == "conflict":
        return _failure("source_intake_mismatch", "The source evidence establishes another intake.")
    if saved_target is not None and any(
        getattr(saved_target, field) is not None
        and getattr(draft.target, field) is not None
        and (
            intake_identity(getattr(saved_target, field))
            != intake_identity(getattr(draft.target, field))
            if field == "intake"
            else normalized(getattr(saved_target, field))
            != normalized(getattr(draft.target, field))
        )
        for field in IDENTITY_FIELDS
    ):
        return _clarify(
            request,
            selected_application_id,
            ["application_id"],
            "The source identifies a target that differs from the saved application. "
            "The saved record is unchanged. Inspect this source separately or verify "
            "the saved target before continuing.",
            reason="scope_conflict",
        )
    provisional = relation == "unestablished"
    if provisional:
        # Source snapshots can serve multiple applicant scopes. Give each transformed
        # draft a stable identity while preserving idempotent repeated inspections.
        draft = independently_owned_draft(
            draft,
            namespace=uuid5(draft.draft_id, json.dumps(["preparation-provisional-v1", intake])),
        )
        gap = (
            "Applicant intake is undecided; source dates do not select an applicant intake."
            if intake is None
            else requested_intake_evidence_gap(intake)
        )
        # Preserve an explicitly sourced year, while the requested month remains
        # unverified. An undecided applicant still must not inherit a source intake.
        draft.target.intake = source_intake if intake is not None else None
        draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
        draft.next_action = NextAction(
            action_id=draft.next_action.action_id,
            description=(
                "Choose your intended intake, or continue exploring provisionally."
                if intake is None
                else _INTAKE_EVIDENCE_ACTION
            ),
            owner=ActionOwner.APPLICANT if intake is None else ActionOwner.AGENT,
            reason=gap,
            blocker=gap,
        )
        draft.source_gaps = list(dict.fromkeys([*draft.source_gaps, gap]))
        provenance.warnings = list(dict.fromkeys([*provenance.warnings, gap]))
    provenance.requested_intake = intake
    return PreparationPreview(
        data=PreparationPreviewData(
            draft=preview_preparation(draft),
            provenance=provenance,
            context=PreparationContext(
                application_id=request.application_id,
                selected_application_id=selected_application_id,
                source_url=url,
                requested_intake=intake,
                source_established_intake=source_intake,
                provisional=(
                    provisional
                    or draft.preparation_state == PreparationState.NEEDS_TARGET_CLARIFICATION
                ),
            ),
        )
    )


def _failure(
    code: str, message: str, **metadata: Unpack[ResearchFailureMetadata]
) -> PreparationFailure:
    return PreparationFailure(
        error=safe_error(
            code,
            previous_evidence_available=metadata.get("previous_evidence_available"),
            cached_evidence_stale=metadata.get("cached_evidence_stale"),
        )
    )
