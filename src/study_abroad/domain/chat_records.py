"""Persisted chat metadata and replay receipt projections shared across layers."""

from typing import TypedDict

from study_abroad.domain.json_data import JsonObject


class SessionSummary(TypedDict):
    session_id: str
    title: str
    route: str
    status: str
    created_at: str
    updated_at: str
    error_code: str | None


class SessionInfo(SessionSummary):
    policy: JsonObject
    cloud_consent: int
    stop_requested: int
    consent_revision: int
    reservation: int
    turn_stop_requested: int
    title_source: str


class ActionReceipt(TypedDict):
    id: str
    operation: str
    state: str
    created_at: str
    result: JsonObject | None
