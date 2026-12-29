"""Terminal chats over the shared persistent session service."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from study_abroad.agent.chat import ChatError
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.clients.terminal.contracts import (
    ChatView,
    SessionSummary,
    complete_chat_view,
    terminal_messages,
)
from study_abroad.clients.terminal.preparation_controls import run_preparation_control
from study_abroad.clients.terminal.preparation_tasks import control, run_task_control
from study_abroad.infrastructure.persistence.sessions import SessionStore
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.providers.routes import PROVIDER_CHOICES
from study_abroad.infrastructure.tracing import LangSmithTracing

HELP = (
    "/new [title], /sessions, /resume ID, /history, /select APPLICATION_ID, "
    "/status [APPLICATION_ID], /continue, /stop, /local-only, /quit"
    "; /application-status, /clarify, /pause, /resume-application, "
    "/prepare, /refresh [APPLICATION_ID]"
    "; /choose RESOLUTION_ID CHOICE [APPLICATION_ID]"
    "; /workflows, /workflow [ID], /start-workflow JSON, /activate-workflow ID_OR_LABEL,"
    " /answer-workflow TEXT, /retry-workflow, /continue-workflow, /refresh-workflow,"
    " /save-workflow, /revise-workflow JSON"
    "; /documents [APPLICATION_ID], /document DOCUMENT_ID [APPLICATION_ID], "
    "/attach-document DOCUMENT_ID VERSION [APPLICATION_ID], "
    "/refresh-saved VERSION [APPLICATION_ID]"
)


def add_chat_commands(commands: argparse._SubParsersAction[argparse.ArgumentParser]) -> None:
    chat = commands.add_parser("chat", help="Start or resume a persistent agent chat")
    chat.add_argument("--workspace", type=Path, default=Path("data"))
    chat.add_argument(
        "--provider",
        choices=PROVIDER_CHOICES,
        required=True,
    )
    chat.add_argument("--fixtures-dir", type=Path)
    chat.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    chat.add_argument("--source-host", action="append")
    chat.add_argument("--session", help="Explicit saved chat ID to resume")
    chat.add_argument("--title", default="New chat")
    chat.add_argument(
        "--trace-langsmith",
        action="store_true",
        help="Export this chat's questions, answers and tool inputs/results to LangSmith; "
        "common credentials are redacted",
    )
    chat.add_argument("--langsmith-project")
    chat.add_argument("--langsmith-region", choices=("us", "eu"))
    chat.add_argument(
        "--allow-cloud-context",
        action="store_true",
        help="Consent to send this chat's messages and tool results to its selected provider/model",
    )
    action = chat.add_mutually_exclusive_group()
    action.add_argument("--message", help="Send one message, persist the result, then exit")
    action.add_argument("--continue", dest="continue_pending", action="store_true")
    action.add_argument("--history", action="store_true")
    action.add_argument(
        "--switch-from-route",
        metavar="CURRENT_ROUTE",
        help="Move --session to the selected provider with fresh --allow-cloud-context; "
        "preserve pending model reply without dispatching it",
    )
    from study_abroad.application.saved_preparation import REQUESTS

    action.add_argument("--saved-operation", choices=tuple(REQUESTS))
    chat.add_argument("--saved-args", default="{}", help="JSON arguments for --saved-operation")
    chat.add_argument("--saved-action-id", help="Stable trusted ID for replaying a saved action")
    action.add_argument(
        "--workflow",
        choices=(
            "list",
            "show",
            "start",
            "activate",
            "answer",
            "retry",
            "save",
            "revise",
            "continue",
            "refresh",
        ),
    )
    chat.add_argument("--workflow-args", default="{}", help="JSON arguments for --workflow")
    chat.add_argument("--workflow-action-id", help="Stable ID when replaying a direct task action")
    chat.add_argument("--json", action="store_true", help="JSON for a one-shot action")
    sessions = commands.add_parser("sessions", help="List saved chat metadata without model calls")
    sessions.add_argument("--workspace", type=Path, default=Path("data"))
    sessions.add_argument("--json", action="store_true")


def _list(sessions: list[SessionSummary]) -> None:
    for item in sessions:
        print(
            f"{item['session_id']}  {item['title']}  [{item['route']}; recorded {item['status']}]"
        )
    if not sessions:
        print("No saved chats.")


def _show(view: ChatView, *, history: bool = False) -> None:
    print(f"Chat: {view['session_id']} [{view['route']}]")
    if view["pending"]:
        print(
            "Pending work retained. Use /continue to retry it or /stop to discard pending actions."
        )
    messages = terminal_messages(view) if history else terminal_messages(view)[-1:]
    for message in messages:
        data = message["data"]
        if message["type"] in {"human", "ai"} and data["content"]:
            print(f"{message['type']}: {data['content']}")
        elif history and message["type"] == "tool":
            print(f"tool: {data.get('name')} (result retained)")


def run_chat(args: argparse.Namespace) -> None:
    if args.command == "sessions":
        rows = SessionStore(args.workspace / "chats").list()
        print(json.dumps({"sessions": rows, "limit": 50})) if args.json else _list(rows)
        return
    one_shot = (
        args.message is not None
        or args.continue_pending
        or args.history
        or args.workflow
        or args.saved_operation
        or args.switch_from_route
    )
    if args.json and not one_shot:
        raise ChatError("invalid_command", "--json requires a one-shot chat action.")
    if (
        args.continue_pending
        or args.history
        or args.workflow
        or args.saved_operation
        or args.switch_from_route
    ) and not args.session:
        raise ChatError(
            "invalid_command",
            "Select --session when continuing, reading history or controlling preparation tasks.",
        )
    tracing = None
    if args.trace_langsmith:
        tracing = LangSmithTracing.configured(
            project=args.langsmith_project, region=args.langsmith_region, capture_content=True
        )
    elif args.langsmith_project or args.langsmith_region:
        raise ValueError("LangSmith settings require --trace-langsmith.")
    runtime = create_chat_runtime(
        workspace=args.workspace,
        provider=args.provider,
        fixtures=args.fixtures_dir,
        source_hosts=args.source_host,
        search_provider=args.search_provider,
        tracing=tracing,
    )
    identifier = args.session
    if args.switch_from_route:
        view = runtime.transition_route(
            identifier,
            expected_route=args.switch_from_route,
            cloud_consent=args.allow_cloud_context,
        )
        print(json.dumps({"ok": True, **view}, ensure_ascii=False)) if args.json else _show(view)
        return
    if identifier is None:
        identifier = runtime.create(args.title, cloud_consent=args.allow_cloud_context)[
            "session_id"
        ]
    else:
        runtime.view(identifier)  # Validate identity/mode without replaying anything.
        if args.allow_cloud_context:
            runtime.consent(identifier, granted=True)
    if one_shot:
        if args.saved_operation:
            try:
                arguments = json.loads(args.saved_args)
            except ValueError:
                raise ChatError(
                    "invalid_arguments", "--saved-args must be a JSON object."
                ) from None
            result = runtime.saved_preparation_control(
                identifier, args.saved_operation, arguments, action_id=args.saved_action_id
            )
            print(json.dumps({"session_id": identifier, **result}, ensure_ascii=False))
            if not result.get("ok"):
                raise SystemExit(1)
            return
        if args.workflow:
            try:
                arguments = json.loads(args.workflow_args)
            except ValueError:
                raise ChatError(
                    "invalid_arguments", "--workflow-args must be a JSON object."
                ) from None
            if not isinstance(arguments, dict):
                raise ChatError("invalid_arguments", "--workflow-args must be a JSON object.")
            workflow_result = control(
                runtime, identifier, args.workflow, arguments, action_id=args.workflow_action_id
            )
            print(json.dumps({"session_id": identifier, **workflow_result}, ensure_ascii=False))
            if not workflow_result.get("ok") and workflow_result.get("kind") != "clarification":
                raise SystemExit(1)
            return
        try:
            view = (
                runtime.send(identifier, args.message)
                if args.message is not None
                else runtime.continue_pending(identifier)
                if args.continue_pending
                else runtime.view(identifier)
            )
        except ChatError as error:
            if args.json:
                print(
                    json.dumps(
                        {
                            "ok": False,
                            "session_id": identifier,
                            "error": {"code": error.code, "message": str(error)},
                        }
                    )
                )
                raise SystemExit(1) from None
            print(f"Chat retained: {identifier}")
            raise
        print(json.dumps({"ok": True, **view}, ensure_ascii=False)) if args.json else _show(
            view, history=args.history
        )
        return
    _show(runtime.view(identifier))
    print(
        f"LangSmith tracing: on (project {tracing.project}; chat and tool content exported, "
        "common credentials redacted)."
        if tracing
        else "LangSmith tracing: off. Tools remain in local /history; "
        "use --trace-langsmith to export."
    )
    print(HELP)
    if args.provider == "fixture":
        print("Offline fixture model: inspect URL, preview, save, list, get ID, status [ID].")
    else:
        print(f"Selected route: {runtime.route}. No provider/model fallback is used.")
        if not args.allow_cloud_context:
            print("Cloud context requires --allow-cloud-context for this chat before sending.")
    while True:
        try:
            text = input("> ").strip()
        except (EOFError, KeyboardInterrupt):
            print(f"\nChat retained: {identifier}")
            return
        if not text:
            continue
        command, _, argument = text.partition(" ")
        try:
            if command in {"/quit", "/exit"}:
                print(f"Chat retained: {identifier}")
                return
            if command == "/help":
                print(HELP)
                continue
            if command == "/sessions":
                _list(runtime.list())
                continue
            if command == "/new":
                identifier = runtime.create(argument or "New chat")["session_id"]
                view = runtime.view(identifier)
            elif command == "/resume":
                view = runtime.view(argument.strip())
                identifier = view["session_id"]
                # Selecting another chat never transfers the current chat's consent.
            elif command == "/history":
                _show(runtime.view(identifier), history=True)
                continue
            elif command == "/select":
                view = runtime.select(identifier, argument.strip())
            elif command == "/continue":
                view = runtime.continue_pending(identifier)
            elif command == "/stop":
                stopped = runtime.stop(identifier)
                if not complete_chat_view(stopped) or stopped["status"] == "stopping":
                    print("Stop requested; the active worker stops at the next safe boundary.")
                    continue
                view = stopped
            elif command == "/local-only":
                runtime.consent(identifier, granted=False)
                print("Cloud context consent revoked for this chat.")
                continue
            elif command == "/status":
                view = runtime.send(
                    identifier, f"status {argument.strip()}" if argument.strip() else "list"
                )
            elif run_task_control(command, argument, runtime=runtime, session_id=identifier):
                continue
            elif run_preparation_control(
                command, argument, args=args, runtime=runtime, session_id=identifier
            ):
                continue
            elif command.startswith("/"):
                print(HELP)
                continue
            else:
                view = runtime.send(identifier, text)
            _show(view)
        except ChatError as error:
            print(f"{error.code}: {error}")
        except (ProviderError, ResearchFailure) as error:
            print(f"{error.code}: {error}")
        except (ApplicationStorageError, LookupError, ValueError) as error:
            print(f"Preparation failed: {error}")
        except KeyboardInterrupt:
            print("Interrupted. Checkpoint retained; use /continue or /stop.")
