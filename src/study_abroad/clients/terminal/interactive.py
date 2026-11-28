"""Line-oriented Lumio client over the shared checkpointed chat service."""

import json
import sqlite3
import sys
from contextlib import redirect_stdout
from dataclasses import asdict, replace
from pathlib import Path
from types import SimpleNamespace

from study_abroad.agent.chat import ChatError
from study_abroad.application.ai_settings import DEEPSEEK_ROUTE, SUBSCRIPTION_ROUTES
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.clients.terminal.preferences import PreferenceStore, hosts
from study_abroad.clients.terminal.preparation_controls import run_preparation_control
from study_abroad.clients.terminal.preparation_tasks import run_task_control
from study_abroad.infrastructure.local_activity import observe_activity, safe_text
from study_abroad.infrastructure.persistence.sessions import SessionStore
from study_abroad.infrastructure.private_files import private_directory
from study_abroad.infrastructure.providers.errors import ProviderError

ROUTES = {**SUBSCRIPTION_ROUTES, DEEPSEEK_ROUTE: "deepseek", "fixture": "fixture"}
SUMMARY = (
    "Opt-in /thinking on: Codex provider summaries; DeepSeek provider-returned reasoning "
    "(not a summary). Bounded/redacted local history only; never future model input. "
    "No provider text means an explicit unavailable event, not reconstructed reasoning."
)
HELP = """Chat and navigation
  Type a message to send; selecting a menu never sends a message.
  /new [title]             Fresh chat; no inherited cloud approval or selection
  /sessions, /resume [ID]  List chats; resume their recorded route and source policy
  /history                Transcript, including bounded tool args/results
  /tools                  Inspect tool calls and results for this chat
  /quit                   Exit; checkpoints are retained (also EOF/Ctrl+C)
Routes and settings
  /provider, /model        Numbered supported choices; all live routes use high reasoning
  /settings [reset]       Show preferences; reset explicitly replaces malformed prefs
  /workspace [PATH]       Show/change workspace; detach chat and approval
  /sources [HOST ...]     Show/change exact source allowlist for NEW chats
  /local-only             Revoke this chat's cloud-context consent
  /activity [on|off]       Retained real model/tool lifecycle; toggle live display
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
            print(f"tool-call {call['id']} {call['name']} args: {json.dumps(call['args'])}")
        if message["type"] == "tool":
            found = True
            print(f"tool-result {data.get('tool_call_id')} {data.get('name')}: {data['content']}")
    if not found:
        print("No tool calls in this chat.")


class Terminal:
    def __init__(self, *, read=None, runtime_factory=create_chat_runtime):
        self.read = read or input
        self.factory = runtime_factory
        self.store = PreferenceStore()
        self.prefs, self.first_run = self.store.load()
        self.runtime = None
        self.identifier = None
        self.thinking = False  # Explicit per-terminal opt-in; never inferred from cloud consent.

    def menu(self, title, choices):
        print(title)
        for index, (label, _) in enumerate(choices, 1):
            print(f"  {index}. {label}")
        while True:
            answer = self.read("Number (Enter cancels): ").strip()
            if not answer:
                return None
            if answer.isdecimal() and 1 <= int(answer) <= len(choices):
                return choices[int(answer) - 1][1]
            print("Choose a displayed number, or Enter to cancel.")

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
        print(f"Cloud route: {route}")
        print(
            "Send this chat's messages and application-tool results to that provider? "
            "This does not authorize private document contents, submission or payment."
        )
        return (
            self.read("Type yes to approve this route (anything else cancels): ").strip() == "yes"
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
        if not model_only:
            provider_group = self.menu(
                "Provider (authentication/access checked only on send)",
                [
                    ("ChatGPT subscription — Codex sign-in", "subscription"),
                    ("DeepSeek — OMP sign-in, existing daily budget guard", "deepseek"),
                    ("Offline synthetic fixtures — no cloud", "fixture"),
                ],
            )
        choices = {
            "subscription": [
                ("GPT-6.1 Sol / high", "codex-subscription-sol"),
                ("GPT-6 Luna / high", "codex-subscription"),
            ],
            "deepseek": [("DeepSeek Flash / high", "deepseek")],
            "fixture": [("Synthetic fixture model / no reasoning", "fixture")],
        }
        if provider_group is None:
            return
        provider = self.menu("Model (no arbitrary model IDs or fallback)", choices[provider_group])
        if provider is None:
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
        print(f"Selected {next(r for r, p in ROUTES.items() if p == provider)}. No message sent.")

    def resume(self, argument):
        store = SessionStore(self.prefs.active_workspace / "chats")
        if not argument:
            rows = store.list()
            argument = self.menu(
                "Saved chats",
                [
                    (f"{row['title']} [{row['route']}] {row['session_id']}", row["session_id"])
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
        self.show(view, history=True)
        self.show_routes()

    def show_routes(self):
        default = next(r for r, p in ROUTES.items() if p == self.prefs.provider)
        if self.identifier and self.runtime is not None:
            print(f"Active chat route: {self.runtime.route}")
        print(f"New-chat default: {default}. /provider and /model change the route.")

    def show(self, view, *, history=False):
        print(f"Chat: {view['session_id']} [{view['route']}]")
        if view["pending"]:
            print("Checkpoint pending. Use /continue or /stop; no automatic replay.")
        for message in view["messages"] if history else view["messages"][-1:]:
            if message["type"] in {"human", "ai"} and message["data"]["content"]:
                print(f"{message['type']}: {message['data']['content']}")
        if history:
            show_tools(view)
            if self.runtime is not None:
                for event in ActivityHistory(self.runtime).read(view["session_id"]):
                    print(json.dumps(event, ensure_ascii=False))

    def activity(self, event):
        try:
            ActivityHistory(self.runtime).append(self.identifier, event)
        except (OSError, sqlite3.Error, ValueError):
            print("Activity storage unavailable; chat checkpoints remain authoritative.")
        display = self.thinking if event["kind"] == "reasoning" else self.prefs.activity
        if display:
            print(
                f"[{event['kind']}-{event['phase']}] {event['name']} "
                f"{json.dumps(event, ensure_ascii=False)}"
            )

    def handle(self, text):
        command, _, argument = text.partition(" ")
        argument = argument.strip()
        if command in {"/quit", "/exit"}:
            return False
        if command == "/help":
            print(HELP)
        elif command in {"/provider", "/model"}:
            self.select_route(model_only=command == "/model")
        elif command == "/settings":
            if argument == "reset":
                self.store.save(self.prefs, reset=True)
            print(json.dumps(asdict(self.prefs), indent=2))
            print(f"Preferences: {self.store.path}; malformed originals are not auto-overwritten.")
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
            rt = self.build()
            identifier = rt.create(argument or "New chat")["session_id"]
            self.runtime, self.identifier = rt, identifier
            self.show(rt.view(identifier))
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
                if command == "/activity" or event["kind"] == "reasoning":
                    print(json.dumps(event, ensure_ascii=False))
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
            view = (
                rt.stop(self.identifier)
                if command == "/stop"
                else (
                    rt.continue_pending(self.identifier)
                    if command == "/continue"
                    else rt.select(self.identifier, argument)
                )
            )
            self.show(view)
        elif command.startswith("/"):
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
            if not run_task_control(command, argument, runtime=rt, session_id=self.identifier):
                run_preparation_control(
                    command, argument, args=args, runtime=rt, session_id=self.identifier
                )
        elif self.approve():
            rt = self.ensure_chat()
            self.show(rt.send(self.identifier, text, reply_language="en"))
        return True

    def run(self):
        with redirect_stdout(SafeOutput(sys.stdout)):
            print("Lumio terminal. /help lists controls. No remote telemetry is enabled.")
            print(SUMMARY)
            self.show_routes()
            print("Provider observation: off. /thinking on enables local capture for future calls.")
            print(
                "No background worker; use synchronous preparation controls. Queue tool disabled."
            )
            print(f"Workspace: {self.prefs.active_workspace}")
            print("Source hosts (edit with /sources): " + ", ".join(self.prefs.source_hosts))
            if self.store.warning:
                print(self.store.warning)
            try:
                if self.first_run:
                    self.select_route()
                    self.store.save(self.prefs)
                while True:
                    try:
                        text = self.read("lumio> ").strip()
                    except KeyboardInterrupt:
                        print("Checkpoint retained.")
                        break
                    try:
                        if text:
                            with observe_activity(self.activity, summaries=self.thinking):
                                if not self.handle(text):
                                    break
                    except (ChatError, ProviderError, ResearchFailure) as error:
                        print(f"{error.code}: {error}")
                    except (
                        ApplicationStorageError,
                        LookupError,
                        ValueError,
                        OSError,
                        sqlite3.Error,
                    ):
                        print("Local action failed. Check IDs, paths and settings; data retained.")
                    except KeyboardInterrupt:
                        print(
                            "Interrupted. Checkpoint retained; /continue or /stop before retrying."
                        )
            except (EOFError, KeyboardInterrupt):
                pass
            print(f"Chat retained: {self.identifier}" if self.identifier else "No active chat.")
        return 0
