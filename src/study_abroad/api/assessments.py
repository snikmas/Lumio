"""Same-origin, receipt-protected assessment endpoints."""

from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.application.assessments import Assessments
from study_abroad.domain.assessments import AssessmentKind


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class Preview(Input):
    kind: AssessmentKind
    opportunity_ids: list[UUID] = Field(default_factory=list, max_length=4)
    draft_id: UUID | None = None


class Run(Input):
    expected_fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    consent: bool = Field(strict=True)


def create_assessments_router(workspace, settings, respond, *, service=None):
    router = APIRouter()
    service = service or Assessments(workspace, settings)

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

    @router.post("/api/assessments/preview")
    def preview(body: Preview):
        return mutate(
            body,
            "assessments",
            "preview",
            lambda: service.preview(body.kind, body.opportunity_ids, body.draft_id),
        )

    @router.post("/api/assessments/{identifier}/run")
    def run(identifier: UUID, body: Run):
        return mutate(
            body,
            f"assessment:{identifier}",
            "run",
            lambda: service.run(identifier, body.expected_fingerprint, body.consent),
        )

    @router.get("/api/assessments")
    def listing(
        kind: AssessmentKind | None = None,
        draft_id: UUID | None = None,
        limit: int = Query(default=20, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
    ):
        return {
            "ok": True,
            "data": service.listing(kind=kind, draft_id=draft_id, limit=limit, offset=offset),
        }

    @router.get("/api/assessments/{identifier}")
    def detail(identifier: UUID):
        return {"ok": True, "data": service.detail(identifier)}

    return router
