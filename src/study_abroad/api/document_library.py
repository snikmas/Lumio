"""Browser endpoints for immutable files and editable document names."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from study_abroad.api.contracts import Respond
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.document_library import DocumentLibrary


class DocumentAction(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class RenameDocument(DocumentAction):
    display_name: str = Field(min_length=1, max_length=200)
    expected_metadata_version: int = Field(ge=1, strict=True)

    @field_validator("display_name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        value = value.strip()
        if not value or any(ord(character) < 32 or ord(character) == 127 for character in value):
            raise ValueError("Use a nonempty name on one line.")
        return value


class SaveExport(DocumentAction):
    version: int = Field(ge=1, le=2**63 - 1, strict=True)
    format: Literal["docx", "pdf", "txt"]


def create_document_library_router(workspace: BrowserWorkspace, respond: Respond) -> APIRouter:
    router = APIRouter()
    service = DocumentLibrary(workspace)

    @router.get("/api/library")
    def listing() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": service.listing()}))

    @router.put("/api/documents/{identifier}/display-name")
    def rename(identifier: UUID, body: RenameDocument) -> JSONResponse:
        return respond(
            service.rename(
                identifier, body.action_id, body.display_name, body.expected_metadata_version
            )
        )

    @router.get("/api/documents/{identifier}/preview")
    def preview(identifier: UUID, page: int = Query(default=1, ge=1, le=100)) -> Response:
        result = service.preview(identifier, page)
        if result is None:
            return JSONResponse(
                {
                    "ok": False,
                    "error": {
                        "code": "document_preview_unavailable",
                        "message": "Safe local preview is unavailable. Download the file instead.",
                    },
                },
                status_code=415,
            )
        content, media_type, page_count = result
        return Response(
            content,
            media_type=media_type,
            headers={
                "Cache-Control": "private, no-store",
                "Content-Disposition": "inline",
                "Content-Security-Policy": "default-src 'none'; sandbox",
                "X-Preview-Pages": str(page_count),
                "X-Preview-Page-Count": str(page_count),
            },
        )

    @router.post("/api/writing/{identifier}/library")
    def save_export(identifier: UUID, body: SaveExport) -> JSONResponse:
        return respond(service.save_export(identifier, body.action_id, body.version, body.format))

    return router
