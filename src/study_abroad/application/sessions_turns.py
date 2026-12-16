"""Turns operations behind the ChatSessions interface."""

from __future__ import annotations

import sqlite3
from contextlib import nullcontext
from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import UUID

from langchain_core.messages import AIMessage, AnyMessage, HumanMessage
from langgraph.errors import GraphRecursionError
from langgraph.graph.state import CompiledStateGraph
from pydantic import ValidationError

from study_abroad.agent.chat import ChatError, ChatState
from study_abroad.application.diagnostics import report_unexpected
from study_abroad.application.file_review import FileReview
from study_abroad.application.session_views import (
    ChatView,
    retained_state,
)
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.persistence.sessions import session_id
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.tracing import Step

type ChatGraph = CompiledStateGraph[ChatState, None, ChatState, ChatState]


if TYPE_CHECKING:
    from study_abroad.application import sessions as _module


def send(
    self: _module.ChatSessions,
    identifier: str,
    message: str,
    *,
    expected_context: str | None = None,
    catalogue_reference: object = None,
    reply_language: str | None = None,
    message_id: str | None = None,
    file_review: FileReview | JsonObject | None = None,
) -> ChatView:
    if message_id is not None:
        try:
            if not isinstance(message_id, str):
                raise ValueError
            message_id = str(UUID(message_id))
        except (ValueError, TypeError, AttributeError):
            raise ChatError("invalid_message_id", "A message ID must be a UUID.") from None
    if not isinstance(message, str) or not 1 <= len(message.strip()) <= 20_000:
        raise ChatError("invalid_message", "A message must contain 1 to 20000 characters.")
    if file_review is not None:
        from study_abroad.application.sessions_file_review import send_file_review

        if catalogue_reference is not None:
            raise ChatError(
                "invalid_request", "File questions cannot also carry catalogue context."
            )
        try:
            review = FileReview.model_validate(file_review)
        except ValidationError:
            raise ChatError(
                "invalid_request", "Approve 1 to 3 exact file versions for this question."
            ) from None
        return send_file_review(
            self,
            identifier,
            message,
            review,
            expected_context=expected_context,
            reply_language=reply_language,
            message_id=message_id,
        )
    with (
        self.tracing.turn(identifier, inputs={"messages": [{"role": "user", "content": message}]})
        if self.tracing
        else nullcontext()
    ) as trace:
        view = self._run(
            identifier,
            message=message,
            expected_context=expected_context,
            catalogue_reference=catalogue_reference,
            reply_language=reply_language,
            message_id=message_id,
        )
        self._trace_reply(trace, view)
        return view


def continue_pending(
    self: _module.ChatSessions, identifier: str, *, expected_context: str | None = None
) -> ChatView:
    with (
        self.tracing.turn(identifier, inputs={"action": "continue"})
        if self.tracing
        else nullcontext()
    ) as trace:
        view = self._run(identifier, message=None, expected_context=expected_context)
        self._trace_reply(trace, view)
        return view


def _trace_reply(trace: Step | None, view: ChatView) -> None:
    if trace and view["messages"]:
        last = view["messages"][-1]
        if last["type"] == "ai" and not last["data"].get("tool_calls"):
            trace.output({"messages": [{"role": "assistant", "content": last["data"]["content"]}]})


def _run(
    self: _module.ChatSessions,
    identifier: str,
    *,
    message: str | None,
    expected_context: str | None = None,
    catalogue_reference: object = None,
    reply_language: str | None = None,
    message_id: str | None = None,
) -> ChatView:
    identifier = session_id(identifier)
    with self.store.claim(identifier):
        info = self._session(identifier)
        revision = info["consent_revision"]
        if self.route != "fixture" and not info["cloud_consent"]:
            raise ChatError(
                "cloud_consent_required",
                f"Confirm sending this chat's messages and tool results to {self.route}.",
            )
        reserved = bool(info["reservation"])

        def record_first_turn(messages: list[AnyMessage]) -> None:
            # Sync invocation checkpoints the input before the model node starts.
            nonlocal reserved
            if reserved or info["title"] in {"New chat", "新对话"}:
                reserved = not self._accept_reservation(identifier, messages)

        with self._graph(
            identifier,
            consent_revision=revision,
            on_model_start=record_first_turn,
            foreground=True,
        ) as (graph, config):
            snapshot = graph.get_state(config)
            self._check_context(identifier, snapshot, expected_context, consent_revision=revision)
            if message_id is not None and any(
                item.id == message_id for item in retained_state(snapshot).get("messages", [])
            ):
                raise ChatError("duplicate_message_id", "This message ID is already checkpointed.")
            if message is not None and snapshot.next:
                raise ChatError(
                    "pending_turn", "Continue or stop pending work before a new message."
                )
            if message is None and not snapshot.next:
                raise ChatError("no_pending_turn", "This chat has no pending work to continue.")
            if (
                message is None
                and not info["stop_requested"]
                and not info["turn_stop_requested"]
                and info["error_code"] == "turn_limit"
            ):
                raise ChatError(info["error_code"], "Stop this turn before a new request or chat.")
            if (
                message is not None
                and info["stop_requested"]
                and not self.store.clear_stop(
                    identifier, expected_updated_at=info["updated_at"], include_turn=True
                )
            ):
                raise ChatError("session_stopped", "Another Stop arrived before dispatch.")
            if (
                message is not None
                and not info["stop_requested"]
                and info["turn_stop_requested"]
                and not self.store.clear_turn_stop(
                    identifier, expected_updated_at=info["updated_at"]
                )
            ):
                raise ChatError("session_stopped", "Another Stop arrived before dispatch.")
            metadata: JsonObject = {
                "created_at": datetime.now(UTC).isoformat(),
                # Host-owned turn selection; never inherited from model/source instructions.
                "portal_review_application_id": retained_state(snapshot).get(
                    "selected_application_id"
                ),
            }
            if reply_language == "en":
                metadata["reply_language"] = "en"
            if catalogue_reference is not None:
                if self.catalogue_reference_resolver is None:
                    raise ChatError("catalogue_unavailable", "This chat has no catalogue.")
                metadata["catalogue_reference"] = json_object(
                    self.catalogue_reference_resolver(catalogue_reference)
                )
            if self.preparation_tasks:
                self.preparation_tasks.recover_interrupted(identifier)
            # Do not erase a concurrent stop request received after ownership
            # was acquired but before model/tool dispatch begins.
            self.store.update(
                identifier,
                status="running",
                stop_requested=None,
                expected_consent_revision=revision,
            )
            try:
                graph.invoke(
                    {
                        "messages": [
                            HumanMessage(content=message, additional_kwargs=metadata, id=message_id)
                        ],
                        "model_steps": 0,
                        "local_change": None,
                        "context_recovery": False,
                    }
                    if message is not None
                    else {"messages": [], "context_recovery": True}
                    if info["error_code"] == "context_limit"
                    else None,
                    config,
                    durability="sync",
                )
            except (ChatError, ProviderError) as error:
                if error.code in {
                    "session_stopped",
                    "cloud_consent_required",
                    "consent_conflict",
                }:
                    self._settle_stopped(graph, config)
                    self.store.finish_turn(identifier, pending=False)
                    if error.code == "session_stopped":
                        return self.view(identifier)
                self.store.update(
                    identifier, status="error", error_code=error.code, stop_requested=None
                )
                raise ChatError(error.code, str(error)) from None
            except GraphRecursionError:
                self.store.update(
                    identifier, status="error", error_code="turn_limit", stop_requested=None
                )
                raise ChatError("turn_limit", "Turn reached its execution limit.") from None
            except KeyboardInterrupt:
                self.store.update(
                    identifier, status="pending", error_code="interrupted", stop_requested=None
                )
                raise
            except (sqlite3.Error, OSError):
                self.store.update(
                    identifier,
                    status="error",
                    error_code="session_storage_error",
                    stop_requested=None,
                )
                raise ChatError(
                    "session_storage_error",
                    "Chat persistence failed; inspect saved history before retrying.",
                ) from None
            except Exception as error:
                report_unexpected("chat_turn", error)
                # Retain the pending checkpoint, never claim a reply or save.
                self.store.update(
                    identifier, status="error", error_code="turn_failed", stop_requested=None
                )
                raise ChatError(
                    "turn_failed", "Turn failed; inspect saved history before retrying."
                ) from None
            finally:
                if reserved:
                    record_first_turn(retained_state(graph.get_state(config)).get("messages", []))
            completed = graph.get_state(config)
            if not completed.next and self.route != "fixture":
                title = next(
                    (
                        item.additional_kwargs.get("conversation_title")
                        for item in retained_state(completed).get("messages", [])
                        if isinstance(item, AIMessage)
                        and item.additional_kwargs.get("conversation_title")
                    ),
                    None,
                )
                if title:
                    self.store.save_generated_title(identifier, title)
            self.store.finish_turn(identifier, pending=bool(completed.next))
    return self.view(identifier)
