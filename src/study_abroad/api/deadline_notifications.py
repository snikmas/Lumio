"""Deadline notifications in the protected local browser API."""

from collections.abc import Callable
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import Field, StrictBool

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import BrowserWorkspace, safe_failure
from study_abroad.application.deadline_notifications import (
    DeadlineNotifications,
    NotificationSettings,
)
from study_abroad.application.errors import ApplicationNotFound, WorkflowConflict
from study_abroad.application.hit_portal_route import deadline_sources, provisional_date
from study_abroad.domain.models import DomainModel


class NotificationAction(DomainModel):
    action: Literal["read", "dismiss"]


class WatchAction(DomainModel):
    watch: bool = Field(strict=True)


class DeadlineConfirmation(DomainModel):
    expected_version: int = Field(ge=1, strict=True)
    evidence_id: UUID
    date_text: str = Field(alias="date", pattern=r"^\d{4}-\d{2}-\d{2}$")
    time_text: str = Field(alias="time", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$")
    timezone: str = Field(min_length=1, max_length=100, strict=True)
    applicant_confirmed: StrictBool


def create_deadline_notifications_router(workspace: BrowserWorkspace) -> APIRouter:
    router = APIRouter(prefix="/api/deadline-notifications")
    service = DeadlineNotifications(workspace)

    def respond[**P, T](
        operation: Callable[P, T], *args: P.args, **kwargs: P.kwargs
    ) -> JSONResponse:
        try:
            return JSONResponse(jsonable_encoder({"ok": True, "data": operation(*args, **kwargs)}))
        except ChatError as error:
            status = 422 if error.code == "invalid_quiet_hours" else 404
            return JSONResponse(safe_failure(error), status_code=status)

    @router.get("", response_model=None)
    def inbox() -> JSONResponse:
        return respond(service.inbox)

    @router.get("/applications/{application_id}", response_model=None)
    def application_deadline(application_id: UUID) -> JSONResponse:
        if not workspace.applications.path.exists():
            raise ApplicationNotFound("Application was not found.")
        with workspace.workflow() as workflow, workflow.records.transaction(write=False) as tx:
            app = tx.application(application_id)
            state = tx.preparation(application_id)
            view = {
                "application_id": app.application_id,
                "version": app.version,
                "target": app.draft.target,
                "deadline": state.deadline,
                "deadline_timezone": state.deadline_timezone,
                "deadline_evidence_id": state.deadline_evidence_id,
                "deadline_needs_review": state.deadline_needs_review,
                "evidence": deadline_sources(app),
                "provisional_date": provisional_date(app) if state.deadline is None else None,
                "application_kind": app.draft.application_kind,
            }
        return JSONResponse(jsonable_encoder({"ok": True, "data": jsonable_encoder(view)}))

    @router.put("/applications/{application_id}", response_model=None)
    def confirm_application_deadline(
        application_id: UUID, data: DeadlineConfirmation
    ) -> JSONResponse:
        if not workspace.applications.path.exists():
            raise ApplicationNotFound("Application was not found.")
        try:
            with workspace.workflow() as workflow:
                workflow.confirm_local_application_deadline(application_id, **data.model_dump())
        except WorkflowConflict:
            raise
        except ValueError as error:
            return JSONResponse(safe_failure(error), status_code=422)
        return JSONResponse(
            jsonable_encoder({"ok": True, "data": {"application_id": application_id}})
        )

    @router.patch("/settings", response_model=None)
    def update_settings(data: NotificationSettings) -> JSONResponse:
        return respond(service.update_settings, data.model_dump(exclude_unset=True))

    @router.patch("/watch/{saved_id}", response_model=None)
    def update_watch(saved_id: UUID, data: WatchAction) -> JSONResponse:
        return respond(service.update_watch, saved_id, watch=data.watch)

    @router.patch("/{notification_id}", response_model=None)
    def update_item(notification_id: UUID, data: NotificationAction) -> JSONResponse:
        return respond(service.update_item, notification_id, action=data.action)

    return router
