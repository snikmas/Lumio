"""Typed host context and callable boundaries for model-visible tools."""

from collections.abc import Callable
from typing import Protocol, TypedDict
from uuid import UUID

from langchain_core.runnables import RunnableConfig
from pydantic import TypeAdapter

from study_abroad.domain.json_data import JsonObject as JsonObject

type PermissionCheck = Callable[[], None]


class PreferenceProposal(TypedDict):
    token: str
    operation: str
    patch: JsonObject
    expected_version: int
    confirmation: str


class RuntimeContext(TypedDict, total=False):
    thread_id: str | None
    preparation_action_id: str | None
    selected_application_id: str | None
    portal_turn_application_id: str | None
    workflow_binding_revision: int | None
    workflow_summary: JsonObject | None
    workflow_selection_required: bool
    saved_preparation_permission_check: PermissionCheck | None
    current_user_message: str
    fixture_preparation_command: str | None
    preference_proposal: PreferenceProposal | None
    eligibility_fact_confirmation: JsonObject | None
    direct_saved_preparation_control: bool


_CONTEXT = TypeAdapter(RuntimeContext)


def runtime_context(config: RunnableConfig) -> RuntimeContext:
    return _CONTEXT.validate_python(config.get("configurable", {}))


class SavedPreparationAccess(Protocol):
    def __call__(
        self,
        operation: str,
        arguments: JsonObject,
        *,
        action_id: str,
        caller_scope: str,
        selected_application_id: str | None,
        chat_id: str | None,
        expected_binding_revision: int | None,
        permission_check: PermissionCheck | None,
    ) -> JsonObject: ...


class PortalReviewAccess(Protocol):
    def __call__(
        self,
        *,
        selected_application_id: str | None,
        turn_application_id: str | None,
        chat_id: str | None,
        expected_binding_revision: int | None,
        permission_check: PermissionCheck | None,
    ) -> tuple[JsonObject, JsonObject | None]: ...


class InquiryDraftAccess(Protocol):
    def __call__(
        self,
        arguments: JsonObject,
        *,
        action_id: str | None,
        chat_id: str | None,
        selected_application_id: str | None,
        expected_binding_revision: int | None,
        permission_check: PermissionCheck | None,
    ) -> JsonObject: ...


type ReviewReader = Callable[[UUID, int], list[JsonObject]]
