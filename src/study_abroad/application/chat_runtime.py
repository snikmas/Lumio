"""Compose chat, source mode, model, and workspace without implicit fallback."""

import hashlib
import json
from pathlib import Path

from langchain_core.language_models.chat_models import BaseChatModel

from study_abroad.agent.application_tools import build_application_tools
from study_abroad.agent.chat import ChatError
from study_abroad.agent.gmail_draft_tools import build_gmail_draft_tools
from study_abroad.agent.models import FixtureChatModel, SubscriptionChatModel
from study_abroad.agent.portal_tools import build_portal_tools
from study_abroad.agent.preparation_task_tools import build_preparation_task_tools
from study_abroad.agent.saved_preparation_tools import build_saved_preparation_tools
from study_abroad.application.chat_reference import CatalogueReference
from study_abroad.application.preparation_tasks import PreparationTasks
from study_abroad.application.sessions import ChatSessions
from study_abroad.application.tool_runtime import (
    DEFAULT_DEVELOPMENT_LEDGER,
    WorkspaceApplications,
    live_inspection_service,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.preparation_workflows import (
    WorkspacePreparationRepository,
)
from study_abroad.infrastructure.providers.codex_subscription import (
    SUBSCRIPTION_MODELS,
    CodexSubscriptionClient,
)
from study_abroad.infrastructure.tracing import LangSmithTracing


def create_chat_runtime(
    *,
    workspace: Path,
    provider: str,
    fixtures: Path | None = None,
    source_hosts: list[str] | None = None,
    budget_ledger: Path | None = None,
    search_provider: str = "none",
    tracing: LangSmithTracing | None = None,
) -> ChatSessions:
    workspace = Path(workspace).absolute()
    database = workspace / "applications.sqlite3"
    applications = WorkspaceApplications(database)
    if provider == "fixture":
        if fixtures is None or source_hosts or search_provider != "none":
            raise ChatError(
                "invalid_source_mode", "Fixture chat requires only a fixture directory."
            )
        fingerprint = hashlib.sha256(
            json.dumps(
                [
                    [p.name, hashlib.sha256(p.read_bytes()).hexdigest()]
                    for p in sorted(fixtures.glob("*.json"))
                ]
            ).encode()
        ).hexdigest()
        model: BaseChatModel = FixtureChatModel()
        route = "fixture"
        policy: JsonObject = {
            "mode": "fixture",
            "source_fingerprint": fingerprint,
            "runtime_version": 1,
        }
    elif provider in SUBSCRIPTION_MODELS:
        if not source_hosts or fixtures is not None:
            raise ChatError(
                "invalid_source_mode", "Live chat requires explicit source hosts, without fixtures."
            )
        client = CodexSubscriptionClient(context_scope="chat", model=SUBSCRIPTION_MODELS[provider])
        model = SubscriptionChatModel(client=client)
        route = client.route
        policy = {
            "mode": "live",
            "source_hosts": [host for host in sorted(set(h.lower() for h in source_hosts))],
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
        model = DeepSeekChatModel(client=DeepSeekClient(ledger_path=ledger, context_scope="chat"))
        route = "deepseek:deepseek-flash:high"
        policy = {
            "mode": "live",
            "source_hosts": [host for host in sorted(set(h.lower() for h in source_hosts))],
            "runtime_version": 1,
        }
    else:
        raise ChatError(
            "unknown_provider",
            "Select fixture, codex-subscription, codex-subscription-sol, "
            "codex-subscription-astra or deepseek.",
        )
    from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

    tasks = PreparationTasks(
        repository=WorkspacePreparationRepository(applications),
        applications=applications,
        source_mode="fixture" if provider == "fixture" else "live",
        source_adapter=FixtureProgrammeSource(fixtures) if fixtures is not None else None,
        inspection_service=None
        if provider == "fixture"
        else live_inspection_service(
            provider=provider,
            cache=workspace / "programme-evidence",
            source_hosts=source_hosts or [],
            budget_ledger=budget_ledger,
            search_provider=search_provider,
        ),
    )
    if provider != "fixture" and search_provider != "none":
        policy["search_provider"] = search_provider
    applications.source_adapter = tasks.source_adapter
    applications.inspection_service = tasks.inspection_service
    tools = [
        *build_preparation_task_tools(tasks),
        *build_application_tools(
            repository=applications,
            status_reader=applications.status,
            review_reader=applications.review_findings,
        ),
        *build_portal_tools(applications.portal_review),
        *build_gmail_draft_tools(applications.prepare_inquiry_draft),
    ]
    runtime = ChatSessions(
        preparation_tasks=tasks,
        tracing=tracing,
        directory=workspace / "chats",
        model=model,
        tools=tools,
        applications=applications,
        route=route,
        policy=policy,
    )
    # Share the browser's versioned profile, saved snapshots and public catalogue.
    # Public programme inspection keeps its existing scoped 24-hour evidence cache.
    from study_abroad.agent.catalogue_tools import build_catalogue_tools
    from study_abroad.agent.preference_tools import build_preference_tools
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.discovery import DiscoveryService

    browser = BrowserWorkspace(runtime)
    discovery = DiscoveryService(browser)
    runtime.catalogue_reference_resolver = lambda reference: CatalogueReference.model_validate(
        reference
    ).resolve(discovery)
    runtime.tools.extend(
        [
            *build_saved_preparation_tools(applications.saved_preparation, browser),
            *build_catalogue_tools(browser, discovery),
            *build_preference_tools(browser),
        ]
    )
    runtime.preference_context = lambda: {
        "version": browser.profile.preferences([])["version"],
        "authority": "Retrieve current confirmed preferences on request; old chat is historical.",
    }
    from study_abroad.agent.research_job_tools import build_research_job_tools

    runtime.tools.extend(build_research_job_tools(runtime))
    runtime.runtime_configuration = {
        "workspace": workspace,
        "provider": provider,
        "fixtures": fixtures,
        "source_hosts": source_hosts.copy() if source_hosts is not None else None,
        "budget_ledger": budget_ledger,
        "search_provider": search_provider,
        "tracing": tracing,
    }
    return runtime
