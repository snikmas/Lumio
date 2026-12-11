"""Preparation tools assembled with trusted runtime dependencies."""

from collections.abc import Callable
from uuid import UUID

from langchain_core.tools import BaseTool

from study_abroad.agent.application_tools import build_application_tools
from study_abroad.agent.contracts import (
    InquiryDraftAccess,
    PortalReviewAccess,
    ReviewReader,
    SavedPreparationAccess,
)
from study_abroad.agent.gmail_draft_tools import build_gmail_draft_tools
from study_abroad.agent.portal_tools import build_portal_tools
from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.agent.saved_preparation_tools import build_saved_preparation_tools
from study_abroad.application.gmail_drafts import TOOL_NAME as INQUIRY_TOOL_NAME
from study_abroad.application.portal_assistant import TOOL_NAME as PORTAL_REVIEW_TOOL
from study_abroad.application.ports import ApplicationRepository, ProgrammeSource
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.application.saved_preparation import REQUESTS
from study_abroad.domain.models import ApplicationDraft, ApplicationStatus
from study_abroad.domain.workflow import TargetResolution

TOOL_NAMES = (
    "inspect_programme",
    "preview_preparation",
    "save_application",
    "get_application",
    "list_applications",
    "get_application_status",
    *REQUESTS,
    PORTAL_REVIEW_TOOL,
    INQUIRY_TOOL_NAME,
)


def build_tools(
    *,
    repository: ApplicationRepository,
    source_adapter: ProgrammeSource | None = None,
    inspection_service: LiveProgrammeInspectionService | None = None,
    save_handler: Callable[[ApplicationDraft], UUID | TargetResolution] | None = None,
    status_reader: Callable[[UUID], ApplicationStatus] | None = None,
    review_reader: ReviewReader | None = None,
    saved_preparation_access: SavedPreparationAccess | None = None,
    portal_review_access: PortalReviewAccess | None = None,
    inquiry_draft_access: InquiryDraftAccess | None = None,
) -> list[BaseTool]:
    """Select a source mode once; tool arguments cannot switch provider or storage."""
    if (source_adapter is None) == (inspection_service is None):
        raise ValueError("Select exactly one fixture source or live inspection service.")
    return [
        *build_preparation_tools(
            repository=repository,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
            save_handler=save_handler,
        ),
        *build_application_tools(
            repository=repository, status_reader=status_reader, review_reader=review_reader
        ),
        *(
            build_saved_preparation_tools(saved_preparation_access)
            if saved_preparation_access is not None
            else []
        ),
        *(build_portal_tools(portal_review_access) if portal_review_access is not None else []),
        *(build_gmail_draft_tools(inquiry_draft_access) if inquiry_draft_access else []),
    ]
