"""Shared row/key/owner validation for reads, writes and offline recovery."""

from uuid import UUID

from study_abroad.application.errors import WorkflowConflict
from study_abroad.domain.json_data import JsonObject

IDENTITIES = {
    "preparation": "application_id",
    "document": "document_id",
    "bookmark": "opportunity_id",
    "university_bookmark": "university_id",
    "package": "package_id",
    "approval": "approval_id",
    "submission": "submission_id",
    "target_resolution": "resolution_id",
    "portal_preparation": "application_id",
    "portal_package": "package_id",
    "portal_approval": "approval_id",
    "portal_handoff": "handoff_id",
    "manual_source_review": "review_id",
}


def validate_record_identity(
    kind: str, record_id: UUID, payload: JsonObject, application_id: UUID | None
) -> None:
    identity_field = IDENTITIES.get(kind)
    if identity_field is not None:
        embedded_id = payload.get(identity_field)
        try:
            matching = isinstance(embedded_id, str) and UUID(embedded_id) == record_id
        except ValueError:
            matching = False
        if not matching:
            raise WorkflowConflict("Stored record identity is inconsistent.")
    owner_field = "originating_application_id" if kind == "target_resolution" else "application_id"
    embedded_owner = payload.get(owner_field)
    if application_id is not None and embedded_owner is not None:
        try:
            matching_owner = (
                isinstance(embedded_owner, str) and UUID(embedded_owner) == application_id
            )
        except ValueError:
            matching_owner = False
        if not matching_owner:
            raise WorkflowConflict("Stored record application ownership is inconsistent.")
    if (
        kind in {"preparation", "portal_preparation"}
        and application_id is not None
        and application_id != record_id
    ):
        raise WorkflowConflict("Preparation ownership is inconsistent.")
