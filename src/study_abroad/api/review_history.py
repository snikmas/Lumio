"""Local applicant controls for a single Wren document review."""

from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.review_history import Removal, review_history


def create_review_history_router(settings: RuntimeSettings) -> APIRouter:
    router = APIRouter()
    path = "/api/chats/{identifier}/file-reviews/{question_id}"

    @router.get(path)
    def preview(identifier: UUID, question_id: UUID) -> JSONResponse:
        result = review_history(
            BrowserWorkspace(settings.for_chat(str(identifier))), str(identifier), str(question_id)
        )
        return JSONResponse(
            {"ok": True, "data": result.model_dump(mode="json") if result else None}
        )

    @router.post(path + "/remove")
    def remove(identifier: UUID, question_id: UUID, body: Removal) -> JSONResponse:
        review_history(
            BrowserWorkspace(settings.for_chat(str(identifier))),
            str(identifier),
            str(question_id),
            body,
        )
        return JSONResponse({"ok": True, "data": {"removed": body.part}})

    return router
