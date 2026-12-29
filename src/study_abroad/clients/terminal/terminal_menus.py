"""Local settings and navigation menus over the terminal controller."""

from __future__ import annotations

import shutil
import textwrap
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING

from study_abroad.clients.terminal.terminal_text import HELP, MODELS, ROUTES
from study_abroad.infrastructure.local_activity import safe_text

if TYPE_CHECKING:
    from study_abroad.clients.terminal.interactive import Terminal


def home(self: Terminal) -> bool:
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


def details(self: Terminal, title: str, text: str) -> None:
    width = max(10, shutil.get_terminal_size((80, 24)).columns - 6)
    lines = []
    for paragraph in safe_text(text).splitlines():
        lines.extend(textwrap.wrap(paragraph, width=width) or [""])
    self.menu(title, [(line, None) for line in lines], subtitle="↑/↓ Scroll · Enter/Esc Back")


def help_menu(self: Terminal) -> None:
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


def display_menu(self: Terminal) -> None:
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


def settings_menu(self: Terminal) -> None:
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


def advanced_menu(self: Terminal) -> None:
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


def notice(self: Terminal, title: str, message: str) -> None:
    self.menu(title, [("Back", None)], subtitle=message)


def chat_header(self: Terminal) -> None:
    print(self.model_label() + " · /menu Menu · /help Help")


def disclose(self: Terminal, route: str) -> bool:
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


def select_route(self: Terminal, *, model_only: bool = False) -> None:
    if self.identifier and self.runtime is not None:
        configuration = self.runtime.runtime_configuration
        assert configuration is not None
        current = configuration["provider"]
    else:
        current = self.prefs.provider
    provider_group = (
        "deepseek"
        if current == "deepseek"
        else ("fixture" if current == "fixture" else "subscription")
    )
    choices = {
        "subscription": [
            ("GPT-6.1 Sol · High", "codex-subscription-sol"),
            ("GPT-6 Luna · High", "codex-subscription"),
            ("GPT-6.3 Astra · High", "codex-subscription-astra"),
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
