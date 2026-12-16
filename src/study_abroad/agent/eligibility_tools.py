"""Local comparison over the active retained inspection; never fetch applicant data."""

import hashlib
import json

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool

from study_abroad.agent.contracts import JsonObject, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.eligibility_criteria import (
    ApplicantEligibilityFacts,
    EligibilityModel,
)
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance
from study_abroad.application.preparation_tasks import PreparationTasks


class CompareEligibilityArguments(EligibilityModel):
    facts: ApplicantEligibilityFacts


def build_eligibility_tool(tasks: PreparationTasks) -> BaseTool:
    def check_applicant_eligibility(
        facts: ApplicantEligibilityFacts, config: RunnableConfig
    ) -> JsonObject:
        context = runtime_context(config)
        chat_id = context.get("thread_id")
        if chat_id is None or context.get("workflow_selection_required", False):
            return _failure(
                "Select the intended preparation task before comparing applicant facts."
            )
        shown = tasks.perform(chat_id, "show")
        data = shown.get("data", {})
        workflow = data.get("workflow")
        if not shown["ok"] or workflow is None or workflow["artifact_is_historical"]:
            return _failure("A current, reviewed inspection preview is required for comparison.")
        if workflow["phase"] != "preview_ready":
            return _failure("Select an unsaved inspection preview to compare its current criteria.")
        if data.get("context", {}).get("provisional") is not False:
            return _failure(
                "Establish the exact programme and intake before comparing eligibility."
            )
        provenance = PreparationProvenance.model_validate(data.get("provenance", {}))
        if provenance.assessment is None:
            return _failure("This preview has no typed eligibility criteria. Refresh its sources.")
        reported = facts.model_dump(mode="json", exclude_none=True)
        confirmation: JsonObject = {
            "facts": reported,
            "workflow_id": workflow["workflow_id"],
            "workflow_revision": workflow["workflow_revision"],
        }
        token = hashlib.sha256(
            json.dumps([chat_id, confirmation], sort_keys=True).encode()
        ).hexdigest()[:20]
        command = f"confirm eligibility facts {token}"
        if (
            not reported
            or context.get("eligibility_fact_confirmation") != confirmation
            or context.get("current_user_message", "").strip() != command
        ):
            return {
                "ok": False,
                "data": {"fact_confirmation": confirmation},
                "error": {
                    "code": "eligibility_facts_confirmation_required",
                    "message": (
                        "These are unconfirmed model-proposed facts, not statements from you: "
                        + json.dumps(reported, ensure_ascii=False, sort_keys=True)
                        + ". Correct any value or decline to share. To confirm these exact "
                        "facts for this preview only, reply: " + command
                    ),
                },
            }
        compared = compare_applicant_facts(provenance.assessment, facts)
        return {
            "ok": True,
            "data": {
                "workflow_id": workflow["workflow_id"],
                "workflow_revision": workflow["workflow_revision"],
                "assessment": compared.model_dump(mode="json"),
                "saved": False,
                "fact_source": "applicant_confirmed_comparison",
                "comparison_location": "local",
            },
        }

    return make_tool(
        name="check_applicant_eligibility",
        description=(
            "Locally compare explicitly applicant-provided facts with typed, cited criteria from "
            "the active unsaved inspection preview. No research or profile access occurs. "
            "Ask for missing facts; never infer nationality/residency/age/qualifications/scores. "
            "Proposed facts require a separate exact confirmation before comparison. "
            "Use only facts confirmed for this comparison, not remembered profile data. "
            "Country codes are uppercase ISO two-letter codes. Results distinguish matched, "
            "mismatched and unknown criteria; matches never establish admission or an award. "
            "Facts are not forwarded to source extraction or saved to the applicant profile."
        ),
        args_schema=CompareEligibilityArguments,
        func=check_applicant_eligibility,
    )


def _failure(message: str) -> JsonObject:
    return {"ok": False, "error": {"code": "eligibility_preview_required", "message": message}}
