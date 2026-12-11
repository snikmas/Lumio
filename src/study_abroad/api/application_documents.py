"""Attach an existing original to an explicit application without a chat session."""

from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.api.contracts import Respond
from study_abroad.application.browser import BrowserWorkspace


class AttachDocument(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    expected_application_version: int = Field(ge=1, strict=True)
    document_id: UUID
    expected_document_version: int = Field(ge=1, strict=True)


def create_application_documents_router(workspace: BrowserWorkspace, respond: Respond) -> APIRouter:
    router = APIRouter()

    @router.post("/api/applications/{application_id}/documents")
    def attach(application_id: UUID, body: AttachDocument) -> JSONResponse:
        return respond(
            workspace.mutate(
                str(body.action_id),
                f"application:{application_id}",
                "attach_document",
                body.model_dump(mode="json", exclude={"action_id"}),
                lambda: workspace.attach_document(
                    application_id,
                    body.document_id,
                    body.expected_application_version,
                    body.expected_document_version,
                ),
            )
        )

    return router
