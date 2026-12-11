"""Versioned new-chat defaults and immutable runtimes for recorded chat routes."""

from __future__ import annotations

import shutil
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from typing import TYPE_CHECKING, TypedDict

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.session_views import RuntimeConfiguration
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_file,
    private_sidecars,
)
from study_abroad.infrastructure.providers.codex_subscription import SUBSCRIPTION_MODELS

if TYPE_CHECKING:
    from study_abroad.application.sessions import ChatSessions


class RouteChoice(TypedDict):
    route: str
    provider: str
    provider_label: str
    model: str
    model_label: str
    reasoning: str
    selectable: bool
    availability: str
    reason: str


class SettingsDefault(TypedDict):
    version: int
    route: str


class SettingsView(SettingsDefault):
    choices: list[RouteChoice]
    scope: str


SUBSCRIPTION_ROUTES = {
    f"codex-subscription:{model}:high": provider for provider, model in SUBSCRIPTION_MODELS.items()
}
DEEPSEEK_ROUTE = "deepseek:deepseek-flash:high"


class RuntimeSettings:
    def __init__(
        self, runtime: ChatSessions, *, runtime_factory: Callable[[str], ChatSessions] | None = None
    ) -> None:
        self.initial = runtime
        self.configuration = runtime.runtime_configuration
        self.path = runtime.applications.path.parent / "ai-settings.sqlite3"
        self._runtimes = {runtime.route: runtime}
        self._lock = threading.RLock()
        self._factory = runtime_factory or self._build

    def _build(self, provider: str) -> ChatSessions:
        from study_abroad.application.chat_runtime import create_chat_runtime

        if self.configuration is None:
            raise ChatError(
                "route_unconfigured", "Restart with an explicit provider configuration."
            )
        configuration: RuntimeConfiguration = {**self.configuration, "provider": provider}
        return create_chat_runtime(**configuration)

    def choices(self) -> list[RouteChoice]:
        live = self.initial.policy.get("mode") == "live" and bool(
            self.configuration is not None and self.configuration["source_hosts"]
        )
        cli = shutil.which("codex") is not None
        choices: list[RouteChoice] = []
        for route, provider in SUBSCRIPTION_ROUTES.items():
            model = SUBSCRIPTION_MODELS[provider]
            selectable = live and cli
            choices.append(
                {
                    "route": route,
                    "provider": "chatgpt-subscription",
                    "provider_label": "ChatGPT 订阅",
                    "model": model,
                    "model_label": "GPT-6.1 Sol" if "sol" in model else "GPT-6 Luna",
                    "reasoning": "high",
                    "selectable": selectable,
                    "availability": "configured" if selectable else "unconfigured",
                    "reason": (
                        "已配置本地订阅适配器；账号、模型权限和额度在调用时检查。"
                        if selectable
                        else "请使用在线模式启动并安装 Codex CLI；通过 CLI 的登录流程连接 ChatGPT。"
                    ),
                }
            )
        fixture = self.initial.route == "fixture"
        choices.append(
            {
                "route": "fixture",
                "provider": "fixture",
                "provider_label": "离线样例",
                "model": "fixture",
                "model_label": "本地样例",
                "reasoning": "none",
                "selectable": fixture,
                "availability": "configured" if fixture else "unconfigured",
                "reason": "不调用在线模型。" if fixture else "需要以独立的离线样例配置启动。",
            }
        )
        legacy = self.initial.route == DEEPSEEK_ROUTE
        choices.append(
            {
                "route": DEEPSEEK_ROUTE,
                "provider": "deepseek",
                "provider_label": "DeepSeek",
                "model": "deepseek-flash",
                "model_label": "DeepSeek Flash",
                "reasoning": "high",
                "selectable": legacy,
                "availability": "configured" if legacy else "unconfigured",
                "reason": "当前启动时明确选择的适配器；授权和预算限制仍适用。"
                if legacy
                else "当前服务未启用 DeepSeek。请在本机配置连接，并以 DeepSeek 启动服务。",
            }
        )
        return choices

    @contextmanager
    def _database(self) -> Iterator[sqlite3.Connection]:
        try:
            private_directory(self.path.parent)
            private_file(self.path)
            private_sidecars(self.path)
            with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute(
                    "CREATE TABLE IF NOT EXISTS defaults "
                    "(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, "
                    "route TEXT NOT NULL)"
                )
                yield db
            private_sidecars(self.path)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "settings_storage_error", "AI settings could not be accessed."
            ) from None

    def _default(self, db: sqlite3.Connection) -> SettingsDefault:
        row = db.execute("SELECT version,route FROM defaults WHERE id=1").fetchone()
        return (
            TypeAdapter(SettingsDefault).validate_python(dict(row))
            if row
            else {"version": 0, "route": self.initial.route}
        )

    def get(self) -> SettingsView:
        if self.path.exists():
            with self._database() as db:
                default = self._default(db)
        else:
            default = {"version": 0, "route": self.initial.route}
        return {**default, "choices": self.choices(), "scope": "new_chats_only"}

    def save(self, route: str, expected_version: int) -> SettingsView:
        choice = next((item for item in self.choices() if item["route"] == route), None)
        if not choice or not choice["selectable"]:
            raise ChatError(
                "route_unavailable",
                "This route is not configured for this server. "
                "The current default and existing chats were not changed.",
            )
        with self._database() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._default(db)
            if current["version"] != expected_version:
                raise ChatError("settings_conflict", "AI settings changed; reload before saving.")
            db.execute(
                "INSERT INTO defaults VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET "
                "version=excluded.version,route=excluded.route",
                (current["version"] + 1, route),
            )
        return self.get()

    def for_route(self, route: str) -> ChatSessions:
        with self._lock:
            if route not in self._runtimes:
                provider = SUBSCRIPTION_ROUTES.get(route)
                if provider is None or self.initial.policy.get("mode") != "live":
                    raise ChatError(
                        "session_mode_mismatch",
                        "Resume this chat with its original "
                        "provider and source configuration; no fallback was used.",
                    )
                candidate = self._factory(provider)
                if candidate.route != route:
                    raise ChatError(
                        "session_mode_mismatch", "The configured adapter route differs."
                    )
                self._runtimes[route] = candidate
            return self._runtimes[route]

    def for_chat(self, identifier: str) -> ChatSessions:
        info = self.initial.store.get(identifier)
        runtime = self.for_route(info["route"])
        if runtime.policy != info["policy"]:
            raise ChatError(
                "session_mode_mismatch",
                "Resume this chat with its original source "
                "configuration; saved history and consent were not changed.",
            )
        return runtime

    def new_chat(self, title: str, *, reservation_id: str | None = None) -> dict[str, str]:
        if reservation_id is not None:
            try:
                saved = self.initial.store.get(reservation_id)
            except ChatError as error:
                if error.code != "session_not_found":
                    raise
            else:
                return {"session_id": saved["session_id"], "route": saved["route"]}
        default = self.get()
        choice = next(
            (item for item in default["choices"] if item["route"] == default["route"]), None
        )
        # Preserve explicitly supplied initial runtimes; never fall back for a saved default.
        original = default["version"] == 0 and default["route"] == self.initial.route
        if not original and (choice is None or not choice["selectable"]):
            raise ChatError(
                "route_unavailable",
                "The selected default is unavailable. "
                "Choose an available route; no fallback was used.",
            )
        result = self.for_route(default["route"]).create(title, reservation_id=reservation_id)
        return {"session_id": result["session_id"], "route": result["route"]}
