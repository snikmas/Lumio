"""Local fact comparison is reachable through Wren and never expands source disclosure."""

import json
import re
from dataclasses import replace

import pytest
from pydantic import ValidationError
from test_chat_sessions import runtime
from test_inspection_assessment import TermsFetcher, terms
from test_live_programme_backend import URL, Client

from study_abroad.agent.eligibility_tools import build_eligibility_tool
from study_abroad.agent.models import DeepSeekChatModel
from study_abroad.application.eligibility_criteria import (
    ApplicantEligibilityFacts,
    NumericCriterion,
)
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

POLICY = "IELTS overall score of at least 7.0 is required."


class PolicyFetcher(TermsFetcher):
    def fetch(self, url):
        page = super().fetch(url)
        return replace(page, text=page.text + "\n" + POLICY)


def inspection():
    data = terms()
    data["requirements"][0]["comparison"] = {
        "kind": "categorical",
        "field": "prior_qualification",
        "accepted_values": ["bachelor"],
    }
    data["requirements"].append(
        {
            "text": POLICY,
            "page_index": 0,
            "excerpt": POLICY,
            "applicable_scope": "Admission",
            "evidence_state": "supported",
            "comparison": {
                "kind": "numeric",
                "field": "ielts_overall",
                "minimum": "7",
                "maximum": None,
            },
        }
    )
    return LiveProgrammeInspectionService(
        LiveProgrammeResearch(
            fetcher=PolicyFetcher(),
            client=Client(data),
            allow_search=False,
        )
    )


@pytest.mark.parametrize(
    "facts, statuses, outcome",
    [
        (
            {"prior_qualification": "bachelor", "ielts_overall": "7"},
            ["matched", "matched"],
            "reported_facts_match",
        ),
        (
            {"prior_qualification": "bachelor", "ielts_overall": "6.5"},
            ["matched", "mismatched"],
            "reported_fact_mismatch",
        ),
        (
            {"prior_qualification": "secondary", "ielts_overall": "7"},
            ["mismatched", "matched"],
            "reported_fact_mismatch",
        ),
        ({"prior_qualification": "bachelor"}, ["matched", "unknown"], "partially_compared"),
        ({}, ["unknown", "unknown"], "unknown"),
    ],
)
def test_typed_reported_facts_compare_without_inference(facts, statuses, outcome):
    result = inspection().inspect(URL, "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert assessment is not None
    compared = compare_applicant_facts(assessment, ApplicantEligibilityFacts.model_validate(facts))
    assert [check.status for check in compared.eligibility_checks] == statuses
    assert compared.applicant_eligibility == outcome
    assert "not an admission" in compared.limit
    assert assessment.applicant_eligibility == "unknown"
    assert [check.status for check in assessment.eligibility_checks] == ["unknown", "unknown"]
    assert all(check.evidence_ids for check in compared.eligibility_checks)


def test_uncertain_or_untyped_criteria_cannot_match():
    assessment = PreparationProvenance.model_validate(
        inspection().inspect(URL, "September 2027").provenance
    ).assessment
    assessment.eligibility_checks[0].evidence_state = "uncertain"
    assessment.eligibility_checks[1].comparison = None
    result = compare_applicant_facts(
        assessment, ApplicantEligibilityFacts(prior_qualification="bachelor", ielts_overall="9")
    )
    assert [check.status for check in result.eligibility_checks] == ["unknown", "unknown"]


def test_invalid_facts_and_rules_are_rejected():
    for payload in ({"age": True}, {"age": -1}, {"nationality": "China"}, {"ielts_overall": "10"}):
        with pytest.raises(ValidationError):
            ApplicantEligibilityFacts.model_validate(payload)
    with pytest.raises(ValidationError):
        NumericCriterion(field="age", minimum=30, maximum=20)


def prepared_runtime(tmp_path):
    rt = runtime(tmp_path)
    rt.preparation_tasks.source_mode = "live"
    rt.preparation_tasks.source_adapter = None
    rt.preparation_tasks.inspection_service = inspection()
    chat = rt.create()["session_id"]
    preview = rt.preparation_control(chat, "start", {"source_url": URL, "intake": "September 2027"})
    assert preview["ok"]
    return rt, chat


def test_active_preview_tool_is_local_and_does_not_save_facts(tmp_path):
    rt, chat = prepared_runtime(tmp_path)
    backend = rt.preparation_tasks.inspection_service.backend
    before = len(backend.client.calls), len(backend.fetcher.calls)
    tool = build_eligibility_tool(rt.preparation_tasks)
    values = {"facts": {"prior_qualification": "bachelor", "ielts_overall": "7"}}
    proposed = tool.invoke(values, config={"configurable": {"thread_id": chat}})
    assert not proposed["ok"]
    command = re.search(r"confirm eligibility facts [a-f0-9]+", proposed["error"]["message"])[0]
    result = tool.invoke(
        values,
        config={
            "configurable": {
                "thread_id": chat,
                "current_user_message": command,
                "eligibility_fact_confirmation": proposed["data"]["fact_confirmation"],
            }
        },
    )
    assert result["ok"], result
    assert result["data"]["assessment"]["applicant_eligibility"] == "reported_facts_match"
    assert result["data"]["comparison_location"] == "local"
    assert result["data"]["saved"] is False
    assert "facts" not in result["data"]
    assert before == (len(backend.client.calls), len(backend.fetcher.calls))
    assert rt.applications.list() == []


def test_wren_can_invoke_comparison_and_receives_visible_results(tmp_path):
    class WrenClient:
        def __init__(self):
            self.calls = []

        def complete(self, **kwargs):
            self.calls.append(kwargs)
            if len(self.calls) in {1, 2}:
                return {
                    "message": "",
                    "tool_call": {
                        "name": "check_applicant_eligibility",
                        "arguments_json": json.dumps(
                            {"facts": {"prior_qualification": "bachelor", "ielts_overall": "6.5"}}
                        ),
                    },
                }
            return {
                "message": "Your reported degree matches. Your IELTS score does not match "
                "the published criterion; verify exemptions. This is not an admission decision.",
                "tool_call": None,
            }

    rt, chat = prepared_runtime(tmp_path)
    client = WrenClient()
    rt.model = DeepSeekChatModel(client=client)
    response = rt.send(
        chat, "Compare my explicitly reported facts: bachelor degree and IELTS overall 6.5."
    )
    assert len(client.calls) == 1
    assert "unconfirmed model-proposed" in response["messages"][-1]["data"]["content"]
    command = re.search(
        r"confirm eligibility facts [a-f0-9]+", response["messages"][-1]["data"]["content"]
    )[0]
    response = rt.send(chat, command)
    assert len(client.calls) == 3
    registered = {item["function"]["name"] for item in client.calls[0]["payload"]["tools"]}
    assert "check_applicant_eligibility" in registered
    payload = json.loads(client.calls[2]["payload"]["messages"][-1]["content"])
    assert payload["data"]["assessment"]["applicant_eligibility"] == "reported_fact_mismatch"
    assert "does not match" in response["messages"][-1]["data"]["content"]


def test_absent_or_provisional_preview_cannot_be_compared(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    tool = build_eligibility_tool(rt.preparation_tasks)
    arguments = {"facts": {"prior_qualification": "bachelor"}}
    assert tool.invoke(arguments, config={"configurable": {"thread_id": chat}})["ok"] is False
    rt.preparation_tasks.source_mode = "live"
    rt.preparation_tasks.source_adapter = None
    rt.preparation_tasks.inspection_service = inspection()
    rt.preparation_control(chat, "start", {"source_url": URL, "allow_provisional": True})
    assert tool.invoke(arguments, config={"configurable": {"thread_id": chat}})["ok"] is False


def test_higher_qualification_does_not_imply_ineligibility_or_equivalence():
    assessment = PreparationProvenance.model_validate(
        inspection().inspect(URL, "September 2027").provenance
    ).assessment
    result = compare_applicant_facts(
        assessment, ApplicantEligibilityFacts(prior_qualification="master", ielts_overall="7")
    )
    assert result.eligibility_checks[0].status == "unknown"
    assert "equivalence" in result.eligibility_checks[0].reason


def test_typed_criteria_survive_public_cache_reopen_without_applicant_facts(tmp_path):
    first = inspection()
    first.cache_path = tmp_path / "public-cache"
    original = first.inspect(URL, "September 2027")
    reopened = inspection()
    reopened.cache_path = first.cache_path
    retained = reopened.inspect(URL, "September 2027")
    assert retained.provenance["reused"] is True
    assert retained.provenance["assessment"] == original.provenance["assessment"]
    assert reopened.backend.client.calls == reopened.backend.fetcher.calls == []
    assessment = PreparationProvenance.model_validate(retained.provenance).assessment
    compared = compare_applicant_facts(
        assessment, ApplicantEligibilityFacts(prior_qualification="bachelor", ielts_overall="7")
    )
    assert compared.applicant_eligibility == "reported_facts_match"
    stored = json.loads(next(first.cache_path.glob("*.json")).read_text())
    assert "eligibility_rules" in stored
    assert "facts" not in stored


def test_numeric_comparison_cannot_invent_an_uncited_cutoff():
    service = inspection()
    service.backend.client.data["requirements"][1]["comparison"]["minimum"] = "8"
    result = service.inspect(URL, "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert assessment.eligibility_checks[1].comparison is None
    compared = compare_applicant_facts(assessment, ApplicantEligibilityFacts(ielts_overall="8"))
    assert compared.eligibility_checks[1].status == "unknown"
