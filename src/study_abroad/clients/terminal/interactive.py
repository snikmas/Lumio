"""Compact local menus over the shared checkpointed chat service."""

import json
import shutil
import sqlite3
import sys
from collections.abc import Callable, Sequence
from contextlib import redirect_stdout
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.application.sessions import ChatSessions
from study_abroad.clients.terminal import terminal_menus
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.clients.terminal.contracts import (
    ActivityEvent,
    ChatView,
    ReadInput,
    RuntimeFactory,
    RuntimePolicy,
    StopView,
    complete_chat_view,
    terminal_messages,
)
from study_abroad.clients.terminal.menu import choose, clipped
from study_abroad.clients.terminal.preferences import PreferenceStore, hosts
from study_abroad.clients.terminal.preparation_controls import run_preparation_control
from study_abroad.clients.terminal.preparation_tasks import run_task_control
from study_abroad.clients.terminal.rendering import show_message
from study_abroad.clients.terminal.streams import SafeOutput as SafeOutput
from study_abroad.clients.terminal.terminal_text import HELP, MODELS, QUICK_HELP, ROUTES, SUMMARY
from study_abroad.clients.terminal.timeline import (
    TurnTimeline,
    last_visible_message_id,
    show_history,
    show_timeline_event,
    visible_messages,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.local_activity import observe_activity
from study_abroad.infrastructure.persistence.sessions import SessionStore
from study_abroad.infrastructure.private_files import private_directory
from study_abroad.infrastructure.providers.errors import ProviderError


def show_tools(view: ChatView) -> None:
    found = False
    for message in terminal_messages(view):
        data = message["data"]
        for call in data.get("tool_calls", []):
            found = True
            print(f"Tool: {call['name']}\n  args: {json.dumps(call['args'], indent=2)}")
        if message["type"] == "tool":
            found = True
            print(f"Result: {data.get('name')}\n{data['content']}")
    if not found:
        print("No tool calls in this chat.")


class Terminal:
    def __init__(
        self,
        *,
        read: ReadInput | None = None,
        runtime_factory: RuntimeFactory = create_chat_runtime,
    ) -> None:
        self.read = read or input
        self.interactive = read is None
        self.factory = runtime_factory
        self.store = PreferenceStore()
        self.prefs, self.first_run = self.store.load()
        self.runtime: ChatSessions | None = None
        self.identifier: str | None = None
        self.thinking = False  # Explicit per-terminal opt-in; never inferred from cloud consent.
        self.drafts: dict[str | None, str] = {}
        self.dispatches: dict[str | None, tuple[str, str]] = {}
        self.timeline: TurnTimeline | None = None

    @property
    def draft(self) -> str | None:
        return self.drafts.get(self.identifier)

    @draft.setter
    def draft(self, message: str | None) -> None:
        if message is None:
            self.drafts.pop(self.identifier, None)
        else:
            self.drafts[self.identifier] = message

    def menu[T](
        self,
        title: str,
        choices: Sequence[tuple[str, T]],
        *,
        default: T | None = None,
        subtitle: str = "",
    ) -> T | None:
        return choose(
            title,
            choices,
            read=self.read,
            default=default,
            subtitle=subtitle,
            interactive=self.interactive,
        )

    def model_label(self, route: str | None = None) -> str:
        if route is not None:
            provider = ROUTES.get(route)
            return MODELS[provider] if provider is not None else "Recorded model (see Advanced)"
        if self.identifier and self.runtime is not None:
            config = self.runtime.runtime_configuration
            assert config is not None
            return MODELS[config["provider"]]
        return MODELS[self.prefs.provider]

    def home(self) -> bool:
        return terminal_menus.home(self)

    def details(self, title: str, text: str) -> None:
        terminal_menus.details(self, title, text)

    def help_menu(self) -> None:
        terminal_menus.help_menu(self)

    def display_menu(self) -> None:
        terminal_menus.display_menu(self)

    def settings_menu(self) -> None:
        terminal_menus.settings_menu(self)

    def advanced_menu(self) -> None:
        terminal_menus.advanced_menu(self)

    def notice(self, title: str, message: str) -> None:
        terminal_menus.notice(self, title, message)

    def chat_header(self) -> None:
        terminal_menus.chat_header(self)

    def new_chat(self, title: str = "New chat") -> bool:
        rt = self.build()
        identifier = rt.create(title)["session_id"]
        self.runtime, self.identifier = rt, identifier
        if not self.approve():
            return False
        self.chat_header()
        return True

    def build(self, provider: str | None = None, policy: JsonObject | None = None) -> ChatSessions:
        provider = provider or self.prefs.provider
        checked_policy = TypeAdapter(RuntimePolicy).validate_python(policy or {})
        fixtures = Path(self.prefs.fixtures) if self.prefs.fixtures else None
        rt = self.factory(
            workspace=self.prefs.active_workspace,
            provider=provider,
            fixtures=fixtures if provider == "fixture" else None,
            source_hosts=None
            if provider == "fixture"
            else checked_policy.get("source_hosts", self.prefs.source_hosts),
            search_provider=checked_policy.get("search_provider", "none"),
        )
        # A standalone terminal deliberately owns no worker. Do not enqueue stranded work.
        rt.tools = [tool for tool in rt.tools if tool.name != "research_job"]
        return rt

    def ensure_chat(self) -> ChatSessions:
        if self.identifier is None:
            rt = self.build()
            identifier = rt.create()["session_id"]
            self.runtime, self.identifier = rt, identifier
        assert self.runtime is not None
        return self.runtime

    @property
    def active_id(self) -> str:
        assert self.identifier is not None
        return self.identifier

    def disclose(self, route: str) -> bool:
        return terminal_menus.disclose(self, route)

    def approve(self) -> bool:
        rt = self.ensure_chat()
        view = rt.view(self.active_id)
        if rt.route == "fixture" or view["cloud_consent"]:
            return True
        if not self.disclose(rt.route):
            print("Not sent; chat retained without cloud approval.")
            return False
        rt.grant_consent(
            self.active_id,
            expected_route=view["route"],
            expected_revision=view["consent_revision"],
            expected_context=view["context_revision"],
        )
        return True

    def select_route(self, *, model_only: bool = False) -> None:
        terminal_menus.select_route(self, model_only=model_only)

    def resume(self, argument: str) -> bool | None:
        store = SessionStore(self.prefs.active_workspace / "chats")
        if not argument:
            rows = store.list()
            if not rows:
                self.notice("Saved chats", "No saved chats yet. Choose Start a new chat.")
                return False
            selected = self.menu(
                "Saved chats",
                [
                    (
                        f"{row['session_id'][:8]} · {row['title']} · "
                        f"{self.model_label(row['route'])}",
                        row["session_id"],
                    )
                    for row in rows
                ],
            )
            if not selected:
                return None
            argument = selected
        info = store.get(argument)
        provider = ROUTES.get(info["route"])
        if provider is None or (provider == "fixture") != (self.prefs.provider == "fixture"):
            raise ValueError(
                "Select the chat's live/fixture mode before resuming; no fallback used."
            )
        rt = self.build(provider, info["policy"])
        view = rt.view(argument)  # Exact recorded policy, including fixture fingerprint.
        self.runtime, self.identifier = rt, view["session_id"]
        if not self.approve():
            return False
        width = max(20, shutil.get_terminal_size((80, 24)).columns - 1)
        print(clipped(f"Resumed [{argument[:8]}]: {view['title']}", width))
        conversation = visible_messages(view)
        for message in conversation[-2:]:
            show_message(message["type"], message["data"]["content"])
        self.chat_header()
        if view["pending"]:
            print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
        return True

    def show(self, view: ChatView, *, history: bool = False) -> None:
        if view["pending"]:
            print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
        if history and self.runtime is not None:
            show_history(
                view, ActivityHistory(self.runtime).read(view["session_id"]), self.display_event
            )
            return
        for message in terminal_messages(view) if history else terminal_messages(view)[-1:]:
            if message["type"] in {"human", "ai"} and message["data"]["content"]:
                show_message(message["type"], message["data"]["content"])

    def activity(self, event: ActivityEvent) -> None:
        if self.timeline is not None:
            self.timeline.observe(event)
        else:
            self.publish_event(event)

    def publish_event(self, event: ActivityEvent, *, content: str | None = None) -> None:
        if self.runtime is not None and self.identifier:
            try:
                ActivityHistory(self.runtime).append(self.identifier, event)
            except (OSError, sqlite3.Error, ValueError):
                print("Activity storage unavailable; chat checkpoints remain authoritative.")
        display = (
            self.thinking
            if event["kind"] == "reasoning"
            else event["kind"] in {"turn", "message"} or self.prefs.activity
        )
        if display:
            self.display_event(event, content=content)

    def display_event(self, event: ActivityEvent, *, content: str | None = None) -> None:
        if event["kind"] != "reasoning" or self.thinking:
            show_timeline_event(event, content=content)

    def show_activity(self, event: ActivityEvent) -> None:
        show_timeline_event(event)

    def dispatch(
        self,
        action: Callable[[], StopView | None],
        before: ChatView,
        *,
        message: str | None = None,
        message_id: str | None = None,
        scope: str = "turn",
    ) -> StopView | None:
        """Scope timing/usage to this invocation, not the saved session lifetime."""
        after_message_id = last_visible_message_id(before)
        timeline = TurnTimeline(
            self.publish_event,
            route=self.model_label(),
            scope=scope,
            after_message_id=after_message_id,
        )
        self.timeline = timeline
        if message is not None:
            timeline.message("human", message_id, message)
        try:
            with observe_activity(self.activity, summaries=self.thinking):
                view = action()
        except BaseException as error:
            try:
                current = self.ensure_chat().view(self.active_id)
            except (ChatError, ApplicationStorageError, OSError, sqlite3.Error, ValueError):
                current = None
            accepted = (
                any(m["data"].get("id") == message_id for m in terminal_messages(current))
                if current is not None and message_id
                else None
            )
            code = getattr(error, "code", None)
            status = (
                "interrupted"
                if isinstance(error, KeyboardInterrupt)
                else "stopped"
                if code in {"stopped", "session_stopped", "cancelled"}
                else "rejected"
                if accepted is False or code == "no_pending_turn"
                else "failed"
            )
            timeline.finish(status, pending=bool(current and current["pending"]))
            raise
        else:
            if view is not None:
                if not complete_chat_view(view):
                    timeline.finish(view["status"], pending=bool(view["pending"]))
                    return view
                previous = {m["data"].get("id") for m in terminal_messages(before)}
                for item in terminal_messages(view):
                    data = item["data"]
                    if (
                        item["type"] == "ai"
                        and data.get("id") not in previous
                        and not data.get("tool_calls")
                    ):
                        timeline.message("ai", data.get("id"), data["content"])
                status = (
                    "stopping"
                    if view.get("status") == "stopping"
                    else "stopped"
                    if scope == "/stop"
                    or view.get("status") == "stopped"
                    or view.get("error_code") in {"stopped", "session_stopped", "cancelled"}
                    else "pending"
                    if view["pending"]
                    else "completed"
                )
                timeline.finish(status, pending=bool(view["pending"]))
                if view["pending"]:
                    print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
            else:
                timeline.finish("request finished")
            return view
        finally:
            self.timeline = None

    def handle(self, text: str) -> bool:
        command, _, argument = text.partition(" ")
        argument = argument.strip()
        if command in {"/quit", "/exit"}:
            return False
        if command == "/help":
            print(HELP if argument == "all" else QUICK_HELP)
        elif command in {"/menu", "/setup"}:
            return self.home()
        elif command in {"/provider", "/model"}:
            self.select_route(model_only=command == "/model")
        elif command == "/settings":
            if argument == "reset":
                self.store.save(self.prefs, reset=True)
                print("Current terminal preferences saved.")
            else:
                self.settings_menu()
        elif command == "/workspace":
            if argument:
                path = Path(argument).expanduser().absolute()
                other = (
                    self.prefs.workspace
                    if self.prefs.provider == "fixture"
                    else (self.prefs.fixture_workspace)
                )
                if path.resolve() == Path(other).resolve():
                    raise ValueError("Live and fixture workspaces must be separate.")
                private_directory(path)
                key = "fixture_workspace" if self.prefs.provider == "fixture" else "workspace"
                self.prefs = (
                    replace(self.prefs, fixture_workspace=str(path))
                    if key == "fixture_workspace"
                    else replace(self.prefs, workspace=str(path))
                )
                self.store.save(self.prefs)
                self.runtime, self.identifier = None, None
                print("Workspace changed; no chat identity or cloud approval transferred.")
            print(f"Workspace: {self.prefs.active_workspace}")
        elif command == "/sources":
            if argument:
                self.prefs = replace(self.prefs, source_hosts=hosts(argument))
                self.store.save(self.prefs)
                print("Source hosts saved for NEW chats; current chat keeps its recorded policy.")
            print("Source hosts: " + ", ".join(self.prefs.source_hosts))
        elif command == "/sessions":
            for row in SessionStore(self.prefs.active_workspace / "chats").list():
                print(f"{row['session_id']} {row['title']} [{row['route']}]")
        elif command == "/resume":
            self.resume(argument)
        elif command == "/new":
            self.new_chat(argument or "New chat")
        elif command in {"/activity", "/thinking"}:
            if command == "/thinking":
                print(SUMMARY)
                if argument in {"on", "off"}:
                    self.thinking = argument == "on"
                print(f"Provider observation: {'on' if self.thinking else 'off'} (this terminal).")
            elif argument in {"on", "off"}:
                self.prefs = replace(self.prefs, activity=argument == "on")
                self.store.save(self.prefs)
            events = (
                ActivityHistory(self.ensure_chat()).read(self.identifier) if self.identifier else []
            )
            for event in events:
                if (
                    command == "/thinking"
                    and event["kind"] == "reasoning"
                    or command == "/activity"
                    and (event["kind"] != "reasoning" or self.thinking)
                ):
                    self.show_activity(event)
            if command == "/thinking" and not any(e["kind"] == "reasoning" for e in events):
                print("No provider reasoning or summary captured for this chat.")
        elif command in {"/history", "/tools"}:
            rt = self.ensure_chat()
            view = rt.view(self.active_id)
            self.show(view, history=True) if command == "/history" else show_tools(view)
        elif command == "/local-only":
            self.ensure_chat().consent(self.active_id, granted=False)
            print("Cloud approval revoked for this chat.")
        elif command in {"/continue", "/stop", "/select"}:
            rt = self.ensure_chat()
            if command == "/continue" and not self.approve():
                return True
            if command == "/select":
                rt.select(self.active_id, argument)
            else:
                before = rt.view(self.active_id)
                self.dispatch(
                    lambda: (
                        rt.stop(self.active_id)
                        if command == "/stop"
                        else rt.continue_pending(self.active_id)
                    ),
                    before,
                    scope=command,
                )
        elif command.startswith("/") and command != "/send-draft":
            from study_abroad.clients.terminal.preparation_controls import CONTROLS
            from study_abroad.clients.terminal.preparation_tasks import COMMANDS

            known = (
                set(CONTROLS)
                | set(COMMANDS)
                | {
                    "/choose",
                    "/documents",
                    "/document",
                    "/attach-document",
                    "/refresh-saved",
                    "/status",
                }
            )
            if command not in known:
                print("Unknown command. Use /help; slash commands are never sent to a model.")
                return True
            rt = self.ensure_chat()
            if command == "/status":
                command = "/application-status"
            # Shared controls can perform synchronous cloud inspection; use the same consent.
            local = {
                "/application-status",
                "/clarify",
                "/workflows",
                "/workflow",
                "/activate-workflow",
                "/documents",
                "/document",
            }
            if command not in local and not self.approve():
                return True
            config = rt.runtime_configuration
            assert config is not None
            args = SimpleNamespace(
                workspace=config["workspace"],
                provider=config["provider"],
                fixtures_dir=config["fixtures"],
                source_host=config["source_hosts"],
                search_provider=config["search_provider"],
            )

            def control() -> None:
                if not run_task_control(command, argument, runtime=rt, session_id=self.active_id):
                    run_preparation_control(
                        command, argument, args=args, runtime=rt, session_id=self.active_id
                    )

            if command in local:
                control()
            else:
                self.dispatch(control, rt.view(self.active_id), scope=command)
        elif self.approve_message(command, text):
            rt = self.ensure_chat()
            message = self.draft
            assert message is not None
            before = rt.view(self.active_id)
            message_id = str(uuid4())
            self.dispatches[self.identifier] = (message, message_id)
            try:
                self.dispatch(
                    lambda: rt.send(
                        self.active_id,
                        message,
                        reply_language="en",
                        expected_context=before["context_revision"],
                        message_id=message_id,
                    ),
                    before,
                    message=message,
                    message_id=message_id,
                )
            except BaseException:
                self.reconcile_draft()
                raise
            self.draft = None
            self.dispatches.pop(self.identifier, None)
        return True

    def reconcile_draft(self) -> bool:
        """Checkpointed input belongs to recovery, never to the unsent draft slot."""
        attempt = self.dispatches.get(self.identifier)
        if attempt is None:
            return True
        message, message_id = attempt
        try:
            view = self.ensure_chat().view(self.active_id)
        except (ChatError, ApplicationStorageError, OSError, sqlite3.Error, ValueError):
            print("Send status unavailable. Check /history before retrying; draft retained.")
            return False
        accepted = any(
            item["type"] == "human"
            and item["data"]["id"] == message_id
            and item["data"]["content"] == message
            for item in terminal_messages(view)
        )
        if accepted and self.draft == message:
            self.draft = None
            if view["pending"]:
                print("Message saved. Use /continue or /stop to recover this turn.")
        self.dispatches.pop(self.identifier, None)
        return True

    def approve_message(self, command: str, text: str) -> bool:
        if not self.reconcile_draft():
            return False
        message = self.draft if command == "/send-draft" else text
        if not message:
            print("No unsent draft.")
            return False
        rt = self.ensure_chat()
        self.draft = message
        view = rt.view(self.active_id)
        if rt.route != "fixture" and not view["cloud_consent"]:
            self.approve()
            print("Not sent; draft retained. Use /send-draft or type your message to send.")
            timeline = TurnTimeline(
                self.publish_event,
                route=self.model_label(),
                scope="send",
                after_message_id=last_visible_message_id(view),
            )
            timeline.finish("rejected")
            return False
        return True

    def run(self) -> int:
        with redirect_stdout(SafeOutput(sys.stdout)):
            # Opening menus never creates a runtime, probes access or rewrites preferences.
            show_home = True
            try:
                if self.store.warning:
                    self.notice("Terminal settings need attention", self.store.warning)
                while True:
                    try:
                        if show_home:
                            if not self.home():
                                break
                            show_home = False
                        text = self.read("You> ").strip()
                        if text:
                            with observe_activity(self.activity, summaries=self.thinking):
                                if not self.handle(text):
                                    break
                    except (ChatError, ProviderError, ResearchFailure) as error:
                        message = f"{error.code}: {error}"
                        if show_home:
                            self.notice("Could not open chat", message)
                        else:
                            print(message)
                    except (
                        ApplicationStorageError,
                        LookupError,
                        ValueError,
                        OSError,
                        sqlite3.Error,
                    ):
                        message = "Local action failed. Check paths and settings; data retained."
                        if show_home:
                            self.notice("Could not open chat", message)
                        else:
                            print(message)
                    except KeyboardInterrupt:
                        print("Interrupted. Checkpoint retained; /continue or /stop to recover.")
                        break
            except (EOFError, KeyboardInterrupt):
                pass
            print("Chat and checkpoints retained." if self.identifier else "No active chat.")
        return 0
