"""Local writing endpoints; no model or document upload processing."""

from collections.abc import Callable
from functools import cache
from typing import Literal, Self
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from study_abroad.api.contracts import Respond
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.writing import Writing
from study_abroad.domain.json_data import json_object
from study_abroad.domain.writing_brief import WritingBrief
from study_abroad.domain.writing_rich_text import (
    MAX_WRITING_STRUCTURE_ENTRIES,
    MAX_WRITING_TEXT_CHARS,
    RichText,
)

# A code point can take 12 ASCII bytes as a JSON surrogate pair in each text copy.
# Allow 48 bytes of JSON syntax and marks per block or run, plus the title and metadata.
MAX_WRITING_BODY_BYTES = (
    MAX_WRITING_TEXT_CHARS * 2 * 12 + MAX_WRITING_STRUCTURE_ENTRIES * 48 + 4096 + 120000
)

EXPORT_MEDIA_TYPES = {
    "txt": "text/plain; charset=utf-8",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pdf": "application/pdf",
}


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class DraftText(Input):
    text: str = Field(min_length=1, max_length=MAX_WRITING_TEXT_CHARS)
    rich_text: RichText | None = None

    @model_validator(mode="after")
    def matching_text(self) -> Self:
        if self.rich_text is not None and self.rich_text.as_text() != self.text:
            raise ValueError("Draft text must match its rich text content.")
        return self


class Create(DraftText):
    text: str = Field(max_length=MAX_WRITING_TEXT_CHARS)
    title: str = Field(min_length=1, max_length=120)
    brief: WritingBrief | None = None

    @model_validator(mode="after")
    def nonempty_draft(self) -> Self:
        if not self.text and self.brief is None:
            raise ValueError("A blank draft needs a saved writing brief.")
        return self


class UpdateBrief(Input):
    expected_brief_version: int = Field(ge=0, strict=True)
    brief: WritingBrief


class AtVersion(Input):
    expected_version: int = Field(ge=1, strict=True)


class Revise(AtVersion, DraftText):
    text: str = Field(max_length=MAX_WRITING_TEXT_CHARS)
    title: str | None = Field(default=None, min_length=1, max_length=120)


class Decision(AtVersion):
    decision: Literal["accept", "reject"]


def create_writing_router(workspace: BrowserWorkspace, respond: Respond) -> APIRouter:
    router = APIRouter()

    @cache
    def discovery() -> DiscoveryService:
        return DiscoveryService(workspace)

    service = Writing(
        workspace.workspace, resolve_opportunity=lambda identifier: discovery().get(identifier)
    )

    def mutate[T](
        body: Input, scope: str, operation: str, execute: Callable[[], T]
    ) -> JSONResponse:
        payload = body.model_dump(mode="json", exclude={"action_id"})
        if isinstance(body, Create) and body.brief is None:
            payload.pop("brief")
        if (
            isinstance(body, (Create, UpdateBrief))
            and body.brief is not None
            and body.brief.limit_unit is None
        ):
            payload["brief"].pop("limit_unit", None)
        if isinstance(body, Revise) and body.title is None:
            payload.pop("title")
        if isinstance(body, DraftText):
            if body.rich_text is None:
                # Preserve the fingerprints of existing plain-text action receipts.
                payload.pop("rich_text")
            else:
                payload["rich_text"] = body.rich_text.model_dump(mode="json", exclude_unset=True)
        return respond(
            workspace.mutate(
                str(body.action_id),
                scope,
                operation,
                payload,
                execute,
            )
        )

    @router.get("/api/writing")
    def listing(
        limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0)
    ) -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": service.listing(limit, offset)}))

    @router.post("/api/writing")
    def create(body: Create) -> JSONResponse:
        return mutate(
            body,
            "writing",
            "create",
            lambda: service.create(body.title, body.text, body.rich_text, body.brief),
        )

    @router.get("/api/writing/{identifier}")
    def detail(identifier: UUID) -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": service.detail(identifier)}))

    @router.put("/api/writing/{identifier}")
    def revise(identifier: UUID, body: Revise) -> JSONResponse:
        return mutate(
            body,
            f"writing:{identifier}",
            "revise",
            lambda: service.revise(
                identifier, body.text, body.expected_version, body.rich_text, title=body.title
            ),
        )

    @router.put("/api/writing/{identifier}/brief")
    def update_brief(identifier: UUID, body: UpdateBrief) -> JSONResponse:
        return mutate(
            body,
            f"writing:{identifier}",
            "brief",
            lambda: service.update_brief(identifier, body.brief, body.expected_brief_version),
        )

    @router.post("/api/writing/{identifier}/proposals")
    def propose(identifier: UUID, body: AtVersion) -> JSONResponse:
        return mutate(
            body,
            f"writing:{identifier}",
            "propose",
            lambda: service.propose(identifier, body.expected_version),
        )

    @router.post("/api/writing/{identifier}/proposals/{proposal_id}/decision")
    def decide(identifier: UUID, proposal_id: UUID, body: Decision) -> JSONResponse:
        # Include proposal identity in the receipt scope, not just its draft.
        return mutate(
            body,
            f"writing:{identifier}:{proposal_id}",
            "decide",
            lambda: service.decide(identifier, proposal_id, body.expected_version, body.decision),
        )

    @router.get("/api/writing/{identifier}/versions/{version}")
    def version(identifier: UUID, version: int) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder({"ok": True, "data": service.version(identifier, version)})
        )

    @router.get("/api/writing/{identifier}/export")
    def export(
        identifier: UUID,
        version: str = Query(default="current", pattern=r"^(original|current|[1-9][0-9]{0,8})$"),
        format: Literal["txt", "docx", "pdf"] = "txt",
    ) -> Response:
        saved = service.version(identifier, version)
        if format == "txt":
            content = saved["text"].encode("utf-8")
        else:
            from study_abroad.application.writing_render import render_revision

            content = render_revision(json_object(saved), format)
        return Response(
            content,
            media_type=EXPORT_MEDIA_TYPES[format],
            headers={
                "Content-Disposition": (
                    f'attachment; filename="draft-{identifier}-v{saved["version"]}.{format}"'
                ),
            },
        )

    return router
