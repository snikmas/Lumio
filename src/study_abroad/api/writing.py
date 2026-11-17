"""Local writing endpoints; no model or document upload processing."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.application.writing import Writing


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class Create(Input):
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=20000)


class AtVersion(Input):
    expected_version: int = Field(ge=1, strict=True)


class Revise(AtVersion):
    text: str = Field(min_length=1, max_length=20000)


class Decision(AtVersion):
    decision: Literal["accept", "reject"]


def create_writing_router(workspace, respond):
    router = APIRouter()
    service = Writing(workspace.workspace)

    def mutate(body, scope, operation, execute):
        return respond(
            workspace.mutate(
                str(body.action_id),
                scope,
                operation,
                body.model_dump(mode="json", exclude={"action_id"}),
                execute,
            )
        )

    @router.get("/api/writing")
    def listing(limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0)):
        return {"ok": True, "data": service.listing(limit, offset)}

    @router.post("/api/writing")
    def create(body: Create):
        return mutate(body, "writing", "create", lambda: service.create(body.title, body.text))

    @router.get("/api/writing/{identifier}")
    def detail(identifier: UUID):
        return {"ok": True, "data": service.detail(identifier)}

    @router.put("/api/writing/{identifier}")
    def revise(identifier: UUID, body: Revise):
        return mutate(
            body,
            f"writing:{identifier}",
            "revise",
            lambda: service.revise(identifier, body.text, body.expected_version),
        )

    @router.post("/api/writing/{identifier}/proposals")
    def propose(identifier: UUID, body: AtVersion):
        return mutate(
            body,
            f"writing:{identifier}",
            "propose",
            lambda: service.propose(identifier, body.expected_version),
        )

    @router.post("/api/writing/{identifier}/proposals/{proposal_id}/decision")
    def decide(identifier: UUID, proposal_id: UUID, body: Decision):
        # Include proposal identity in the receipt scope, not just its draft.
        return mutate(
            body,
            f"writing:{identifier}:{proposal_id}",
            "decide",
            lambda: service.decide(identifier, proposal_id, body.expected_version, body.decision),
        )

    @router.get("/api/writing/{identifier}/versions/{version}")
    def version(identifier: UUID, version: int):
        return {"ok": True, "data": service.version(identifier, version)}

    @router.get("/api/writing/{identifier}/export")
    def export(
        identifier: UUID,
        version: str = Query(default="current", pattern=r"^(original|current|[1-9][0-9]{0,8})$"),
    ):
        saved = service.version(identifier, version)
        return Response(
            saved["text"],
            media_type="text/plain; charset=utf-8",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="draft-{identifier}-v{saved["version"]}.txt"'
                ),
            },
        )

    return router
