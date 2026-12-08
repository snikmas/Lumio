"""Same-origin local preparation only; no portal credentials or external-action endpoint."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Body
from fastapi.encoders import jsonable_encoder

from study_abroad.application.browser import safe_failure
from study_abroad.application.errors import WorkflowConflict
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


def create_portal_pilot_router(workspace, respond):
    router = APIRouter()

    def execute(operation, *, initialize=False):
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

    @router.get("/api/portal-pilot/route")
    def route():
        return {"ok": True, "data": public_route()}

    @router.post("/api/portal-pilot/applications")
    def start(body: StartPreparation):
        return execute(lambda service: service.start(body), initialize=True)

    @router.get("/api/applications/{application_id}/portal-preparation")
    def view(application_id: UUID):
        return execute(lambda service: service.view(application_id))

    @router.post("/api/applications/{application_id}/portal-preparation")
    def command(
        application_id: UUID,
        body: Annotated[
            SavePreparation | ReviewAction | ProgressAction | ReconcileAction | AwardPhaseAction,
            Body(discriminator="action"),
        ],
    ):
        return execute(lambda service: service.command(application_id, body))

    return router
