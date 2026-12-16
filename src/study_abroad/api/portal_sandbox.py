"""Same-server, authenticated entry to fixed synthetic inputs in a temporary workspace."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, FastAPI
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import JsonValue, field_validator

from study_abroad.api.contracts import Respond
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_sandbox import PortalSandbox
from study_abroad.domain.models import DomainModel
from study_abroad.domain.portal_execution import ExecutionCommand


class StartSandbox(DomainModel):
    confirmed_synthetic_only: Literal[True]

    @field_validator("confirmed_synthetic_only", mode="before")
    @classmethod
    def explicit_confirmation(cls, value: JsonValue) -> Literal[True]:
        if value is not True:
            raise ValueError("Confirm the isolated synthetic exercise.")
        return True


def create_portal_sandbox_router(respond: Respond, *, enabled: bool) -> APIRouter:
    sandbox = PortalSandbox()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        try:
            yield
        finally:
            sandbox.close()

    router = APIRouter(lifespan=lifespan)

    @router.get("/api/portal-sandbox/status")
    def status() -> JSONResponse:
        return respond({"ok": True, "data": {"available": enabled, "mode": "synthetic_execution"}})

    @router.post("/api/portal-sandbox/start")
    def start(body: StartSandbox) -> JSONResponse:
        if not enabled:
            return respond(
                {
                    "ok": False,
                    "error": {
                        "code": "portal_conflict",
                        "message": "Portal sandbox requires fixture mode.",
                    },
                }
            )
        app_id, handoff_id = sandbox.start()
        return respond(
            {
                "ok": True,
                "data": {
                    "application_id": str(app_id),
                    "handoff_id": str(handoff_id),
                    "mode": "synthetic_execution",
                },
            }
        )

    @router.get("/api/portal-sandbox/{handoff_id}")
    def view(handoff_id: UUID) -> JSONResponse:
        if not enabled:
            return respond(
                {
                    "ok": False,
                    "error": {
                        "code": "portal_conflict",
                        "message": "Portal sandbox requires fixture mode.",
                    },
                }
            )
        try:
            execution = sandbox.view(handoff_id)
        except WorkflowConflict as error:
            return respond(
                {"ok": False, "error": {"code": "portal_conflict", "message": str(error)}}
            )
        return respond(
            {
                "ok": True,
                "data": {
                    "available": True,
                    "mode": "synthetic_execution",
                    "execution": jsonable_encoder(execution),
                },
            }
        )

    @router.post("/api/portal-sandbox")
    def command(body: ExecutionCommand) -> JSONResponse:
        if not enabled:
            return respond(
                {
                    "ok": False,
                    "error": {
                        "code": "portal_conflict",
                        "message": "Portal sandbox requires fixture mode.",
                    },
                }
            )
        try:
            result = sandbox.command(body)
        except WorkflowConflict as error:
            return respond(
                {"ok": False, "error": {"code": "portal_conflict", "message": str(error)}}
            )
        return respond({"ok": True, "data": jsonable_encoder(result)})

    return router
