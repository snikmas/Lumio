"""Trusted per-chat queue configuration and bounded, chat-scoped projections."""

from study_abroad.agent.chat import ChatError
from study_abroad.application.research_job_contracts import ResearchJobControl
from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs


class BrowserResearchJobs:
    def __init__(self, runtime):
        self.runtime = runtime
        self.workspace = runtime.applications.path.parent
        self.jobs = ResearchJobs(
            self.workspace,
            fixtures_dir=(getattr(runtime, "runtime_configuration", None) or {}).get("fixtures"),
        )

    @staticmethod
    def project(result, *, compact=False):
        if not result.get("ok"):
            return result

        def job(data):
            data = dict(data)
            for key in (
                "configuration",
                "owner_token",
                "session_policy",
                "dispatch_prepared",
                "action_key",
            ):
                data.pop(key, None)
            if compact:
                data.pop("preview", None)
            data["allowed_actions"] = [
                "answer" if action == "answer_workflow" else action
                for action in data.get("allowed_actions", [])
            ]
            return data

        data = result["data"]
        return {
            "ok": True,
            "data": {**data, "jobs": [job(item) for item in data["jobs"]]}
            if "jobs" in data
            else job(data),
        }

    def configuration(self):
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

    def perform(self, chat_id, arguments, *, action_id=None, binding_revision=None):
        request = ResearchJobControl.model_validate(arguments)
        self.runtime._session(chat_id)
        values = request.model_dump(mode="json", exclude_none=True, exclude={"action"})
        action = request.action
        if action == "enqueue":
            self.jobs.configuration = self.configuration()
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
                if request.request.source_url and str(request.request.source_url) != str(
                    item.target.candidate_url
                ):
                    raise ChatError(
                        "scope_conflict",
                        "Catalogue selection and source URL differ; choose the intended target.",
                    )
                values["request"]["source_url"] = str(item.target.candidate_url)
            return self.project(
                self.jobs.perform(
                    action,
                    chat_id=chat_id,
                    action_id=action_id,
                    **values,
                    expected_binding_revision=binding_revision,
                )
            )
        if action == "answer":
            return self.project(
                self.jobs.answer(
                    chat_id,
                    **values,
                    action_id=action_id,
                    expected_binding_revision=binding_revision,
                )
            )
        if action == "save":
            saved = self.jobs.save_preview(
                **values, action_id=action_id, chat_id=chat_id, require_session=True
            )
            if not saved.get("ok"):
                return saved
            receipt = {
                "job_id": str(request.job_id),
                "application_id": saved["data"]["application_id"],
                "preparation": saved["data"],
            }
            # The save is already committed. The detail read only enriches its receipt.
            detail = self.project(self.jobs.perform("show", chat_id=chat_id, job_id=request.job_id))
            if detail.get("ok"):
                return {"ok": True, "data": {**detail["data"], **receipt}}
            return {"ok": True, "data": {**receipt, "job_details_refresh_required": True}}
        return self.project(
            self.jobs.perform(action, chat_id=chat_id, action_id=action_id, **values),
            compact=action == "list",
        )
