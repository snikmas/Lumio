"""Authenticated local public-source review controls; preview performs no writes."""

from collections.abc import Callable
from uuid import UUID

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from study_abroad.agent.chat import ChatError
from study_abroad.api.contracts import Respond
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    WorkflowConflict,
)
from study_abroad.application.manual_source_review import (
    ManualReviewInput,
    ManualReviewSave,
    ManualSourceReviews,
)
from study_abroad.application.preparation_workflows import PreparationWorkflowError


def create_manual_source_review_router(
    settings: RuntimeSettings, workspace: BrowserWorkspace, respond: Respond
) -> APIRouter:
    router = APIRouter()

    def invoke[T](chat: UUID, execute: Callable[[ManualSourceReviews], T]) -> JSONResponse:
        try:
            runtime = settings.for_chat(str(chat))
            runtime._session(str(chat))
            service = ManualSourceReviews(runtime.applications.path.parent)
            return respond({"ok": True, "data": execute(service)})
        except (
            ChatError,
            PreparationWorkflowError,
            ApplicationNotFound,
            ApplicationStorageError,
            WorkflowConflict,
            ValueError,
        ) as exc:
            return respond(safe_failure(exc))

    @router.get("/api/chats/{chat}/research-jobs/{job_id}/manual-review")
    def context(chat: UUID, job_id: UUID) -> JSONResponse:
        return invoke(chat, lambda service: service.context(chat, job_id))

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/manual-review/preview")
    def preview(chat: UUID, job_id: UUID, body: ManualReviewInput) -> JSONResponse:
        return invoke(chat, lambda service: service.preview(chat, job_id, body))

    @router.post("/api/chats/{chat}/research-jobs/{job_id}/manual-review/save")
    def save(chat: UUID, job_id: UUID, body: ManualReviewSave) -> JSONResponse:
        return invoke(chat, lambda service: service.save(chat, job_id, body))

    return router
