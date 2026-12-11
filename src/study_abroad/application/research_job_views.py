"""Serialized research queue and worker projections."""

from __future__ import annotations

from study_abroad.application.preparation_views import PreparationData
from study_abroad.domain.json_data import JsonObject


class ResearchJobData(PreparationData, total=False):
    job_id: str
    chat_id: str
    workflow_id: str
    workflow_revision: int
    request_revision: int
    request: JsonObject
    configuration: JsonObject
    dispatch_prepared: bool
    opportunity_id: str | None
    session_route: str | None
    state: str
    action_key: str
    attempts: int
    result_ref: str | None
    clarification: JsonObject | None
    error_code: str | None
    created_at: str
    updated_at: str
    started_at: str | None
    finished_at: str | None
    manual_review_available: bool
    current_stage: str | None
    last_committed_stage: str | None
    workflow_phase: str
    result_application_id: str | None
    current_workflow_revision: int
    allowed_actions: list[str]
    dispatched_work_may_finish: bool
    failure: JsonObject
    preview: JsonObject
    jobs: list[ResearchJobData]
    idle: bool
    preparation: PreparationData
    job_details_refresh_required: bool
