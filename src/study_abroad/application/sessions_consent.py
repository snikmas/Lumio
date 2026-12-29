"""Consent operations behind the ChatSessions interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from langgraph.graph.state import CompiledStateGraph

from study_abroad.agent.chat import ChatError, ChatState
from study_abroad.application.session_views import (
    ChatView,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.sessions import session_id
from study_abroad.infrastructure.providers.routes import SUBSCRIPTION_ROUTES

type ChatGraph = CompiledStateGraph[ChatState, None, ChatState, ChatState]


if TYPE_CHECKING:
    from study_abroad.application import sessions as _module


def consent(self: _module.ChatSessions, identifier: str, *, granted: bool) -> None:
    identifier = session_id(identifier)
    self._session(identifier)
    # Consent is metadata, not graph state. Revocation can block the next
    # dispatch even while a different process owns the current turn.
    self.store.consent(identifier, route=self.route, policy=self.policy, granted=granted)

    if not granted:
        self._cancel_research_jobs(identifier, code="cloud_consent_revoked")


def grant_consent(
    self: _module.ChatSessions,
    identifier: str,
    *,
    expected_route: str,
    expected_revision: int,
    expected_context: str | None,
) -> JsonObject:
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


def transition_route(
    self: _module.ChatSessions, identifier: str, *, expected_route: str, cloud_consent: bool = False
) -> ChatView:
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
        *SUBSCRIPTION_ROUTES,
    }
    with self.store.claim(identifier):
        info = self.store.get(identifier)
        if info["route"] != expected_route or info["route"] == self.route:
            raise ChatError("session_mode_mismatch", "Select the current, different source route.")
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
        with self._graph(identifier, expected_configuration=(info["route"], info["policy"])) as (
            graph,
            config,
        ):
            if tuple(graph.get_state(config).next) not in {(), ("model",)}:
                raise ChatError(
                    "pending_turn",
                    "Complete or explicitly stop pending tools before switching.",
                )
        if not self.preparation_tasks:
            raise ChatError("invalid_command", "Route transition requires the workspace runtime.")
        # The write reservation excludes enqueue/retry and worker claims as
        # well as concurrent direct preparation actions during the transition.
        with self.preparation_tasks.repository.transaction() as tx:
            if tx.active_chat_job(UUID(identifier)):
                raise ChatError(
                    "research_job_busy", "Resolve active research jobs before switching."
                )
            self.store.transition_route(info, route=self.route, policy=self.policy)
    return self.view(identifier)


def _cancel_research_jobs(
    self: _module.ChatSessions, identifier: str, *, code: str = "stopped"
) -> None:
    if self.preparation_tasks:
        from study_abroad.application.research_jobs import ResearchJobs

        ResearchJobs(self.applications.path.parent).cancel_origin(UUID(identifier), code=code)
