"""Typed sourced reminder and inbox projections."""

from __future__ import annotations

from typing import TYPE_CHECKING, NotRequired, TypedDict

if TYPE_CHECKING:
    from study_abroad.application.deadline_notifications import NotificationSettings


class NotificationItem(TypedDict):
    id: str
    application_id: str | None
    saved_id: str | None
    funding_opportunity_id: str | None
    kind: str
    event: str
    due_at: str
    source_calendar_timezone: str | None
    source_url: str
    title: str
    days_remaining: int | None
    presentation_allowed: bool
    provisional: NotRequired[bool]
    read: NotRequired[bool]


class NotificationInbox(TypedDict):
    items: list[NotificationItem]
    unread_count: int
    settings: NotificationSettings
    quiet_now: bool
    watched_saved_ids: list[str]
