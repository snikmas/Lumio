"""Compose chat, source mode, model, and workspace without implicit fallback."""

import hashlib
import json
from pathlib import Path

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel, SubscriptionChatModel
from study_abroad.application.sessions import ChatSessions
from study_abroad.application.tool_runtime import (
    DEFAULT_DEVELOPMENT_LEDGER,
    WorkspaceApplications,
    fixture_tools,
    live_tools,
    subscription_tools,
)
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient


def create_chat_runtime(
    *,
    workspace: Path,
    provider: str,
    fixtures: Path | None = None,
    source_hosts: list[str] | None = None,
    budget_ledger: Path | None = None,
    tracing=None,
) -> ChatSessions:
    workspace = Path(workspace).absolute()
    database = workspace / "applications.sqlite3"
    applications = WorkspaceApplications(database)
    if provider == "fixture":
        if fixtures is None or source_hosts:
            raise ChatError(
                "invalid_source_mode", "Fixture chat requires only a fixture directory."
            )
        tools = fixture_tools(database=database, fixtures=fixtures)
        fingerprint = hashlib.sha256(
            json.dumps(
                [
                    [p.name, hashlib.sha256(p.read_bytes()).hexdigest()]
                    for p in sorted(fixtures.glob("*.json"))
                ]
            ).encode()
        ).hexdigest()
        model = FixtureChatModel()
        route = "fixture"
        policy = {"mode": "fixture", "source_fingerprint": fingerprint, "runtime_version": 1}
    elif provider == "codex-subscription":
        if not source_hosts or fixtures is not None:
            raise ChatError(
                "invalid_source_mode", "Live chat requires explicit source hosts, without fixtures."
            )
        tools = subscription_tools(
            database=database, cache=workspace / "programme-evidence", source_hosts=source_hosts
        )
        model = SubscriptionChatModel(client=CodexSubscriptionClient(context_scope="chat"))
        route = "codex-subscription:gpt-6-luna:high"
        policy = {
            "mode": "live",
            "source_hosts": sorted(set(h.lower() for h in source_hosts)),
            "runtime_version": 1,
        }
    elif provider == "deepseek":
        from study_abroad.agent.models import DeepSeekChatModel
        from study_abroad.infrastructure.providers.deepseek import DeepSeekClient

        if not source_hosts or fixtures is not None:
            raise ChatError(
                "invalid_source_mode", "Live chat requires explicit source hosts, without fixtures."
            )
        ledger = budget_ledger or DEFAULT_DEVELOPMENT_LEDGER
        tools = live_tools(
            database=database,
            cache=workspace / "programme-evidence",
            source_hosts=source_hosts,
            provider="deepseek",
            budget_ledger=ledger,
        )
        model = DeepSeekChatModel(client=DeepSeekClient(ledger_path=ledger, context_scope="chat"))
        route = "deepseek:deepseek-flash:high"
        policy = {
            "mode": "live",
            "source_hosts": sorted(set(h.lower() for h in source_hosts)),
            "runtime_version": 1,
        }
    else:
        raise ChatError("unknown_provider", "Select fixture, codex-subscription or deepseek.")
    return ChatSessions(
        tracing=tracing,
        directory=workspace / "chats",
        model=model,
        tools=tools,
        applications=applications,
        route=route,
        policy=policy,
    )
