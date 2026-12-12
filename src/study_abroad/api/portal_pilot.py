"""Same-origin local preparation only; no portal credentials or external-action endpoint."""

from collections.abc import Callable
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import Field, JsonValue, field_validator

from study_abroad.api.contracts import Respond
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.funding_rules import (
    FundingAction,
    FundingRulesView,
    check_funding_rules,
    confirm_funding_policy,
)
from study_abroad.application.hit_portal_route import public_route
from study_abroad.application.portal_pilot import (
    AwardPhaseAction,
    PortalPilot,
    ProgressAction,
    ReconcileAction,
    ReviewAction,
    SavePreparation,
    StartPreparation,
)
from study_abroad.domain.models import DomainModel


class ConfirmFundingPolicy(DomainModel):
    expected_version: int = Field(ge=1, strict=True)
    review_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    checked_official_source_and_scope: Literal[True]

    @field_validator("checked_official_source_and_scope", mode="before")
    @classmethod
    def explicit_source_review(cls, value: JsonValue) -> Literal[True]:
        if value is not True:
            raise ValueError("Explicit review of this rule and official scope is required.")
        return True


def create_portal_pilot_router(workspace: BrowserWorkspace, respond: Respond) -> APIRouter:
    router = APIRouter()

    def execute[T](
        operation: Callable[[PortalPilot], T], *, initialize: bool = False
    ) -> JSONResponse:
        try:
            with workspace.workflow(initialize=initialize) as workflow:
                data = operation(PortalPilot(workflow))
            return respond({"ok": True, "data": jsonable_encoder(data)})
        except WorkflowConflict as error:
            return respond(
                {"ok": False, "error": {"code": "portal_conflict", "message": str(error)}}
            )
        except ValueError as error:
            return respond(safe_failure(error))

    @router.get("/api/applications/{application_id}/funding-rules")
    def funding_rules(application_id: UUID, action: FundingAction = "applying") -> JSONResponse:
        def read(service: PortalPilot) -> FundingRulesView:
            with service.records.transaction(write=False) as tx:
                return check_funding_rules(tx, application_id, action)

        return execute(read)

    @router.post("/api/applications/{application_id}/funding-rules/confirm")
    def confirm_policy(application_id: UUID, body: ConfirmFundingPolicy) -> JSONResponse:
        def write(service: PortalPilot) -> FundingRulesView:
            with service.records.transaction() as tx:
                return confirm_funding_policy(
                    tx, application_id, body.expected_version, body.review_token
                )

        return execute(write)

    @router.get("/api/portal-pilot/route")
    def route() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": public_route()}))

    @router.post("/api/portal-pilot/applications")
    def start(body: StartPreparation) -> JSONResponse:
        return execute(lambda service: service.start(body), initialize=True)

    @router.get("/api/applications/{application_id}/portal-preparation")
    def view(application_id: UUID) -> JSONResponse:
        return execute(lambda service: service.view(application_id))

    @router.post("/api/applications/{application_id}/portal-preparation")
    def command(
        application_id: UUID,
        body: Annotated[
            SavePreparation | ReviewAction | ProgressAction | ReconcileAction | AwardPhaseAction,
            Body(discriminator="action"),
        ],
    ) -> JSONResponse:
        return execute(lambda service: service.command(application_id, body))

    return router
