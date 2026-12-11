"""Resumable chats with explicit continuation and separate application storage."""

import hashlib
import json
import sqlite3
from contextlib import contextmanager, nullcontext
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage, messages_to_dict
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.errors import GraphRecursionError
from langsmith import tracing_context

from study_abroad.agent.chat import ChatError, build_chat_graph
from study_abroad.application.diagnostics import report_unexpected
from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.infrastructure.persistence.sessions import SessionStore, session_id
from study_abroad.infrastructure.private_files import private_file, private_sidecars
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.providers.execution import provider_execution


class ChatSessions:
    def __init__(
        self,
        *,
        directory: Path,
        model,
        tools,
        applications,
        route: str,
        policy: dict,
        interrupt_after: list[str] | None = None,
        tracing=None,
        preparation_tasks=None,
        preference_context=None,
        catalogue_reference_resolver=None,
    ):
        self.store = SessionStore(directory)
        self.model = model
        self.tools = tools
        self.applications = applications
        self.route = route
        self.policy = policy
        self.interrupt_after = interrupt_after
        self.tracing = tracing
        self.preparation_tasks = preparation_tasks
        self.preference_context = preference_context
        self.catalogue_reference_resolver = catalogue_reference_resolver

    def create(self, title="New chat", *, cloud_consent=False, reservation_id=None):
        return self.store.create(
            title=title,
            route=self.route,
            policy=self.policy,
            cloud_consent=cloud_consent,
            reservation_id=reservation_id,
        )

    def list(self):
        return self.store.list()

    def browser_summaries(self, *, application_id: str | None = None):
        """Read the persisted selection without opening each chat on its model route."""
        rows = self.store.list(limit=None if application_id is not None else 50)
        if not rows:
            return []
        with self._checkpointer() as saver:
            for row in rows:
                checkpoint = saver.get_tuple({"configurable": {"thread_id": row["session_id"]}})
                row["selected_application_id"] = (
                    checkpoint.checkpoint["channel_values"].get("selected_application_id")
                    if checkpoint
                    else None
                )
        if application_id is not None:
            return [row for row in rows if row["selected_application_id"] == application_id]
        return rows

    def _session(self, identifier: str):
        info = self.store.get(identifier)
        if info["route"] != self.route or info["policy"] != self.policy:
            raise ChatError(
                "session_mode_mismatch",
                "Resume this chat with its original model and source configuration.",
            )
        return info

    def _stop_requested(
        self, identifier: str, expected_consent_revision=None, *, foreground=False
    ) -> bool:
        info = self._session(identifier)
        if info["stop_requested"] or (foreground and info["turn_stop_requested"]):
            return True
        if self.route != "fixture" and not info["cloud_consent"]:
            raise ChatError(
                "cloud_consent_required", "Cloud context consent is not active for this chat."
            )
        if expected_consent_revision is not None and (
            info["consent_revision"] != expected_consent_revision
        ):
            raise ChatError("consent_conflict", "Chat permission changed during this turn.")
        return False

    def compile_graph(
        self, *, checkpointer=None, stop_requested=lambda: False, on_model_start=None
    ):
        return build_chat_graph(
            model=self.model,
            preference_context=self.preference_context,
            tools=self.tools,
            checkpointer=checkpointer,
            stop_requested=stop_requested,
            on_model_start=on_model_start,
            fixture_commands=self.route == "fixture",
            interrupt_after=self.interrupt_after,
            select_application=(
                self.preparation_tasks.select_application if self.preparation_tasks else None
            ),
            workflow_context=(
                (lambda chat_id: self.preparation_tasks.context(chat_id, recovery_allowed=True))
                if self.preparation_tasks
                else None
            ),
        )

    @contextmanager
    def _graph(
        self,
        identifier: str,
        *,
        expected_configuration=None,
        consent_revision=None,
        on_model_start=None,
        foreground=False,
    ):
        identifier = session_id(identifier)
        if expected_configuration is None:
            self._session(identifier)
        else:
            info = self.store.get(identifier)
            if (info["route"], info["policy"]) != expected_configuration:
                raise ChatError("context_conflict", "Chat configuration changed; reload it.")
        with self._checkpointer() as saver:

            def stop_requested():
                return self._stop_requested(identifier, consent_revision, foreground=foreground)

            def permission():
                if stop_requested():
                    raise ChatError("session_stopped", "Work stopped before publishing.")

            graph = self.compile_graph(
                checkpointer=saver,
                stop_requested=stop_requested,
                on_model_start=on_model_start,
            )
            # Only our explicit, redacted recorder may export chat content.
            from study_abroad.application.preparation_graph import preparation_execution

            with (
                tracing_context(enabled=False),
                preparation_execution(saver, stop_requested),
                provider_execution(permission),
            ):
                yield (
                    graph,
                    {
                        "configurable": {
                            "thread_id": identifier,
                            "saved_preparation_permission_check": permission,
                        },
                        "recursion_limit": 24,
                    },
                )

    @contextmanager
    def _checkpointer(self):
        path = self.store.checkpoints
        try:
            private_file(path)
            private_sidecars(path)
            connection = sqlite3.connect(path, check_same_thread=False, timeout=5)
            try:
                serde = JsonPlusSerializer(pickle_fallback=False, allowed_msgpack_modules=None)
                saver = SqliteSaver(connection, serde=serde)
                saver.setup()
                private_sidecars(path)

                yield saver
            finally:
                connection.close()
                private_sidecars(path)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "session_storage_error", "Chat checkpoints could not be accessed."
            ) from None

    @staticmethod
    def context_revision(snapshot, context, consent_revision):
        messages = snapshot.values.get("messages", [])
        summary = context.get("workflow_summary") or {}
        value = [
            snapshot.values.get("selected_application_id"),
            snapshot.values.get("workflow_selection_required", False),
            context.get("active_workflow_id"),
            context.get("workflow_binding_revision", 0),
            summary.get("workflow_revision"),
            messages[-1].id if messages else None,
            consent_revision,
        ]
        return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()

    def _check_context(self, identifier, snapshot, expected, *, consent_revision=None):
        context = self.preparation_tasks.context(identifier) if self.preparation_tasks else {}
        if expected is not None:
            if consent_revision is None:
                consent_revision = self._session(identifier)["consent_revision"]
            if expected != self.context_revision(snapshot, context, consent_revision):
                raise ChatError("context_conflict", "Chat context changed; reload before acting.")
        return context

    def _accept_reservation(self, identifier, messages, work_title=None):
        for message in messages:
            if isinstance(message, HumanMessage) and isinstance(message.content, str):
                self.store.accept_reservation(identifier, message.content)
                return True
        if work_title is not None:
            self.store.accept_reservation(identifier, work_title)
            return True
        return False

    @staticmethod
    def _workflow_title(context):
        if context.get("active_workflow_id") is None:
            return None
        return (context.get("workflow_summary") or {}).get("label") or "申请准备"

    def _turn_progress(self, snapshot):
        """Project retained current-turn facts, not dispatch or business-effect guarantees."""
        messages = snapshot.values.get("messages", [])
        start = next(
            (index for index in range(len(messages) - 1, -1, -1)
             if isinstance(messages[index], HumanMessage)),
            None,
        )
        if start is None:
            return None
        pending = tuple(snapshot.next)
        stage = {(): "none", ("model",): "model", ("tools",): "tool"}.get(pending, "unknown")
        progress = {
            "current_human_message_id": messages[start].id,
            "pending_stage": stage,
            "successful_tool_results": 0,
            "failed_tool_results": 0,
            "unknown_tool_results": 0,
            "last_tool": None,
            "final_answer_retained": False,
        }
        allowed_names = {tool.name for tool in self.tools}
        for index in range(start + 1, len(messages)):
            message = messages[index]
            if isinstance(message, ToolMessage):
                try:
                    result = json.loads(message.content)
                except (TypeError, ValueError):
                    result = None
                ok = result.get("ok") if isinstance(result, dict) else None
                outcome = "unknown"
                if ok is True:
                    progress["successful_tool_results"] += 1
                    outcome = "success"
                elif ok is False:
                    progress["failed_tool_results"] += 1
                    error = result.get("error")
                    outcome = (
                        "cancelled"
                        if isinstance(error, dict) and error.get("code") == "cancelled"
                        else "failed"
                    )
                else:
                    progress["unknown_tool_results"] += 1
                progress["last_tool"] = {
                    "name": message.name if message.name in allowed_names else None,
                    "outcome": outcome,
                }
            elif isinstance(message, AIMessage) and not message.tool_calls and message.content:
                progress["final_answer_retained"] = True
        return progress

    def view(self, identifier: str):
        identifier = session_id(identifier)
        info = self._session(identifier)
        with self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
        messages = snapshot.values.get("messages", [])
        context = {}
        if self.preparation_tasks:
            try:
                with self.store.observe(identifier):
                    context = self.preparation_tasks.context(identifier, recovery_allowed=True)
            except ChatError as error:
                if error.code != "session_busy":
                    raise
                context = self.preparation_tasks.context(identifier)
        selected = snapshot.values.get("selected_application_id")
        if info["reservation"] and self._accept_reservation(
            identifier,
            messages,
            self._workflow_title(context) or ("申请准备" if selected else None),
        ):
            info = self._session(identifier)
        status = info["status"]
        if status == "running":
            # No replay merely to inspect an interrupted chat.
            status = "pending" if snapshot.next else "idle"
        return {
            **context,
            "context_revision": self.context_revision(snapshot, context, info["consent_revision"]),
            "cloud_consent": bool(info["cloud_consent"]),
            "consent_revision": info["consent_revision"],
            "reservation": bool(info["reservation"]),
            "session_id": identifier,
            "title": info["title"],
            "route": info["route"],
            "status": status,
            "error_code": info["error_code"],
            "pending": list(snapshot.next),
            "selected_application_id": selected,
            "workflow_selection_required": snapshot.values.get(
                "workflow_selection_required", False
            ),
            "messages": messages_to_dict(messages),
            **({"turn_progress": progress} if (progress := self._turn_progress(snapshot)) else {}),
        }

    def consent(self, identifier: str, *, granted: bool):
        identifier = session_id(identifier)
        self._session(identifier)
        # Consent is metadata, not graph state. Revocation can block the next
        # dispatch even while a different process owns the current turn.
        self.store.consent(identifier, route=self.route, policy=self.policy, granted=granted)

        if not granted:
            self._cancel_research_jobs(identifier, code="cloud_consent_revoked")

    def grant_consent(
        self, identifier: str, *, expected_route, expected_revision, expected_context
    ):
        """Bind browser approval to the route, permission revision, and disclosed chat state."""
        identifier = session_id(identifier)
        with self.store.claim(identifier):
            info = self._session(identifier)
            if (info["route"], info["consent_revision"]) != (expected_route, expected_revision):
                raise ChatError("consent_conflict", "Chat permission changed; reload consent.")
            with self._graph(identifier) as (graph, config):
                snapshot = graph.get_state(config)
                context = self._check_context(
                    identifier, snapshot, expected_context, consent_revision=expected_revision
                )
                revision = self.store.consent(
                    identifier,
                    route=self.route,
                    policy=self.policy,
                    granted=True,
                    expected_revision=expected_revision,
                )
                return {
                    "granted": True,
                    "route": self.route,
                    "consent_revision": revision,
                    "context_revision": self.context_revision(snapshot, context, revision),
                }

    def transition_route(self, identifier: str, *, expected_route: str, cloud_consent=False):
        """Explicitly select this runtime's route; never invoke or rewrite checkpoints.

        Only a model-boundary or idle chat may move. Source mode/hosts and runtime
        policy stay fixed; search may be deliberately disabled. Existing research
        keeps its original policy/provenance and still requires explicit refresh.
        """
        identifier = session_id(identifier)
        if cloud_consent is not True:
            raise ChatError(
                "cloud_consent_required",
                f"Confirm sending this chat's messages and tool results to {self.route}.",
            )
        live_routes = {
            "deepseek:deepseek-flash:high",
            "codex-subscription:gpt-6-luna:high",
            "codex-subscription:gpt-6.1-sol:high",
        }
        with self.store.claim(identifier):
            info = self.store.get(identifier)
            if info["route"] != expected_route or info["route"] == self.route:
                raise ChatError(
                    "session_mode_mismatch", "Select the current, different source route."
                )
            old_policy, new_policy = dict(info["policy"]), dict(self.policy)
            old_search = old_policy.pop("search_provider", "none")
            new_search = new_policy.pop("search_provider", "none")
            if (
                info["route"] not in live_routes
                or self.route not in live_routes
                or old_policy.get("mode") != "live"
                or old_policy != new_policy
                or (new_search != old_search and new_search != "none")
            ):
                raise ChatError(
                    "session_mode_mismatch",
                    "Keep the same live source hosts and policy; only search can be disabled.",
                )
            if info["stop_requested"]:
                raise ChatError("stopped", "Resolve the explicit Stop before switching routes.")
            with self._graph(
                identifier, expected_configuration=(info["route"], info["policy"])
            ) as (graph, config):
                if tuple(graph.get_state(config).next) not in {(), ("model",)}:
                    raise ChatError(
                        "pending_turn",
                        "Complete or explicitly stop pending tools before switching.",
                    )
            if not self.preparation_tasks:
                raise ChatError(
                    "invalid_command", "Route transition requires the workspace runtime."
                )
            # The write reservation excludes enqueue/retry and worker claims as
            # well as concurrent direct preparation actions during the transition.
            with self.preparation_tasks.repository.transaction() as tx:
                if tx.active_chat_job(UUID(identifier)):
                    raise ChatError(
                        "research_job_busy", "Resolve active research jobs before switching."
                    )
                self.store.transition_route(info, route=self.route, policy=self.policy)
        return self.view(identifier)

    def _cancel_research_jobs(self, identifier, *, code="stopped"):
        if self.preparation_tasks:
            from study_abroad.application.research_jobs import ResearchJobs

            ResearchJobs(self.applications.path.parent).cancel_origin(identifier, code=code)

    def send(
        self,
        identifier: str,
        message: str,
        *,
        expected_context=None,
        catalogue_reference=None,
        reply_language=None,
        message_id: str | None = None,
    ):
        if message_id is not None:
            try:
                if not isinstance(message_id, str):
                    raise ValueError
                message_id = str(UUID(message_id))
            except (ValueError, TypeError, AttributeError):
                raise ChatError("invalid_message_id", "A message ID must be a UUID.") from None
        if not isinstance(message, str) or not 1 <= len(message.strip()) <= 20_000:
            raise ChatError("invalid_message", "A message must contain 1 to 20000 characters.")
        with (
            self.tracing.turn(
                identifier, inputs={"messages": [{"role": "user", "content": message}]}
            )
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

    def continue_pending(self, identifier: str, *, expected_context=None):
        with (
            self.tracing.turn(identifier, inputs={"action": "continue"})
            if self.tracing
            else nullcontext()
        ) as trace:
            view = self._run(identifier, message=None, expected_context=expected_context)
            self._trace_reply(trace, view)
            return view

    @staticmethod
    def _trace_reply(trace, view):
        if trace and view["messages"]:
            last = view["messages"][-1]
            if last["type"] == "ai" and not last["data"].get("tool_calls"):
                trace.output(
                    {"messages": [{"role": "assistant", "content": last["data"]["content"]}]}
                )

    def _run(
        self,
        identifier: str,
        *,
        message: str | None,
        expected_context=None,
        catalogue_reference=None,
        reply_language=None,
        message_id=None,
    ):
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

            def record_first_turn(messages):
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
                self._check_context(
                    identifier, snapshot, expected_context, consent_revision=revision
                )
                if message_id is not None and any(
                    item.id == message_id for item in snapshot.values.get("messages", [])
                ):
                    raise ChatError(
                        "duplicate_message_id", "This message ID is already checkpointed."
                    )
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
                    and info["error_code"] in {"turn_limit", "context_limit"}
                ):
                    raise ChatError(
                        info["error_code"], "Stop this turn before a new request or chat."
                    )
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
                metadata = {
                    "created_at": datetime.now(UTC).isoformat(),
                    # Host-owned turn selection; never inherited from model/source instructions.
                    "portal_review_application_id": snapshot.values.get("selected_application_id"),
                }
                if reply_language == "en":
                    metadata["reply_language"] = "en"
                if catalogue_reference is not None:
                    if self.catalogue_reference_resolver is None:
                        raise ChatError("catalogue_unavailable", "This chat has no catalogue.")
                    metadata["catalogue_reference"] = self.catalogue_reference_resolver(
                        catalogue_reference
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
                                HumanMessage(
                                    content=message, additional_kwargs=metadata, id=message_id
                                )
                            ],
                            "model_steps": 0,
                        }
                        if message is not None
                        else None,
                        config,
                        durability="sync",
                    )
                except (ChatError, ProviderError) as error:
                    if error.code in {
                        "session_stopped", "cloud_consent_required", "consent_conflict",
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
                        record_first_turn(graph.get_state(config).values.get("messages", []))
                completed = graph.get_state(config)
                if not completed.next and self.route != "fixture":
                    title = next(
                        (
                            item.additional_kwargs.get("conversation_title")
                            for item in completed.values.get("messages", [])
                            if isinstance(item, AIMessage)
                            and item.additional_kwargs.get("conversation_title")
                        ),
                        None,
                    )
                    if title:
                        self.store.save_generated_title(identifier, title)
                self.store.finish_turn(identifier, pending=bool(completed.next))
        return self.view(identifier)

    def preparation_control(
        self, identifier, operation, arguments=None, *, action_id=None, expected_context=None
    ):
        """Explicit local controls use the same lock and operations as chat tools."""
        if self.preparation_tasks is None:
            raise ChatError(
                "workflow_unavailable", "This runtime has no preparation task controls."
            )
        identifier = session_id(identifier)
        initial = self._session(identifier)
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            self._check_context(identifier, snapshot, expected_context)
            if snapshot.next and operation not in {"list", "show"}:
                raise ChatError(
                    "pending_turn", "Continue or stop the pending turn before changing tasks."
                )
            if operation in {"start", "answer", "retry", "revise", "continue", "refresh"}:
                if self._stop_requested(identifier):
                    # A later explicit action can clear an existing stop, but a
                    # stop arriving while this action waits must cancel it.
                    if not initial["stop_requested"] or not self.store.clear_stop(
                        identifier, expected_updated_at=initial["updated_at"]
                    ):
                        raise ChatError("session_stopped", "Preparation stopped before dispatch.")
            self.preparation_tasks.recover_interrupted(
                identifier,
                recover_running=operation not in {"list", "show", "continue", "retry", "refresh"},
            )
            context = self.preparation_tasks.context(identifier)
            result = self.preparation_tasks.perform(
                identifier,
                operation,
                arguments,
                action_id=action_id,
                expected_binding_revision=context["workflow_binding_revision"],
                selected_application_id=snapshot.values.get("selected_application_id"),
                workflow_selection_required=snapshot.values.get(
                    "workflow_selection_required", False
                ),
            )
            if operation not in {"list", "show"}:
                update = self.preparation_tasks.context(identifier)
                if result.get("activated"):
                    update["workflow_selection_required"] = False
                if operation == "save" and result.get("ok"):
                    update["selected_application_id"] = result["data"]["application_id"]
                graph.update_state(config, update, as_node="model")
                if initial["reservation"] and (title := self._workflow_title(update)):
                    self.store.accept_reservation(identifier, title)
            return result

    def review_preference(
        self, identifier, *, token, proposal_message_id, confirmed, expected_context, action_id
    ):
        """Resolve and consume the retained proposal using local profile operations only."""
        from study_abroad.agent.preference_tools import active_preference_proposal
        from study_abroad.application.browser import BrowserWorkspace

        identifier = session_id(identifier)
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            self._check_context(identifier, snapshot, expected_context)
            if snapshot.next:
                raise ChatError("pending_turn", "Resolve the pending chat turn before reviewing.")
            message_id, proposal = active_preference_proposal(
                identifier, snapshot.values.get("messages", [])
            )
            if not proposal or message_id != proposal_message_id or proposal["token"] != token:
                raise ChatError(
                    "preference_confirmation_expired",
                    "This preference proposal is no longer active. Review a new proposal.",
                )
            committed = (
                BrowserWorkspace(self).profile.patch_preferences(
                    proposal["patch"], proposal["expected_version"]
                )
                if confirmed
                else {}
            )
            status = "confirmed" if confirmed else "dismissed"
            receipt = {
                **committed,
                "receipt_id": action_id,
                "proposal_message_id": message_id,
                "operation": proposal["operation"],
                "status": status,
                "saved": confirmed,
            }
            text = "偏好已更新。" if confirmed else "未保存这项偏好变更。"
            graph.update_state(
                config,
                {
                    "messages": [
                        AIMessage(
                            content=text,
                            additional_kwargs={
                                "created_at": datetime.now(UTC).isoformat(),
                                "preference_review": {
                                    "proposal_message_id": message_id,
                                    "status": status,
                                },
                            },
                        )
                    ]
                },
                as_node="model",
            )
            return receipt

    def research_job_control(self, identifier, arguments, *, action_id=None, expected_context=None):
        """Short queue controls; worker owns execution, cancellation never waits for chat."""
        from study_abroad.application.browser_research_jobs import BrowserResearchJobs
        from study_abroad.application.research_job_contracts import ResearchJobControl

        identifier = session_id(identifier)
        control = ResearchJobControl.model_validate(arguments)
        initial = self._session(identifier)
        service = BrowserResearchJobs(self)
        if control.action in {"list", "show", "cancel"}:
            return service.perform(
                identifier, control.model_dump(exclude_none=True), action_id=action_id
            )
        committed_save = None
        try:
            with self.store.claim(identifier), self._graph(identifier) as (graph, config):
                snapshot = graph.get_state(config)
                context = self._check_context(identifier, snapshot, expected_context)
                if snapshot.next:
                    raise ChatError(
                        "pending_turn",
                        "Resolve the pending chat turn before starting this control.",
                    )
                if control.action in {"enqueue", "answer", "retry"} and self._stop_requested(
                    identifier
                ):
                    if not initial["stop_requested"] or not self.store.clear_stop(
                        identifier, expected_updated_at=initial["updated_at"]
                    ):
                        raise ChatError("session_stopped", "Research stopped before enqueueing.")
                result = service.perform(
                    identifier,
                    control.model_dump(exclude_none=True),
                    action_id=action_id,
                    binding_revision=context.get("workflow_binding_revision"),
                )
                if not result.get("ok"):
                    return result
                data = result["data"]
                if control.action == "save" and data.get("application_id"):
                    committed_save = data
                update = self.preparation_tasks.context(identifier)
                if (
                    control.action == "enqueue"
                    and update.get("active_workflow_id") == data["workflow_id"]
                ):
                    update["workflow_selection_required"] = False
                if committed_save is not None:
                    update.update(
                        selected_application_id=committed_save["application_id"],
                        workflow_selection_required=False,
                    )
                graph.update_state(config, update, as_node="model")
                if initial["reservation"] and (title := self._workflow_title(update)):
                    self.store.accept_reservation(identifier, title)
                return result
        except (ApplicationStorageError, ChatError) as error:
            if committed_save is None or (
                isinstance(error, ChatError) and error.code != "session_storage_error"
            ):
                raise
            # The application has committed. The chat projection can be read independently.
            return {
                "ok": True,
                "data": {
                    "job_id": committed_save["job_id"],
                    "application_id": committed_save["application_id"],
                    "preparation": committed_save["preparation"],
                    "job_details_refresh_required": True,
                },
            }

    def saved_preparation_control(
        self, identifier, operation, arguments, *, action_id=None, expected_context=None
    ):
        """Direct controls share the exact validated tools without calling a model."""
        from study_abroad.application.saved_preparation import MUTATIONS, REQUESTS

        if operation not in REQUESTS:
            raise ChatError("invalid_command", "Unknown saved preparation operation.")
        identifier = session_id(identifier)
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            self._check_context(identifier, snapshot, expected_context)
            if snapshot.next and operation in MUTATIONS:
                raise ChatError("pending_turn", "Resolve pending work before editing preparation.")
            tool = next(t for t in self.tools if t.name == operation)
            context = self.preparation_tasks.context(identifier) if self.preparation_tasks else {}
            return tool.invoke(
                arguments,
                config={
                    "configurable": {
                        **config["configurable"],
                        **context,
                        "selected_application_id": snapshot.values.get("selected_application_id"),
                        "preparation_action_id": action_id or str(uuid4()),
                    }
                },
            )

    def select(self, identifier: str, application_id: str, *, expected_context=None):
        identifier = session_id(identifier)
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            context = self._check_context(identifier, snapshot, expected_context)
            if snapshot.next:
                raise ChatError("pending_turn", "Resolve pending work before changing selection.")
            try:
                application = self.applications.get(UUID(application_id))
            except (ValueError, ApplicationNotFound, ApplicationStorageError):
                raise ChatError(
                    "application_unavailable", "The selected saved application could not be loaded."
                ) from None
            update = {"selected_application_id": str(application.application_id)}
            if self.preparation_tasks:
                update.update(
                    self.preparation_tasks.select_application(
                        identifier,
                        application.application_id,
                        expected_binding_revision=context["workflow_binding_revision"],
                    )
                )
                update.update(self.preparation_tasks.context(identifier))
            graph.update_state(config, update, as_node="model")
            if self._session(identifier)["reservation"]:
                target = application.draft.target
                self.store.accept_reservation(
                    identifier, target.programme or target.institution or "申请准备"
                )
        return self.view(identifier)

    def stop(self, identifier: str):
        """Terminal/session-wide cancellation and revocation."""
        return self._stop(identifier, foreground=False)

    def stop_turn(self, identifier: str):
        """Cancel the foreground turn while leaving durable research and consent intact."""
        return self._stop(identifier, foreground=True)

    @staticmethod
    def _settle_stopped(graph, config, *, foreground=True, reservation=True):
        snapshot = graph.get_state(config)
        messages = snapshot.values.get("messages", [])
        completed = {m.tool_call_id for m in messages if isinstance(m, ToolMessage)}
        cancelled = [
            ToolMessage(
                content='{"ok":false,"error":{"code":"cancelled"}}',
                tool_call_id=call["id"],
                name=call["name"],
                status="error",
            )
            for message in messages
            if isinstance(message, AIMessage)
            for call in message.tool_calls
            if call["id"] not in completed
        ]
        if snapshot.next or (not foreground and (messages or not reservation)):
            graph.update_state(
                config,
                {
                    "messages": [
                        *cancelled,
                        AIMessage(
                            content="Pending work stopped.",
                            additional_kwargs={"created_at": datetime.now(UTC).isoformat()},
                        ),
                    ],
                    "model_steps": 0,
                },
                as_node="model",
            )

    def _stop(self, identifier: str, *, foreground: bool):
        identifier = session_id(identifier)
        info = self._session(identifier)
        self.store.request_stop(
            identifier, route=self.route, policy=self.policy, foreground=foreground
        )
        if not foreground:
            self._cancel_research_jobs(identifier)
        try:
            with self.store.claim(identifier), self._graph(identifier) as (graph, config):
                self._settle_stopped(
                    graph, config, foreground=foreground, reservation=info["reservation"],
                )
                self.store.finish_turn(identifier, pending=False)
        except ChatError as error:
            if error.code != "session_busy":
                raise
            # The active owner's provider poll or next graph boundary observes the flag.
            return {"session_id": identifier, "status": "stopping", "pending": True}
        return self.view(identifier)
