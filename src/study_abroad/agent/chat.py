"""A checkpointed model/tool loop; application truth remains in its repository."""

import hashlib
import json
from collections.abc import Callable, Sequence
from contextlib import nullcontext
from datetime import UTC, datetime
from functools import wraps
from typing import NotRequired, Protocol, TypedDict

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    HumanMessage,
    SystemMessage,
    ToolCall,
    ToolMessage,
    convert_to_openai_messages,
)
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Checkpointer

from study_abroad.agent.answer_citations import DirectoryAnswerResult, answer_citations
from study_abroad.agent.chat_context import ContextOverflow, project_context
from study_abroad.agent.chat_prompts import CHINESE_REPLY_INSTRUCTIONS as CHINESE_REPLY_INSTRUCTIONS
from study_abroad.agent.chat_prompts import SYSTEM_PROMPT as SYSTEM_PROMPT
from study_abroad.agent.contracts import JsonObject
from study_abroad.agent.message_content import current_human_message as current_human_message
from study_abroad.agent.message_content import message_text
from study_abroad.agent.portal_tools import safe_portal_arguments
from study_abroad.application.gmail_drafts import TOOL_NAME as INQUIRY_TOOL_NAME
from study_abroad.application.gmail_drafts import safe_inquiry_arguments
from study_abroad.application.portal_assistant import TOOL_NAME as PORTAL_REVIEW_TOOL
from study_abroad.application.portal_assistant import render_portal_review
from study_abroad.application.preparation_views import PreparationContextView, WorkflowSummary
from study_abroad.application.saved_preparation import (
    MUTATIONS,
    REQUESTS,
    render_result,
    safe_arguments,
)
from study_abroad.domain.json_data import json_object
from study_abroad.infrastructure.local_activity import observer as local_activity_observer
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.tracing import trace_step


class ChatError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class ChatState(MessagesState):
    local_change: NotRequired[JsonObject | None]
    selected_application_id: NotRequired[str | None]
    model_steps: NotRequired[int]
    context_recovery: NotRequired[bool]
    active_workflow_id: NotRequired[str | None]
    workflow_binding_revision: NotRequired[int]
    workflow_summary: NotRequired[WorkflowSummary | None]
    workflow_selection_required: NotRequired[bool]


class ChatContext(TypedDict, total=False):
    local_change: JsonObject | None
    active_workflow_id: str | None
    workflow_binding_revision: int
    workflow_summary: WorkflowSummary | None
    workflow_selection_required: bool
    selected_application_id: str | None


class ChatUpdate(ChatContext, total=False):
    messages: list[AnyMessage]
    model_steps: int


class SelectApplication(Protocol):
    def __call__(
        self, identifier: str, application_id: str, *, expected_binding_revision: int | None
    ) -> dict[str, bool]: ...


def contextual_read(call: ToolCall, selected_application_id: str | None = None) -> bool:
    name, args = call["name"], call["args"]
    if name == PORTAL_REVIEW_TOOL:
        return bool(selected_application_id) and args == {}
    if name == "get_application":
        return bool(
            selected_application_id and args.get("application_id") == selected_application_id
        )
    return name in {
        "search_catalogue",
        "explore_catalogue",
        "get_directory_detail",
        "get_catalogue_detail",
        "compare_catalogue",
        "catalogue_universities",
        "list_saved_catalogue",
        "get_funding_progress",
        "get_preferences",
        "list_applications",
        "get_application_status",
        "list_application_documents",
        "get_document_metadata",
        "preview_preparation",
    } or (
        name in {"research_job", "preparation_workflow"}
        and args.get("action")
        in {
            "list",
            "show",
        }
    )


def preference_review_text(patch: JsonObject) -> str:
    return (
        "Proposed preference change: "
        + json.dumps(patch, ensure_ascii=False)
        + ". Confirm to save this change."
    )


def build_chat_graph(
    *,
    model: BaseChatModel,
    tools: Sequence[BaseTool],
    checkpointer: Checkpointer,
    stop_requested: Callable[[], bool] = lambda: False,
    max_model_steps: int = 8,
    interrupt_after: list[str] | None = None,
    workflow_context: Callable[[str], PreparationContextView] | None = None,
    select_application: SelectApplication | None = None,
    preference_context: Callable[[], JsonObject] | None = None,
    on_model_start: Callable[[list[AnyMessage]], None] | None = None,
    fixture_commands: bool = False,
    fixture_reply: Callable[[str, str | None, bool], AIMessage | None] | None = None,
) -> CompiledStateGraph[ChatState, None, ChatState, ChatState]:
    """Persist each node synchronously through the caller's invocation settings.

    Tools are deliberately serial. A tool call is checkpointed before execution;
    replay of save retains its checkpointed draft identity and repository rules.
    """
    by_name = {tool.name: tool for tool in tools}
    bound_model = model.bind_tools(list(tools))

    def decide(state: ChatState, config: RunnableConfig) -> ChatUpdate:
        if on_model_start:
            on_model_start(state["messages"])
        context: ChatContext = {}
        if workflow_context:
            workflow = workflow_context(config["configurable"]["thread_id"])
            context = {
                "active_workflow_id": workflow["active_workflow_id"],
                "workflow_binding_revision": workflow["workflow_binding_revision"],
                "workflow_summary": workflow["workflow_summary"],
            }
        if stop_requested():
            return {"messages": [AIMessage(content="Stopped before the next model call.")]}
        messages = state["messages"]
        if not messages:
            raise ChatError("invalid_message", "Supply a message to start a turn.")
        steps = 0 if isinstance(messages[-1], HumanMessage) else state.get("model_steps", 0)
        if steps >= max_model_steps:
            raise ChatError(
                "turn_limit", "Turn reached its step limit; stop it before a new request."
            )
        latest = messages[-1]
        if (
            fixture_reply
            and isinstance(latest, HumanMessage)
            and not latest.additional_kwargs.get("catalogue_reference")
        ):
            guidance = fixture_reply(
                message_text(latest),
                state.get("selected_application_id"),
                latest.additional_kwargs.get("reply_language") == "en",
            )
            if guidance:
                return {**context, "messages": [guidance], "model_steps": steps + 1}
        current_preferences = preference_context() if preference_context else {}
        # Retain original history in checkpoints, but do not re-export obsolete retrieved
        # preference values as current facts. New reads consult the shared profile.
        model_messages = []
        current_turn_start = max(
            (index for index, message in enumerate(messages) if isinstance(message, HumanMessage)),
            default=0,
        )
        for index, message in enumerate(messages):
            if (
                fixture_commands
                and index < current_turn_start
                and isinstance(message, ToolMessage)
                and message.name == "explore_catalogue"
            ):
                # Offline follow-ups re-read the catalogue. Keep the conversation and
                # the original checkpoint without crowding out turns with old pages.
                message = message.model_copy(
                    update={"content": '{"historical_directory_page_omitted":true}'}
                )
            if isinstance(message, ToolMessage) and message.name == PORTAL_REVIEW_TOOL:
                update: dict[str, object] = {"artifact": None}
                if index < current_turn_start:
                    update["content"] = json.dumps(
                        {
                            "ok": True,
                            "data": {
                                "historical_read": True,
                                "message": "Read current selected-application portal status again.",
                            },
                        }
                    )
                message = message.model_copy(update=update)
            elif isinstance(message, AIMessage) and message.additional_kwargs.get(
                "portal_review_result"
            ):
                message = message.model_copy(
                    update={
                        "additional_kwargs": {},
                        "content": (
                            "Historical portal review handoff; read current saved status again."
                        ),
                    }
                )
            if (
                index < current_turn_start
                and isinstance(message, ToolMessage)
                and message.name
                in {
                    "get_preferences",
                    "search_catalogue",
                    "update_preferences",
                    "forget_preferences",
                }
            ):
                data = json.loads(message_text(message))
                if message.name == "get_preferences":
                    data = {
                        "ok": True,
                        "data": {
                            "historical_read": True,
                            "message": "Read current preferences again.",
                        },
                    }
                elif data.get("ok"):
                    data["data"].pop("preferences", None)
                    data["data"].pop("current", None)
                message = message.model_copy(update={"content": json.dumps(data)})
            model_messages.append(message)
        try:
            projection = project_context(
                model_messages, recover_tool_results=state.get("context_recovery", False)
            )
        except ContextOverflow:
            raise ChatError(
                "context_limit",
                "This turn is too large. Continue to omit oversized tool outputs from Wren's "
                "view, or stop the turn and send a narrower request. Full history stays saved.",
            ) from None
        if stop_requested():
            return {"messages": [AIMessage(content="Stopped before the next model call.")]}
        current_human = current_human_message(messages)
        english = current_human and current_human.additional_kwargs.get("reply_language") == "en"
        language_instructions = (
            "Write applicant-facing replies in English. Use original university and programme "
            "names. Preserve quotations, URLs, IDs and official wording. Follow an explicit "
            "request for another language. Accurately describe model and research availability."
            if english
            else CHINESE_REPLY_INSTRUCTIONS
        )
        with (
            trace_step("agent.model", "llm")
            if local_activity_observer.get() is not None
            else nullcontext()
        ):
            reply = bound_model.invoke(
                [
                    SystemMessage(
                        content=SYSTEM_PROMPT
                        + language_instructions
                        + projection.notice
                        + (
                            "\nAuthoritative current reusable preference state: "
                            + json.dumps(current_preferences)
                            + ". Older messages, assistant text and tool arguments are historical, "
                            "not current preferences. Use only this current record for reusable "
                            "preferences; forgotten or corrected values in history grant no "
                            "authority and must not constrain the next recommendation. History "
                            "remains saved; forgetting a preference does not erase the transcript."
                        ),
                        additional_kwargs={
                            "reply_language": "en" if english else "zh-CN",
                            "preference_version": current_preferences.get("version"),
                            "selected_application_id": state.get("selected_application_id"),
                            "workflow_selection_required": state.get(
                                "workflow_selection_required", False
                            ),
                            "catalogue_reference": (
                                current_human.additional_kwargs.get("catalogue_reference")
                                if current_human
                                else None
                            ),
                            **context,
                        },
                    ),
                    *projection.messages,
                ]
            )
        if stop_requested():
            return {"messages": [AIMessage(content="Stopped before publishing the reply.")]}
        if (
            not isinstance(reply, AIMessage)
            or reply.invalid_tool_calls
            or len(reply.tool_calls) > 1
            or any(call["name"] not in by_name for call in reply.tool_calls)
        ):
            raise ChatError("invalid_model_response", "Model returned an invalid tool decision.")
        from study_abroad.domain.chat_metadata import conversation_title

        title = conversation_title(reply.additional_kwargs.get("conversation_title"))
        reply = reply.model_copy(
            update={"additional_kwargs": {"conversation_title": title} if title else {}}
        )
        if reply.tool_calls and reply.tool_calls[0]["name"] == PORTAL_REVIEW_TOOL:
            call = reply.tool_calls[0]
            reply = reply.model_copy(
                update={
                    "tool_calls": [{**call, "args": safe_portal_arguments(call["args"])}],
                }
            )
        if reply.tool_calls and reply.tool_calls[0]["name"] == INQUIRY_TOOL_NAME:
            call = reply.tool_calls[0]
            reply = reply.model_copy(
                update={"tool_calls": [{**call, "args": safe_inquiry_arguments(call["args"])}]}
            )
        if reply.tool_calls and reply.tool_calls[0]["name"] in REQUESTS:
            call = reply.tool_calls[0]
            reply = reply.model_copy(
                update={
                    "tool_calls": [{**call, "args": safe_arguments(call["name"], call["args"])}]
                }
            )
        if not reply.tool_calls:
            # Store host provenance on the answer. Model metadata and URLs written in
            # its prose have no authority to add or replace a source.
            meta = {**reply.additional_kwargs, "citations": answer_citations(projection.messages)}
            last = projection.messages[-1]
            if isinstance(last, ToolMessage) and last.name == "explore_catalogue":
                directory = DirectoryAnswerResult.model_validate_json(message_text(last))
                if directory.ok and directory.data and directory.data.explore_filters:
                    meta["explore_filters"] = directory.data.explore_filters
            if isinstance(messages[-1], ToolMessage) and messages[-1].name == "research_job":
                outcome = json.loads(message_text(messages[-1]))
                if outcome.get("ok") and (job_id := outcome["data"].get("job_id")):
                    meta["research_job_id"] = job_id
            reply = reply.model_copy(update={"additional_kwargs": meta})
        result: ChatUpdate = {**context, "messages": [reply], "model_steps": steps + 1}
        return result

    def call_model(state: ChatState, config: RunnableConfig) -> ChatUpdate:
        # File questions and answers remain visible locally. One-question consent
        # never authorizes resending either side or its file references later.
        state = {
            **state,
            "messages": [
                message
                for message in state["messages"]
                if not (
                    message.additional_kwargs.get("file_review_once")
                    or message.additional_kwargs.get("file_review")
                )
            ],
        }
        with trace_step("agent.decision") as trace:
            if trace.capture_content:
                trace.input({"messages": convert_to_openai_messages(state["messages"])})
            try:
                result = decide(state, config)
            except (ChatError, ProviderError) as error:
                if error.code in {"cloud_consent_required", "consent_conflict"}:
                    raise
                reads = []
                # Inspect only the current turn's successful read suffix. Reads
                # before a mutation/failure cannot supply this fallback's evidence.
                for message in reversed(state["messages"]):
                    if not isinstance(message, (AIMessage, ToolMessage)):
                        break
                    if not isinstance(message, ToolMessage):
                        continue
                    evidence = json.loads(message_text(message))
                    is_metadata = message.name in REQUESTS and message.name not in MUTATIONS
                    if not evidence.get("ok") or not (
                        is_metadata or message.name in {"get_application", "get_application_status"}
                    ):
                        break
                    reads.append((message.name, evidence["data"]))
                metadata = next(((name, data) for name, data in reads if name in REQUESTS), None)
                if metadata is None:
                    raise
                name, data = metadata
                next_step = "open the saved application status and follow its recorded next action"
                same_application = [
                    (read_name, read_data)
                    for read_name, read_data in reads
                    if read_data["application_id"] == data["application_id"]
                ]
                versions = {
                    read_data["application_version"]
                    if read_name in REQUESTS
                    else read_data["version"]
                    for read_name, read_data in same_application
                }
                status = next(
                    (
                        read_data
                        for read_name, read_data in same_application
                        if read_name == "get_application_status"
                    ),
                    None,
                )
                if status and versions == {data["application_version"]}:
                    next_step = status["next_action"]["description"]
                # Finish from preserved evidence without another provider/tool call.
                result = {
                    "messages": [
                        AIMessage(
                            content=(
                                render_result(name, {"ok": True, "data": data})
                                + "\nMetadata alone does not establish document suitability, "
                                "requirement satisfaction or application readiness. "
                                + "Next: "
                                + next_step
                                + ". "
                                + f"The model follow-up was unavailable ({error.code}). "
                                "The metadata read did not change saved records."
                            )
                        )
                    ]
                }
            if trace.capture_content:
                trace.output({"messages": convert_to_openai_messages(result["messages"])})
            return result

    def call_tool(state: ChatState, config: RunnableConfig) -> ChatUpdate:
        decision = state["messages"][-1]
        assert isinstance(decision, AIMessage)
        call = decision.tool_calls[0]
        human = current_human_message(state["messages"])
        contextual = bool(human and human.additional_kwargs.get("catalogue_reference"))
        permitted_contextual_read = contextual_read(call, state.get("selected_application_id"))
        pinned_application_read = (
            contextual and call["name"] == "get_application" and permitted_contextual_read
        )
        result = None
        if stop_requested():
            result = {"ok": False, "error": {"code": "cancelled"}}
        elif contextual and not permitted_contextual_read:
            result = {
                "ok": False,
                "error": {
                    "code": "catalogue_reference_read_only",
                    "message": "This catalogue question is read-only. Use the direct controls "
                    "to change saved records or research.",
                },
            }
        if result:
            response = ToolMessage(
                content=json.dumps(result),
                tool_call_id=call["id"],
                name=call["name"],
                status="error",
            )
        else:
            with trace_step(
                call["name"],
                "tool",
                inputs=(
                    {
                        "application_id": call["args"].get("application_id"),
                        "attachment_count": len(call["args"].get("attachments", [])),
                    }
                    if call["name"] == INQUIRY_TOOL_NAME
                    else json_object(safe_arguments(call["name"], call["args"]))
                ),
            ) as trace:
                current_user = human.content if human else ""
                proposal = None
                human_turns = 0
                for message in reversed(state["messages"]):
                    if isinstance(message, AIMessage) and message.additional_kwargs.get(
                        "preference_review"
                    ):
                        break
                    if isinstance(message, HumanMessage):
                        human_turns += 1
                        if human_turns > 1:
                            break
                    if isinstance(message, ToolMessage) and message.name in {
                        "update_preferences",
                        "forget_preferences",
                    }:
                        proposal = json.loads(message_text(message)).get("data", {}).get("proposal")
                        break
                eligibility_confirmation = None
                previous_turns = 0
                for message in reversed(state["messages"]):
                    if isinstance(message, HumanMessage):
                        previous_turns += 1
                        if previous_turns > 1:
                            break
                    if (
                        previous_turns == 1
                        and isinstance(message, ToolMessage)
                        and message.name == "check_applicant_eligibility"
                    ):
                        eligibility_confirmation = (
                            json.loads(message_text(message))
                            .get("data", {})
                            .get("fact_confirmation")
                        )
                        break
                tool_config: RunnableConfig = {
                    **config,
                    "configurable": {
                        **config.get("configurable", {}),
                        "current_user_message": current_user,
                        "direct_saved_preparation_control": False,
                        # A fixture command applies before any other tool can
                        # change the active task during this turn.
                        "fixture_preparation_command": (
                            current_user.strip().casefold()
                            if fixture_commands
                            and state.get("model_steps") == 1
                            and isinstance(current_user, str)
                            else None
                        ),
                        "preference_proposal": proposal,
                        "eligibility_fact_confirmation": eligibility_confirmation,
                        "selected_application_id": state.get("selected_application_id"),
                        "portal_turn_application_id": (
                            human.additional_kwargs.get("portal_review_application_id")
                            if human
                            else None
                        ),
                        "workflow_binding_revision": state.get("workflow_binding_revision"),
                        "workflow_summary": state.get("workflow_summary"),
                        "workflow_selection_required": state.get(
                            "workflow_selection_required", False
                        ),
                        "preparation_action_id": hashlib.sha256(
                            json.dumps(
                                [
                                    config["configurable"]["thread_id"],
                                    state["messages"][-1].id,
                                    call["id"],
                                ]
                            ).encode()
                        ).hexdigest(),
                    },
                }
                response = by_name[call["name"]].invoke(
                    {**call, "type": "tool_call"}, config=tool_config
                )
                assert isinstance(response, ToolMessage)
                trace.result(json.loads(message_text(response)))
        update: ChatUpdate = {"messages": [response]}
        if (
            response.name in {"catalogue_bookmark", "attach_application_document"}
            and response.artifact
        ):
            # Retain local-only review data outside the conversation sent to a provider.
            update["local_change"] = json_object(response.artifact)
            update["messages"] = [response.model_copy(update={"artifact": None})]
        # Only committed/loaded authoritative records establish selection.
        selects_application = call["name"] in {"save_application", "get_application"} or (
            call["name"] == "research_job" and call["args"].get("action") == "save"
        )
        # A contextual read of the existing selection must not retarget its task.
        if selects_application and not pinned_application_read:
            result = json.loads(message_text(response))
            if result.get("ok"):
                update["selected_application_id"] = result["data"]["application_id"]
                if call["name"] == "get_application" and select_application:
                    selection = select_application(
                        config["configurable"]["thread_id"],
                        result["data"]["application_id"],
                        expected_binding_revision=state.get("workflow_binding_revision"),
                    )
                    if "workflow_selection_required" in selection:
                        update["workflow_selection_required"] = selection[
                            "workflow_selection_required"
                        ]
        if call["name"] == "inspect_programme" or (
            call["name"] == "preparation_workflow" and call["args"].get("action") == "activate"
        ):
            if json.loads(message_text(response)).get("activated"):
                update["workflow_selection_required"] = False
        if workflow_context:
            update = {**update, **workflow_context(config["configurable"]["thread_id"])}
            if call["name"] == "research_job" and call["args"].get("action") == "enqueue":
                result = json.loads(message_text(response))
                if result.get("ok") and (
                    update.get("active_workflow_id") == result["data"]["workflow_id"]
                    and update.get("workflow_binding_revision")
                    == state.get("workflow_binding_revision", 0) + 1
                ):
                    update["workflow_selection_required"] = False
        return update

    def after_tool(state: ChatState) -> str:
        response = state["messages"][-1]
        assert isinstance(response, ToolMessage)
        result = json.loads(message_text(response))
        if (result.get("error") or {}).get("code") == "workflow_selection_required":
            return "report_failure"
        if response.name == PORTAL_REVIEW_TOOL:
            return "report_workspace_result"
        if (result.get("error") or {}).get("code") in {
            "catalogue_reference_read_only",
            "preparation_review_required",
            "eligibility_facts_confirmation_required",
        }:
            return "report_workspace_result"
        decision = state["messages"][-2]
        assert isinstance(decision, AIMessage)
        if response.name == "research_job" and (
            not result.get("ok")
            or decision.tool_calls[0]["args"].get("action") not in {"list", "show"}
        ):
            return "report_workspace_result"
        if response.name in {
            "update_preferences",
            "forget_preferences",
            "catalogue_bookmark",
            INQUIRY_TOOL_NAME,
        }:
            return "report_workspace_result"
        if response.name in MUTATIONS or (response.name in REQUESTS and not result.get("ok")):
            return "report_saved_result"
        if response.name in {
            "inspect_programme",
            "preview_preparation",
            "preparation_workflow",
        } and not result.get("ok"):
            return "report_failure"
        return "model"

    def report_workspace_result(state: ChatState) -> ChatUpdate:
        response = state["messages"][-1]
        assert isinstance(response, ToolMessage)
        result = json.loads(message_text(response))
        meta: dict[str, object] = {}
        if response.name == PORTAL_REVIEW_TOOL:
            if stop_requested():
                raise ChatError("session_stopped", "Work stopped before publishing portal status.")
            meta["portal_review_result"] = True
            if result.get("ok") and response.artifact:
                meta["portal_review"] = response.artifact
            return {
                "messages": [
                    AIMessage(
                        content=render_portal_review(result),
                        additional_kwargs=meta,
                    )
                ]
            }
        if not result.get("ok"):
            text = result.get("error", {}).get("message", "The action did not complete.")
        else:
            data = result["data"]
            proposal = data.get("proposal")
            if proposal:
                text = preference_review_text(proposal["patch"])
            elif response.name == "research_job":
                if job_id := data.get("job_id"):
                    meta["research_job_id"] = job_id
                if data.get("application_id"):
                    text = "Application saved: " + data["application_id"] + "."
                else:
                    text = "Research job " + data["job_id"] + ": " + data["state"] + ". "
                    text += (
                        "This is not an application save. Read retained progress before continuing."
                    )
                    if data.get("dispatched_work_may_finish"):
                        text += " A dispatched request may finish; further publication is fenced."
            elif state["messages"][-1].name == "catalogue_bookmark":
                text = "A change to Saved was proposed for review."
                meta["local_change_readback"] = "已提出收藏变更，需由你核对确认。"
            else:
                text = data["message"]
        return {"messages": [AIMessage(content=text, additional_kwargs=meta)]}

    def report_saved_result(state: ChatState) -> ChatUpdate:
        # Document/refresh mutations and failed reads finish with the safe receipt. A
        # second model cannot invent success or repeat a committed mutation.
        response = state["messages"][-1]
        assert isinstance(response, ToolMessage) and response.name is not None
        return {
            "messages": [
                AIMessage(content=render_result(response.name, json.loads(message_text(response))))
            ]
        }

    def report_failure(state: ChatState) -> ChatUpdate:
        # A failed/clarifying preparation attempt ends this turn in trusted code.
        # The model cannot immediately retry, choose a target or invent completion.
        result = json.loads(message_text(state["messages"][-1]))
        error = result.get("error", {})
        message = error.get("message", "Preparation did not complete.")
        if error.get("next_action"):
            message += " " + error["next_action"]
        summary = (result.get("data") or {}).get("workflow", {})
        if summary.get("progress"):
            message += (
                " Permitted actions: " + ", ".join(summary["progress"]["allowed_actions"]) + "."
            )
        if error.get("code") == "workflow_selection_required":
            human = current_human_message(state["messages"])
            message = (
                "Choose the preparation task to change, or start a new one."
                if human and human.additional_kwargs.get("reply_language") == "en"
                else "请选择要更改的准备任务，或开始新任务。"
            )
        return {"messages": [AIMessage(content=message)]}

    def next_node(state: ChatState) -> str:
        messages = state.get("messages", [])
        return "tools" if messages and getattr(messages[-1], "tool_calls", []) else END

    def traced_node[**P](name: str, node: Callable[P, ChatUpdate]) -> Callable[P, ChatUpdate]:
        @wraps(node)
        def run(*args: P.args, **kwargs: P.kwargs) -> ChatUpdate:
            with trace_step(name):
                result = node(*args, **kwargs)
            now = datetime.now(UTC).isoformat()
            result["messages"] = [
                message.model_copy(
                    update={
                        "additional_kwargs": {
                            **message.additional_kwargs,
                            "created_at": now,
                        }
                    }
                )
                for message in result.get("messages", [])
            ]
            return result

        return run

    graph = StateGraph(ChatState)
    for name, node in (
        ("model", call_model),
        ("tools", call_tool),
        ("report_failure", report_failure),
        ("report_workspace_result", report_workspace_result),
        ("report_saved_result", report_saved_result),
    ):
        graph.add_node(name, traced_node(name, node))
    graph.add_edge(START, "model")
    graph.add_conditional_edges("model", next_node, {"tools": "tools", END: END})
    graph.add_conditional_edges(
        "tools",
        after_tool,
        {
            "model": "model",
            "report_failure": "report_failure",
            "report_workspace_result": "report_workspace_result",
            "report_saved_result": "report_saved_result",
        },
    )
    graph.add_edge("report_failure", END)
    graph.add_edge("report_workspace_result", END)
    graph.add_edge("report_saved_result", END)
    return graph.compile(checkpointer=checkpointer, interrupt_after=interrupt_after)
