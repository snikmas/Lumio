"""Scoped preference reads and reviewable writes to the existing confirmed profile."""

import hashlib
import json
from typing import Literal

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.chat import ChatError
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.browser import safe_failure
from study_abroad.application.profile import PREFERENCE_FIELDS
from study_abroad.domain.profile import ProfileFields

PreferenceKey = Literal[
    "degree_goal", "subject_goal", "destinations", "intake_goal", "study_preferences", "budget"
]
PREFERENCE_OPERATIONS = {"update_preferences", "forget_preferences"}


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class ReadPreferences(Arguments):
    fields: list[PreferenceKey] = Field(min_length=1, max_length=6)


class UpdatePreferences(Arguments):
    patch: dict = Field(min_length=1, max_length=6)
    expected_version: int = Field(ge=0, strict=True)


class ForgetPreferences(ReadPreferences):
    expected_version: int = Field(ge=0, strict=True)


def preference_proposal(chat_id, operation, patch, expected_version):
    if operation not in PREFERENCE_OPERATIONS or not patch or not set(patch) <= PREFERENCE_FIELDS:
        raise ChatError("invalid_preference", "Choose reusable study preferences only.")
    checked = ProfileFields.model_validate(patch).model_dump(mode="json")
    payload = {"patch": {key: checked[key] for key in patch}, "expected_version": expected_version}
    token = hashlib.sha256(
        json.dumps([chat_id, operation, payload], sort_keys=True).encode()
    ).hexdigest()[:20]
    return {
        "token": token,
        "operation": operation,
        **payload,
        "confirmation": f"confirm preference {token}",
    }


def active_preference_proposal(chat_id, messages):
    """Resolve a retained active proposal using only the chat checkpoint."""
    for message in reversed(messages):
        if isinstance(message, HumanMessage) or (
            isinstance(message, AIMessage) and message.additional_kwargs.get("preference_review")
        ):
            break
        if isinstance(message, ToolMessage) and message.name in PREFERENCE_OPERATIONS:
            data = json.loads(message.content)
            proposal = data.get("data", {}).get("proposal")
            if data.get("ok") and isinstance(proposal, dict):
                version = proposal.get("expected_version")
                if (
                    type(version) is int
                    and version >= 0
                    and proposal
                    == preference_proposal(chat_id, message.name, proposal.get("patch"), version)
                ):
                    return message.id, proposal
            break
    return None, None


def trusted_context(config):
    context = config.get("configurable", {})
    permission = context.get("saved_preparation_permission_check")
    if not context.get("thread_id") or not callable(permission):
        raise ChatError("session_required", "Use preferences through a consented chat session.")
    permission()
    return context


def build_preference_tools(workspace):
    profile = workspace.profile

    def get_preferences(config: RunnableConfig, fields):
        try:
            trusted_context(config)
            return {"ok": True, "data": profile.preferences(fields)}
        except ChatError as error:
            return safe_failure(error)

    def change(config, patch, expected_version, operation):
        try:
            context = trusted_context(config)
            if (
                context.get("current_user_message", "").strip().casefold()
                == "cancel preference change"
            ):
                return {
                    "ok": True,
                    "data": {
                        "saved": False,
                        "cancelled": True,
                        "message": "Preference change cancelled. Nothing was saved.",
                    },
                }
            proposal = preference_proposal(context["thread_id"], operation, patch, expected_version)
            patch = proposal["patch"]
            payload = {"patch": patch, "expected_version": expected_version}
            # Only an exact new user confirmation of a trusted, retained proposal authorizes
            # a write. Source text, tool arguments, old user turns and model booleans do not.
            if not (
                context.get("current_user_message", "").strip() == proposal["confirmation"]
                and context.get("preference_proposal") == proposal
            ):
                if (
                    context.get("current_user_message", "")
                    .strip()
                    .startswith("confirm preference ")
                ):
                    raise ChatError(
                        "preference_confirmation_expired",
                        "This preference proposal "
                        "is no longer active. Review a new proposal before saving.",
                    )
                current = profile.preferences(list(patch))
                return {
                    "ok": True,
                    "data": {
                        "saved": False,
                        "proposal": proposal,
                        "current": current,
                        "message": "Review the proposed preference change and confirm to save it.",
                    },
                }
            if not context.get("preparation_action_id"):
                raise ChatError("session_required", "The preference action has no replay identity.")
            result = workspace.mutate(
                context["preparation_action_id"],
                f"preferences:{context['thread_id']}",
                operation,
                payload,
                lambda: profile.patch_preferences(patch, expected_version),
            )
            if result.get("ok"):
                result["data"].update(
                    saved=True,
                    operation=operation,
                    receipt_id=context["preparation_action_id"],
                    message=(
                        "Reusable preferences updated. Historical messages, logs, application "
                        "snapshots and submitted records are retained."
                    ),
                )
            return result
        except (ChatError, ValueError) as error:
            return safe_failure(error)

    def update_preferences(config: RunnableConfig, patch, expected_version):
        return change(config, patch, expected_version, "update_preferences")

    def forget_preferences(config: RunnableConfig, fields, expected_version):
        defaults = ProfileFields().model_dump(mode="json")
        return change(
            config, {key: defaults[key] for key in fields}, expected_version, "forget_preferences"
        )

    return [
        make_tool(
            name="get_preferences",
            description="Read only requested current confirmed preference fields from the shared "
            "profile when the user asks to recall or use them. No applicant facts/documents. "
            "Read again after changes; historical messages never supply current memory.",
            args_schema=ReadPreferences,
            func=get_preferences,
        ),
        make_tool(
            name="update_preferences",
            description="Propose a partial preference patch at the current profile version. "
            "Allowed fields: degree_goal, subject_goal, destinations, intake_goal, "
            "study_preferences, budget (amount/currency/period). Never extract applicant facts. "
            "Show proposed values and offer the preference confirmation control. The structured "
            "confirmation is a terminal fallback. Saves after the user "
            "sends that exact confirmation in a later turn; repeat identical proposal arguments.",
            args_schema=UpdatePreferences,
            func=update_preferences,
        ),
        make_tool(
            name="forget_preferences",
            description="Propose forgetting named reusable preference fields at the current "
            "profile version. Requires the returned exact confirmation in a later turn. "
            "Clears only reusable preferences; historical chats and application snapshots remain.",
            args_schema=ForgetPreferences,
            func=forget_preferences,
        ),
    ]
