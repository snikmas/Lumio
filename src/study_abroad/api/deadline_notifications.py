"""Deadline notifications in the protected local browser API."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import Field

from study_abroad.agent.chat import ChatError
from study_abroad.application.browser import safe_failure
from study_abroad.application.deadline_notifications import (
    DeadlineNotifications,
    NotificationSettings,
)
from study_abroad.domain.models import DomainModel


class NotificationAction(DomainModel):
    action: Literal["read", "dismiss"]


class WatchAction(DomainModel):
    watch: bool = Field(strict=True)


def create_deadline_notifications_router(workspace):
    router = APIRouter(prefix="/api/deadline-notifications")
    service = DeadlineNotifications(workspace)

    def respond(operation, *args, **kwargs):
        try:
            return {"ok": True, "data": jsonable_encoder(operation(*args, **kwargs))}
        except ChatError as error:
            status = 422 if error.code == "invalid_quiet_hours" else 404
            return JSONResponse(safe_failure(error), status_code=status)

    @router.get("")
    def inbox():
        return respond(service.inbox)

    @router.patch("/settings")
    def update_settings(data: NotificationSettings):
        return respond(service.update_settings, data.model_dump(exclude_unset=True))

    @router.patch("/watch/{saved_id}")
    def update_watch(saved_id: UUID, data: WatchAction):
        return respond(service.update_watch, saved_id, watch=data.watch)

    @router.patch("/{notification_id}")
    def update_item(notification_id: UUID, data: NotificationAction):
        return respond(service.update_item, notification_id, action=data.action)

    return router
