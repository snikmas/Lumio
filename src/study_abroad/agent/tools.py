"""The six preparation tools, assembled with trusted runtime dependencies."""

from langchain_core.tools import BaseTool

from study_abroad.agent.application_tools import build_application_tools
from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.application.ports import ApplicationRepository, ProgrammeSource
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService

TOOL_NAMES = (
    "inspect_programme",
    "preview_preparation",
    "save_application",
    "get_application",
    "list_applications",
    "get_application_status",
)


def build_tools(
    *,
    repository: ApplicationRepository,
    source_adapter: ProgrammeSource | None = None,
    inspection_service: LiveProgrammeInspectionService | None = None,
) -> list[BaseTool]:
    """Select a source mode once; tool arguments cannot switch provider or storage."""
    if (source_adapter is None) == (inspection_service is None):
        raise ValueError("Select exactly one fixture source or live inspection service.")
    return [
        *build_preparation_tools(
            repository=repository,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
        ),
        *build_application_tools(repository=repository),
    ]
