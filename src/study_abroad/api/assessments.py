"""Same-origin, receipt-protected assessment endpoints."""

from collections.abc import Callable
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.api.contracts import Respond
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.assessments import Assessments
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.domain.assessments import AssessmentKind


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID


class Preview(Input):
    kind: AssessmentKind
    opportunity_ids: list[UUID] = Field(default_factory=list, max_length=4)
    draft_id: UUID | None = None


class Selection(Input):
    expected_fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")


class Run(Selection):
    consent: bool = Field(strict=True)


def create_assessments_router(
    workspace: BrowserWorkspace,
    settings: RuntimeSettings,
    respond: Respond,
    *,
    service: Assessments | None = None,
) -> APIRouter:
    router = APIRouter()
    service = service or Assessments(workspace, settings)

    def mutate[T](
        body: Input, scope: str, operation: str, execute: Callable[[], T]
    ) -> JSONResponse:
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
    def preview(body: Preview) -> JSONResponse:
        return mutate(
            body,
            "assessments",
            "preview",
            lambda: service.preview(body.kind, body.opportunity_ids, body.draft_id),
        )

    @router.post("/api/assessments/{identifier}/run")
    def run(identifier: UUID, body: Run) -> JSONResponse:
        return mutate(
            body,
            f"assessment:{identifier}",
            "run",
            lambda: service.run(identifier, body.expected_fingerprint, body.consent),
        )

    @router.post("/api/assessments/{identifier}/cancel")
    def cancel(identifier: UUID, body: Selection) -> JSONResponse:
        return mutate(
            body,
            f"assessment:{identifier}",
            "cancel",
            lambda: service.cancel(identifier, body.expected_fingerprint),
        )

    @router.get("/api/assessments")
    def listing(
        kind: AssessmentKind | None = None,
        draft_id: UUID | None = None,
        limit: int = Query(default=20, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
    ) -> JSONResponse:
        return JSONResponse(
            jsonable_encoder(
                {
                    "ok": True,
                    "data": service.listing(
                        kind=kind, draft_id=draft_id, limit=limit, offset=offset
                    ),
                }
            )
        )

    @router.get("/api/assessments/{identifier}")
    def detail(identifier: UUID) -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": service.detail(identifier)}))

    return router
