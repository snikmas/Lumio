"""AI defaults use the containing browser app's same-origin/CSRF boundary."""

from uuid import UUID

from fastapi import APIRouter
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.api.contracts import Respond
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.browser import BrowserWorkspace


class SaveAISettings(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    action_id: UUID
    expected_version: int = Field(ge=0, strict=True)
    route: str = Field(min_length=1, max_length=120)


def create_settings_router(
    settings: RuntimeSettings, workspace: BrowserWorkspace, respond: Respond
) -> APIRouter:
    router = APIRouter()

    @router.get("/api/settings/ai")
    def get_settings() -> JSONResponse:
        return JSONResponse(jsonable_encoder({"ok": True, "data": settings.get()}))

    @router.put("/api/settings/ai")
    def save_settings(body: SaveAISettings) -> JSONResponse:
        return respond(
            workspace.mutate(
                str(body.action_id),
                "ai-settings",
                "save_default",
                body.model_dump(mode="json", exclude={"action_id"}),
                lambda: settings.save(body.route, body.expected_version),
            )
        )

    return router
