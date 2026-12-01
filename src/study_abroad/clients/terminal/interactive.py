"""Compact local menus over the shared checkpointed chat service."""

import json
import shutil
import sqlite3
import sys
import textwrap
from contextlib import redirect_stdout
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from study_abroad.agent.chat import ChatError
from study_abroad.application.ai_settings import DEEPSEEK_ROUTE, SUBSCRIPTION_ROUTES
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.clients.terminal.menu import choose, clipped
from study_abroad.clients.terminal.preferences import PreferenceStore, hosts
from study_abroad.clients.terminal.preparation_controls import run_preparation_control
from study_abroad.clients.terminal.preparation_tasks import run_task_control
from study_abroad.clients.terminal.rendering import show_message
from study_abroad.clients.terminal.timeline import TurnTimeline, show_history, show_timeline_event
from study_abroad.infrastructure.local_activity import observe_activity, safe_text
from study_abroad.infrastructure.persistence.sessions import SessionStore
from study_abroad.infrastructure.private_files import private_directory
from study_abroad.infrastructure.providers.errors import ProviderError

ROUTES = {**SUBSCRIPTION_ROUTES, DEEPSEEK_ROUTE: "deepseek", "fixture": "fixture"}
MODELS = {
    "codex-subscription-sol": "ChatGPT subscription · GPT-6.1 Sol · High",
    "codex-subscription": "ChatGPT subscription · GPT-6 Luna · High",
    "deepseek": "DeepSeek · Flash · High",
    "fixture": "Offline demo · Synthetic model",
}
SUMMARY = (
    "Thinking shows only provider-supplied summaries or reasoning, never hidden reasoning. "
    "Opt-in for this terminal; kept locally and never sent as future model input."
)
QUICK_HELP = """Chat and navigation
  /new, /resume      Start or resume a chat
  /menu             Open the Lumio menu
  /provider, /model Choose AI
  /thinking on|off  Show provider thinking
  /tools, /activity Inspect tool calls and activity
  /settings         Open settings
  /continue, /stop  Recover pending work
  /send-draft       Send your retained draft
  /help all         See every command and examples
  /quit             Exit; chat stays saved
"""

HELP = """Chat and navigation
  Type a message to send; selecting a menu never sends a message.
  /new [title]             Fresh chat; no inherited cloud approval
  /sessions, /resume [ID]  List chats; resume their recorded route and source policy
  /history                Transcript; use /tools for bounded tool args/results
  /tools                  Inspect tool calls and results for this chat
  /send-draft             Explicitly send a retained unsent message
  /quit                   Exit; checkpoints are retained (also EOF/Ctrl+C)
Routes and settings
  /provider, /model        Supported provider/model menus; live models use high reasoning
  /setup, /menu, /settings Menus; /settings reset explicitly replaces malformed prefs
  /workspace [PATH]       Show/change workspace; detach chat and approval
  /sources [HOST ...]     Show/change exact source allowlist for NEW chats
  /local-only             Revoke this chat's cloud-context consent
  /activity [on|off]       Inspect events; toggle intermediate live events only
  /thinking [on|off]      Opt-in provider summaries/reasoning; inspect local history
Preparation (shared local controls, not another agent)
  /select APPLICATION_ID  Select a saved application
  /status [ID]            Read saved status (no model call)
  /application-status, /clarify, /pause, /resume-application, /prepare, /refresh [ID]
  /choose RESOLUTION_ID CHOICE [APPLICATION_ID]   Resolve an ambiguous target
  /workflows, /workflow [ID], /activate-workflow ID_OR_LABEL
  /start-workflow JSON    Synchronous admission-only source inspection; does not save
    /start-workflow {"source_url":"https://example.edu/p","allow_provisional":true}
  /answer-workflow TEXT, /retry-workflow, /continue-workflow, /refresh-workflow
  /save-workflow          Explicitly save the reviewed active preview
  /revise-workflow JSON   Revise the active request
  /documents [ID], /document DOCUMENT_ID [ID]
  /attach-document DOCUMENT_ID VERSION [ID], /refresh-saved VERSION [ID]
  /continue, /stop        Continue checkpointed work, or explicitly stop it
Research limits
  No background worker is started here. Queue tools are unavailable in this client;
  use synchronous /start-workflow and its retained controls. Existing web jobs are
  unchanged; use the web's job controls and worker for those jobs.
  Inspection assesses initial admission requirements, not fees/funding/eligibility.
  Offline fixtures are synthetic and stored separately from live sessions.
  Provider sign-in stays with Codex/OMP; no .env or credential editing here.
"""


class SafeOutput:
    """Escape external terminal controls even from the shared print-based controls."""

    def __init__(self, stream):
        self.stream = stream

    def write(self, text):
        self.stream.write(safe_text(text))
        self.stream.flush()
        return len(text)

    def flush(self):
        self.stream.flush()


def show_tools(view):
    found = False
    for message in view["messages"]:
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
    def __init__(self, *, read=None, runtime_factory=create_chat_runtime):
        self.read = read or input
        self.interactive = read is None
        self.factory = runtime_factory
        self.store = PreferenceStore()
        self.prefs, self.first_run = self.store.load()
        self.runtime = None
        self.identifier = None
        self.thinking = False  # Explicit per-terminal opt-in; never inferred from cloud consent.
        self.drafts = {}
        self.dispatches = {}
        self.timeline = None

    @property
    def draft(self):
        return self.drafts.get(self.identifier)

    @draft.setter
    def draft(self, message):
        if message is None:
            self.drafts.pop(self.identifier, None)
        else:
            self.drafts[self.identifier] = message

    def menu(self, title, choices, *, default=None, subtitle=""):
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
            return MODELS[self.runtime.runtime_configuration["provider"]]
        return MODELS[self.prefs.provider]

    def home(self):
        while True:
            action = self.menu(
                "Lumio",
                [
                    ("Start a new chat", "new"),
                    ("Resume a chat", "resume"),
                    ("Provider & model", "provider"),
                    ("Display", "display"),
                    ("Help", "help"),
                    ("Advanced settings", "advanced"),
                    ("Exit", "exit"),
                ],
                subtitle=self.model_label() + "\nYour study-abroad workspace",
            )
            if action == "exit":
                return False
            if action is None:
                if self.identifier:
                    self.chat_header()
                    return True
                return False
            if action == "new":
                if self.new_chat():
                    return True
            elif action == "resume":
                if self.resume(""):
                    return True
            elif action == "provider":
                self.select_route()
            elif action == "display":
                self.display_menu()
            elif action == "help":
                self.help_menu()
            elif action == "advanced":
                self.advanced_menu()

    def details(self, title, text):
        width = max(10, shutil.get_terminal_size((80, 24)).columns - 6)
        lines = []
        for paragraph in safe_text(text).splitlines():
            lines.extend(textwrap.wrap(paragraph, width=width) or [""])
        self.menu(title, [(line, None) for line in lines], subtitle="↑/↓ Scroll · Enter/Esc Back")

    def help_menu(self):
        action = self.menu(
            "Help",
            [("Back", None), ("All commands", "all")],
            subtitle=(
                "/new or /resume — chat\n/provider — change AI\n"
                "/thinking on · /tools — inspect activity\n/settings — preferences\n"
                "/continue or /stop — recover pending work"
            ),
        )
        if action == "all":
            self.details("All commands", HELP)

    def display_menu(self):
        while True:
            action = self.menu(
                "Display",
                [
                    (f"Intermediate events: {'On' if self.prefs.activity else 'Off'}", "activity"),
                    (f"Thinking: {'On' if self.thinking else 'Off'} (this terminal)", "thinking"),
                    ("Back", None),
                ],
                subtitle="Thinking shows only provider-supplied summaries or reasoning.",
            )
            if action is None:
                return
            if action == "thinking":
                self.thinking = not self.thinking
            else:
                self.prefs = replace(self.prefs, activity=not self.prefs.activity)
                self.store.save(self.prefs)

    def settings_menu(self):
        while True:
            action = self.menu(
                "Settings",
                [
                    ("Provider & model", "provider"),
                    ("Display & thinking", "display"),
                    ("Advanced settings", "advanced"),
                    ("Back", None),
                ],
                subtitle=self.model_label(),
            )
            if action is None:
                return
            if action == "provider":
                self.select_route()
            elif action == "display":
                self.display_menu()
            else:
                self.advanced_menu()

    def advanced_menu(self):
        while True:
            action = self.menu(
                "Advanced settings",
                [
                    ("Workspace & source hosts", "workspace"),
                    ("Chat & route details", "details"),
                    ("Research limits & all commands", "help"),
                    ("Reset malformed preferences", "reset"),
                    ("Back", None),
                ],
            )
            if action is None:
                return
            if action == "workspace":
                self.details(
                    "Workspace & sources",
                    f"Workspace: {self.prefs.active_workspace}\n"
                    + "Source hosts: "
                    + ", ".join(self.prefs.source_hosts)
                    + "\n/workspace PATH detaches the chat."
                    + "\n/sources HOST changes NEW chats only.",
                )
            elif action == "details":
                self.details(
                    "Chat & route details",
                    f"Chat: {self.identifier or 'None'}\n"
                    f"Route: {self.runtime.route if self.runtime else 'No active chat'}\n"
                    f"New-chat default: {self.prefs.provider}\n"
                    "Access checked on send. Sign-in stays with Codex/OMP.\n"
                    f"Preferences: {self.store.path}",
                )
            elif action == "help":
                self.details("All commands & research limits", HELP)
            elif (
                self.menu(
                    "Replace malformed preferences?",
                    [("Back — keep original", None), ("Save current preferences", "reset")],
                    subtitle="Only terminal preferences change; chats and workspace remain.",
                )
                == "reset"
            ):
                self.store.save(self.prefs, reset=True)
                print("Current terminal preferences saved.")

    def notice(self, title, message):
        self.menu(title, [("Back", None)], subtitle=message)

    def chat_header(self):
        print(self.model_label() + " · /menu Menu · /help Help")

    def new_chat(self, title="New chat"):
        rt = self.build()
        identifier = rt.create(title)["session_id"]
        self.runtime, self.identifier = rt, identifier
        if not self.approve():
            return False
        self.chat_header()
        return True

    def build(self, provider=None, policy=None):
        provider = provider or self.prefs.provider
        policy = policy or {}
        fixtures = Path(self.prefs.fixtures) if self.prefs.fixtures else None
        rt = self.factory(
            workspace=self.prefs.active_workspace,
            provider=provider,
            fixtures=fixtures if provider == "fixture" else None,
            source_hosts=None
            if provider == "fixture"
            else policy.get("source_hosts", self.prefs.source_hosts),
            search_provider=policy.get("search_provider", "none"),
        )
        # A standalone terminal deliberately owns no worker. Do not enqueue stranded work.
        rt.tools = [tool for tool in rt.tools if tool.name != "research_job"]
        return rt

    def ensure_chat(self):
        if self.identifier is None:
            rt = self.build()
            identifier = rt.create()["session_id"]
            self.runtime, self.identifier = rt, identifier
        assert self.runtime is not None
        return self.runtime

    def disclose(self, route):
        return (
            self.menu(
                "Allow AI for this chat?",
                [("Back / Not now — keep local", None), ("Allow for this chat", True)],
                subtitle=(
                    self.model_label(route)
                    + "\nMessages and application-tool results go to this provider."
                    + "\nPrivate documents, submission and payment are not approved."
                ),
            )
            is True
        )

    def approve(self):
        rt = self.ensure_chat()
        view = rt.view(self.identifier)
        if rt.route == "fixture" or view["cloud_consent"]:
            return True
        if not self.disclose(rt.route):
            print("Not sent; chat retained without cloud approval.")
            return False
        rt.grant_consent(
            self.identifier,
            expected_route=view["route"],
            expected_revision=view["consent_revision"],
            expected_context=view["context_revision"],
        )
        return True

    def select_route(self, *, model_only=False):
        current = (
            self.runtime.runtime_configuration["provider"]
            if self.identifier and self.runtime is not None
            else self.prefs.provider
        )
        provider_group = (
            "deepseek"
            if current == "deepseek"
            else ("fixture" if current == "fixture" else "subscription")
        )
        choices = {
            "subscription": [
                ("GPT-6.1 Sol · High", "codex-subscription-sol"),
                ("GPT-6 Luna · High", "codex-subscription"),
            ],
            "deepseek": [("DeepSeek Flash · High", "deepseek")],
            "fixture": [("Synthetic fixture model", "fixture")],
        }
        while True:
            if not model_only:
                selected_group = self.menu(
                    "Provider",
                    [
                        ("ChatGPT subscription", "subscription"),
                        ("DeepSeek", "deepseek"),
                        ("Offline demo — synthetic fixtures", "fixture"),
                    ],
                    default=provider_group,
                    subtitle="Access checked when you send; existing Codex/OMP sign-ins.",
                )
                if selected_group is None:
                    return
            else:
                selected_group = provider_group
            provider = self.menu("Model", choices[selected_group], default=current)
            if provider is not None:
                break
            if model_only:
                return
        fixtures = self.prefs.fixtures
        if provider == "fixture" and fixtures is None:
            answer = self.read("Synthetic programme fixture directory (Enter cancels): ").strip()
            if not answer:
                return
            path = Path(answer).expanduser().absolute()
            if not path.is_dir() or not list(path.glob("*.json")):
                raise ValueError("Choose a directory containing synthetic programme JSON fixtures.")
            fixtures = str(path)
        route = next(r for r, p in ROUTES.items() if p == provider)
        if self.identifier and self.runtime is not None and self.runtime.route != route:
            if provider == "fixture" or self.runtime.route == "fixture":
                print("Switching fixture/live mode detaches the chat; records remain separate.")
                self.runtime, self.identifier = None, None
            else:
                target = self.build(provider, self.runtime.policy)
                if not self.disclose(target.route):
                    print("Route unchanged; no message sent.")
                    return
                target.transition_route(
                    self.identifier, expected_route=self.runtime.route, cloud_consent=True
                )
                self.runtime = target
        self.prefs = replace(self.prefs, provider=provider, fixtures=fixtures)
        self.store.save(self.prefs)
        print(f"Selected {MODELS[provider]}. No message sent.")

    def resume(self, argument):
        store = SessionStore(self.prefs.active_workspace / "chats")
        if not argument:
            rows = store.list()
            if not rows:
                self.notice("Saved chats", "No saved chats yet. Choose Start a new chat.")
                return False
            argument = self.menu(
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
            if not argument:
                return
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
        conversation = [
            m for m in view["messages"] if m["type"] in {"human", "ai"} and m["data"]["content"]
        ]
        for message in conversation[-2:]:
            show_message(message["type"], message["data"]["content"])
        self.chat_header()
        if view["pending"]:
            print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
        return True

    def show(self, view, *, history=False):
        if view["pending"]:
            print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
        if history and self.runtime is not None:
            show_history(
                view, ActivityHistory(self.runtime).read(view["session_id"]), self.display_event
            )
            return
        for message in view["messages"] if history else view["messages"][-1:]:
            if message["type"] in {"human", "ai"} and message["data"]["content"]:
                show_message(message["type"], message["data"]["content"])

    def activity(self, event):
        if self.timeline is not None:
            self.timeline.observe(event)
        else:
            self.publish_event(event)

    def publish_event(self, event, *, content=None):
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

    def display_event(self, event, *, content=None):
        if event["kind"] != "reasoning" or self.thinking:
            show_timeline_event(event, content=content)

    def show_activity(self, event):
        show_timeline_event(event)

    def dispatch(self, action, before, *, message=None, message_id=None, scope="turn"):
        """Scope timing/usage to this invocation, not the saved session lifetime."""
        after_message_id = next(
            (
                m["data"].get("id")
                for m in reversed(before["messages"])
                if m["type"] in {"human", "ai"} and m["data"]["content"]
            ),
            None,
        )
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
                current = self.runtime.view(self.identifier)
            except (ChatError, ApplicationStorageError, OSError, sqlite3.Error, ValueError):
                current = None
            accepted = (
                any(m["data"].get("id") == message_id for m in current["messages"])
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
                previous = {m["data"].get("id") for m in before["messages"]}
                for item in view.get("messages", []):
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

    def handle(self, text):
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
                self.prefs = replace(self.prefs, **{key: str(path)})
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
            events = ActivityHistory(self.runtime).read(self.identifier) if self.identifier else []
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
            view = rt.view(self.identifier)
            self.show(view, history=True) if command == "/history" else show_tools(view)
        elif command == "/local-only":
            self.ensure_chat().consent(self.identifier, granted=False)
            print("Cloud approval revoked for this chat.")
        elif command in {"/continue", "/stop", "/select"}:
            rt = self.ensure_chat()
            if command == "/continue" and not self.approve():
                return True
            if command == "/select":
                rt.select(self.identifier, argument)
            else:
                before = rt.view(self.identifier)
                self.dispatch(
                    lambda: (
                        rt.stop(self.identifier)
                        if command == "/stop"
                        else rt.continue_pending(self.identifier)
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
            args = SimpleNamespace(
                workspace=config["workspace"],
                provider=config["provider"],
                fixtures_dir=config["fixtures"],
                source_host=config["source_hosts"],
                search_provider=config["search_provider"],
            )

            def control():
                if not run_task_control(command, argument, runtime=rt, session_id=self.identifier):
                    run_preparation_control(
                        command, argument, args=args, runtime=rt, session_id=self.identifier
                    )

            if command in local:
                control()
            else:
                self.dispatch(control, rt.view(self.identifier), scope=command)
        elif self.approve_message(command, text):
            rt = self.ensure_chat()
            message = self.draft
            before = rt.view(self.identifier)
            message_id = str(uuid4())
            self.dispatches[self.identifier] = (message, message_id)
            try:
                self.dispatch(
                    lambda: rt.send(
                        self.identifier,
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

    def reconcile_draft(self):
        """Checkpointed input belongs to recovery, never to the unsent draft slot."""
        attempt = self.dispatches.get(self.identifier)
        if attempt is None:
            return True
        message, message_id = attempt
        try:
            view = self.ensure_chat().view(self.identifier)
        except (ChatError, ApplicationStorageError, OSError, sqlite3.Error, ValueError):
            print("Send status unavailable. Check /history before retrying; draft retained.")
            return False
        accepted = any(
            item["type"] == "human"
            and item["data"]["id"] == message_id
            and item["data"]["content"] == message
            for item in view["messages"]
        )
        if accepted and self.draft == message:
            self.draft = None
            if view["pending"]:
                print("Message saved. Use /continue or /stop to recover this turn.")
        self.dispatches.pop(self.identifier, None)
        return True

    def approve_message(self, command, text):
        if not self.reconcile_draft():
            return False
        message = self.draft if command == "/send-draft" else text
        if not message:
            print("No unsent draft.")
            return False
        rt = self.ensure_chat()
        self.draft = message
        view = rt.view(self.identifier)
        if rt.route != "fixture" and not view["cloud_consent"]:
            self.approve()
            print("Not sent; draft retained. Use /send-draft or type your message to send.")
            timeline = TurnTimeline(self.publish_event, route=self.model_label(), scope="send")
            timeline.finish("rejected")
            return False
        return True

    def run(self):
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
