"""Preparation operations shared by clients and future agent tools."""

from collections.abc import Mapping
from uuid import UUID

from pydantic import HttpUrl, JsonValue, TypeAdapter

from study_abroad.application.errors import SourceIntakeMismatch, SourceNotFound
from study_abroad.application.ports import ApplicationRepository, ProgrammeSource
from study_abroad.domain.json_data import JsonObject, ModelValue
from study_abroad.domain.models import (
    Application,
    ApplicationDraft,
    ApplicationStatus,
    EvidenceState,
    NonEmptyText,
)


def preview_preparation(
    input_data: Mapping[str, ModelValue] | Mapping[str, JsonValue] | ApplicationDraft,
) -> ApplicationDraft:
    """Return a validated, detached draft without storage or external calls.

    Preserve supplied unknowns, review states and next actions. Validation checks
    structure and internal consistency, not source truth or semantic applicability.
    Revalidate model instances too: their nested data may have been mutated.
    """
    if isinstance(input_data, ApplicationDraft):
        input_data = input_data.model_dump()
    return ApplicationDraft.model_validate(input_data)


def save_application(draft: ApplicationDraft, *, repository: ApplicationRepository) -> UUID:
    """Validate and save a draft; return an ID only after the repository commits."""
    return repository.save(preview_preparation(draft))


def get_application(
    application_id: UUID | str, *, repository: ApplicationRepository
) -> Application:
    """Load authoritative preparation data rather than reconstructing it from chat."""
    return repository.get(UUID(str(application_id)))


def list_applications(*, repository: ApplicationRepository) -> list[Application]:
    """Return saved records in the repository's stable creation order."""
    return repository.list()


def inspect_programme(
    source_url: str, intake: str | None = None, *, source_adapter: ProgrammeSource
) -> ApplicationDraft:
    """Read a selected source and return an unsaved validated preparation draft.

    A selected intake must match the adapter's fixture scope. Missing or different
    intakes need another source, rather than relabelling existing evidence.
    """
    url = str(TypeAdapter(HttpUrl).validate_python(source_url))
    if intake is not None:
        intake = TypeAdapter(NonEmptyText).validate_python(intake)
    draft = preview_preparation(source_adapter.read(url))
    if str(draft.target.candidate_url) != url:
        raise SourceNotFound("The source adapter returned a different programme URL.")
    if intake is not None and draft.target.intake != intake:
        raise SourceIntakeMismatch("The fixture does not establish the requested intake.")
    return draft


def build_application_status(application: Application) -> ApplicationStatus:
    """Summarize one preparation snapshot without loading or writing records."""
    draft = application.draft
    unknowns = list(draft.source_gaps)
    blockers = [draft.next_action.blocker] if draft.next_action.blocker else []
    for field in ("institution", "programme", "qualification", "intake"):
        if getattr(draft.target, field) is None:
            message = f"Target {field} is unknown."
            unknowns.append(message)
            blockers.append(message)
    for item in draft.requirements:
        if item.evidence_state != EvidenceState.SUPPORTED:
            message = f"Requirement evidence is {item.evidence_state}: {item.text}"
            unknowns.append(message)
            blockers.append(message)
    if not draft.requirements:
        message = "Initial requirements have not been established."
        unknowns.append(message)
        blockers.append(message)
    for fee in draft.fees:
        if fee.money.amount is None or fee.evidence_state != EvidenceState.SUPPORTED:
            unknowns.append(f"Fee needs review: {fee.description}. {fee.note}")
    if not draft.fees:
        unknowns.append("Fees have not been assessed.")
    for scholarship in draft.scholarships:
        if scholarship.evidence_state != EvidenceState.SUPPORTED:
            unknowns.append(
                f"Scholarship evidence is {scholarship.evidence_state}: {scholarship.name}"
            )
        if scholarship.consideration_state != "not_applicable":
            unknowns.append(f"Scholarship eligibility is unassessed: {scholarship.name}")
    supported = sum(item.evidence_state == EvidenceState.SUPPORTED for item in draft.requirements)
    return ApplicationStatus(
        application_id=application.application_id,
        version=application.version,
        target=draft.target,
        preparation_state=draft.preparation_state,
        progress=(
            f"Saved preparation; {supported} of {len(draft.requirements)} supplied initial "
            "requirements have supported evidence. Applicant fulfilment and submission "
            "readiness are unassessed."
        ),
        blockers=list(dict.fromkeys(blockers)),
        unknowns=list(dict.fromkeys(unknowns)),
        next_action=draft.next_action,
        source_modes=sorted({item.mode for item in draft.evidence}),
    )


def application_status_view(status: ApplicationStatus) -> JsonObject:
    """Current advice projection without workflow audit/history or older fact values."""
    return status.model_dump(mode="json", include=set(ApplicationStatus.model_fields) | {"journey"})


def get_application_status(
    application_id: UUID | str, *, repository: ApplicationRepository
) -> ApplicationStatus:
    """Summarize recorded preparation and evidence gaps, not applicant eligibility."""
    return build_application_status(get_application(application_id, repository=repository))
