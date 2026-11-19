"""Conservative target matching and ownership for explicit applicant choices."""

from uuid import UUID, uuid4, uuid5

from study_abroad.application.preparation_contracts import intake_identity
from study_abroad.domain.workflow import TargetMatch

IDENTITY_FIELDS = (
    "institution",
    "programme",
    "qualification",
    "intake",
    "campus",
    "study_mode",
    "official_programme_id",
)
CORE_FIELDS = ("institution", "programme", "qualification", "intake")


def normalized(value):
    return " ".join(str(value).casefold().split()) if value is not None else None


def award_identity(draft):
    if draft.application_kind != "scholarship":
        return None
    selected = next(
        s for s in draft.scholarships if s.scholarship_id == draft.scholarship_target_id
    )
    return (
        normalized(selected.name),
        selected.qualification,
        str(selected.application_url) if selected.application_url else None,
    )


def target_matches(draft, applications):
    matches = []
    for app in applications:
        other = app.draft
        if draft.application_kind != other.application_kind:
            continue
        if award_identity(draft) != award_identity(other):
            continue
        pairs = [
            (intake_identity(getattr(draft.target, k)), intake_identity(getattr(other.target, k)))
            if k == "intake"
            else (getattr(draft.target, k), getattr(other.target, k))
            for k in IDENTITY_FIELDS
        ]
        conflict = any(
            a is not None and b is not None and normalized(a) != normalized(b) for a, b in pairs
        )
        exact = (
            draft.target.has_core_identity
            and other.target.has_core_identity
            and all(normalized(a) == normalized(b) for a, b in pairs)
        )
        same_url = draft.target.candidate_url == other.target.candidate_url
        same_named_target = all(
            normalized(getattr(draft.target, k)) is not None
            and normalized(getattr(draft.target, k)) == normalized(getattr(other.target, k))
            for k in ("institution", "programme")
        )
        if exact or (not conflict and (same_url or same_named_target)):
            matches.append(
                TargetMatch(
                    application_id=app.application_id,
                    target=other.target,
                    match="exact" if exact else "possible",
                )
            )
    return matches


def independently_owned_draft(draft, *, namespace: UUID | None = None):
    """Detach persistence children, optionally retaining stable scope-owned IDs."""

    def owned_id(previous):
        return uuid4() if namespace is None else uuid5(namespace, str(previous))

    draft = draft.model_copy(deep=True)
    draft.draft_id = owned_id(draft.draft_id)
    draft.target.target_id = owned_id(draft.target.target_id)
    draft.next_action.action_id = owned_id(draft.next_action.action_id)
    evidence_ids = {e.evidence_id: owned_id(e.evidence_id) for e in draft.evidence}
    scholarship_target = draft.scholarship_target_id
    for evidence in draft.evidence:
        evidence.evidence_id = evidence_ids[evidence.evidence_id]
    for requirement in draft.requirements:
        requirement.requirement_id = owned_id(requirement.requirement_id)
        requirement.evidence_ids = [evidence_ids[i] for i in requirement.evidence_ids]
    for item in draft.fees:
        item.fee_id = owned_id(item.fee_id)
        item.evidence_ids = [evidence_ids[i] for i in item.evidence_ids]
    for item in draft.scholarships:
        previous_id = item.scholarship_id
        item.scholarship_id = owned_id(item.scholarship_id)
        item.evidence_ids = [evidence_ids[i] for i in item.evidence_ids]
        if scholarship_target == previous_id:
            draft.scholarship_target_id = item.scholarship_id
    return draft


def requirement_signature(requirement):
    """IDs/fetch times do not change fulfilment; changed scope/rule/support does."""
    return tuple(
        getattr(requirement, key)
        for key in ("text", "applicable_scope", "evidence_state", "fulfilment", "document_kind")
    )
