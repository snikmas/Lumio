"""Trusted per-chat queue configuration and bounded, chat-scoped projections."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter

from study_abroad.application.operation_result import OperationResult
from study_abroad.application.research_job_views import ResearchJobData

if TYPE_CHECKING:
    from study_abroad.application.sessions import ChatSessions

from study_abroad.agent.chat import ChatError
from study_abroad.application.research_job_contracts import ResearchJobControl
from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs


class BrowserResearchJobs:
    def __init__(self, runtime: ChatSessions) -> None:
        self.runtime = runtime
        self.workspace = runtime.applications.path.parent
        self.jobs = ResearchJobs(
            self.workspace,
            fixtures_dir=(getattr(runtime, "runtime_configuration", None) or {}).get("fixtures"),
        )

    @staticmethod
    def project(
        result: OperationResult[ResearchJobData],
        *,
        compact: bool = False,
    ) -> OperationResult[ResearchJobData]:
        if not result.get("ok"):
            return result

        def job(data: ResearchJobData) -> ResearchJobData:
            public = dict(data)
            for key in (
                "configuration",
                "owner_token",
                "session_policy",
                "dispatch_prepared",
                "action_key",
            ):
                public.pop(key, None)
            if compact:
                public.pop("preview", None)
            public["allowed_actions"] = [
                "answer" if action == "answer_workflow" else action
                for action in data.get("allowed_actions", [])
            ]
            return TypeAdapter(ResearchJobData).validate_python(public)

        data = result["data"]
        return {
            "ok": True,
            "data": {**data, "jobs": [job(item) for item in data["jobs"]]}
            if "jobs" in data
            else job(data),
        }

    def configuration(self) -> ResearchConfiguration:
        configuration = getattr(self.runtime, "runtime_configuration", None)
        if not configuration:
            raise ChatError(
                "configuration_required", "This runtime has no durable research configuration."
            )
        if configuration.get("budget_ledger") is not None:
            raise ChatError(
                "job_configuration_unsupported",
                "Durable research does not support this custom budget ledger; "
                "no alternate ledger was used.",
            )
        return ResearchConfiguration.capture(
            self.workspace,
            provider=configuration["provider"],
            fixtures=configuration.get("fixtures"),
            source_hosts=configuration.get("source_hosts"),
            search_provider=configuration.get("search_provider", "none"),
        )

    def perform(
        self,
        chat_id: str,
        arguments: object,
        *,
        action_id: str | None = None,
        binding_revision: int | None = None,
    ) -> OperationResult[ResearchJobData]:
        request = ResearchJobControl.model_validate(arguments)
        self.runtime._session(chat_id)
        action = request.action
        if action == "enqueue":
            self.jobs.configuration = self.configuration()
            enqueue_request = request.request
            if enqueue_request is None:
                raise ValueError("Enqueue requires a research request.")
            if request.opportunity_id:
                from study_abroad.application.browser import BrowserWorkspace
                from study_abroad.application.discovery import DiscoveryService

                discovery = DiscoveryService(BrowserWorkspace(self.runtime))
                item = discovery.get(request.opportunity_id)
                if (
                    item.kind != "programme"
                    or not discovery.preparation_capability(item.opportunity_id)["available"]
                ):
                    raise ChatError(
                        "preparation_unavailable",
                        "This catalogue record cannot be researched by the selected runtime.",
                    )
                if enqueue_request.source_url and str(enqueue_request.source_url) != str(
                    item.target.candidate_url
                ):
                    raise ChatError(
                        "scope_conflict",
                        "Catalogue selection and source URL differ; choose the intended target.",
                    )
                enqueue_request = enqueue_request.model_copy(
                    update={"source_url": item.target.candidate_url}
                )
            return self.project(
                self.jobs.perform(
                    action,
                    chat_id=chat_id,
                    action_id=action_id,
                    request=enqueue_request,
                    opportunity_id=request.opportunity_id,
                    expected_application_version=request.expected_application_version,
                    expected_binding_revision=binding_revision,
                )
            )
        if action == "answer":
            return self.project(
                self.jobs.answer(
                    UUID(str(chat_id)),
                    TypeAdapter(UUID).validate_python(request.job_id),
                    expected_attempt=request.expected_attempt,
                    workflow_revision=request.workflow_revision,
                    question_revision=TypeAdapter(int).validate_python(request.question_revision),
                    answer=TypeAdapter(str).validate_python(request.answer),
                    action_id=action_id,
                    expected_binding_revision=binding_revision,
                )
            )
        if action == "save":
            saved = self.jobs.save_preview(
                TypeAdapter(UUID).validate_python(request.job_id),
                expected_attempt=request.expected_attempt,
                workflow_revision=request.workflow_revision,
                result_ref=request.result_ref,
                action_id=action_id,
                chat_id=chat_id,
                require_session=True,
            )
            if not saved.get("ok"):
                return TypeAdapter(OperationResult[ResearchJobData]).validate_python(saved)
            receipt: ResearchJobData = {
                "job_id": str(request.job_id),
                "application_id": TypeAdapter(str).validate_python(saved["data"]["application_id"]),
                "preparation": saved["data"],
            }
            # The save is already committed. The detail read only enriches its receipt.
            detail = self.project(self.jobs.perform("show", chat_id=chat_id, job_id=request.job_id))
            if detail.get("ok"):
                return {"ok": True, "data": {**detail["data"], **receipt}}
            return {"ok": True, "data": {**receipt, "job_details_refresh_required": True}}
        return self.project(
            self.jobs.perform(
                action,
                chat_id=chat_id,
                action_id=action_id,
                job_id=request.job_id,
                expected_attempt=request.expected_attempt,
                workflow_revision=request.workflow_revision,
            ),
            compact=action == "list",
        )
