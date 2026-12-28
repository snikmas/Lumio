"""Synthetic authority, complete-source and reviewer-evidence regressions."""

import json
import re

import pytest
from langchain_core.messages import HumanMessage, ToolMessage
from test_assessments import run
from test_assessments import setup as setup
from test_eligibility_comparison import inspection, prepared_runtime
from test_inspection_assessment import AWARD, service, terms
from test_saved_preparation import ATTACH, REFRESH, arguments
from test_saved_preparation import prepared as prepared

from study_abroad.agent.answer_citations import answer_citations
from study_abroad.agent.chat_context import project_context
from study_abroad.agent.eligibility_tools import build_eligibility_tool
from study_abroad.agent.saved_preparation_tools import build_saved_preparation_tools
from study_abroad.application.eligibility_criteria import ApplicantEligibilityFacts
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance
from study_abroad.domain.assessments import AssessmentResult


@pytest.mark.parametrize("operation", [ATTACH, REFRESH])
@pytest.mark.parametrize("selected", [False, True])
@pytest.mark.parametrize(
    "question",
    [
        "What do I need? Please make no changes.",
        "Do not attach the document.",
        "Suppose I attached this document, what would happen?",
        "Attach this document.",
    ],
)
def test_model_proposals_never_authorize_saved_mutations(prepared, operation, selected, question):
    workflow, access, app, _, document = prepared
    tools = {tool.name: tool for tool in build_saved_preparation_tools(access.perform)}
    request = arguments(app, document if operation == ATTACH else None)
    result = tools[operation].invoke(
        request,
        config={
            "configurable": {
                "current_user_message": question,
                "selected_application_id": str(app) if selected else None,
            }
        },
    )
    assert result["error"]["code"] == "saved_change_confirmation_required"
    assert str(app) in result["error"]["message"]
    assert ("/attach-document" if operation == ATTACH else "/refresh-saved") in result["error"][
        "message"
    ]
    assert workflow.get_application(app).version == 1
    assert (
        access.perform("list_application_documents", {"application_id": str(app)})["data"][
            "total_count"
        ]
        == 0
    )


def confirm_eligibility(tool, chat, arguments, proposal):
    command = re.search(r"confirm eligibility facts [a-f0-9]+", proposal["error"]["message"])[0]
    return tool.invoke(
        arguments,
        config={
            "configurable": {
                "thread_id": chat,
                "current_user_message": command,
                "eligibility_fact_confirmation": proposal["data"]["fact_confirmation"],
            }
        },
    )


def test_eligibility_requires_exact_scoped_confirmation_and_preserves_sources(tmp_path):
    runtime, chat = prepared_runtime(tmp_path)
    tool = build_eligibility_tool(runtime.preparation_tasks)
    arguments = {"facts": {"prior_qualification": "bachelor", "ielts_overall": "7"}}
    proposed = tool.invoke(arguments, config={"configurable": {"thread_id": chat}})
    assert proposed["ok"] is False
    assert "unconfirmed model-proposed" in proposed["error"]["message"]
    assert "assessment" not in proposed["data"]
    compared = confirm_eligibility(tool, chat, arguments, proposed)
    assert compared["ok"]
    assert compared["data"]["fact_source"] == "applicant_confirmed_comparison"
    assert compared["data"]["assessment"]["applicant_eligibility"] == "reported_facts_match"
    changed = confirm_eligibility(tool, chat, {"facts": {"ielts_overall": "8"}}, proposed)
    assert not changed["ok"]
    for text in ("Do not confirm these facts.", "My friend has IELTS 7.", "What if I scored 7?"):
        denied = tool.invoke(
            arguments,
            config={
                "configurable": {
                    "thread_id": chat,
                    "current_user_message": text,
                    "eligibility_fact_confirmation": proposed["data"]["fact_confirmation"],
                }
            },
        )
        assert not denied["ok"]
    runtime.preparation_tasks.perform(
        chat, "start", {"source_url": "https://example.edu/msc", "intake": "September 2027"}
    )
    stale = confirm_eligibility(tool, chat, arguments, proposed)
    assert not stale["ok"]
    assert runtime.applications.list() == []


@pytest.mark.parametrize("language", ["What requirements apply?", "需要哪些条件？"])
def test_eligibility_answer_citations_include_only_referenced_criteria(tmp_path, language):
    runtime, chat = prepared_runtime(tmp_path)
    tool = build_eligibility_tool(runtime.preparation_tasks)
    arguments = {"facts": {"ielts_overall": "7"}}
    proposed = tool.invoke(arguments, config={"configurable": {"thread_id": chat}})
    compared = confirm_eligibility(tool, chat, arguments, proposed)
    citations = answer_citations(
        [
            HumanMessage(content=language),
            ToolMessage(
                content=json.dumps(compared), name="check_applicant_eligibility", tool_call_id="one"
            ),
        ]
    )
    ids = {
        str(key)
        for check in compared["data"]["assessment"]["eligibility_checks"]
        for key in check["evidence_ids"]
    }
    assert citations
    assert {item["evidence_id"] for item in citations} == ids
    assert all(str(item["url"]).startswith("https://example.edu/") for item in citations)


def test_context_recovery_keeps_latest_focused_read():
    original = ToolMessage(content="x" * 351_000, tool_call_id="large", name="read")
    focused = ToolMessage(content="focused " + "y" * 9_000, tool_call_id="focused", name="read")
    messages = [HumanMessage(content="Question"), original, focused]
    projection = project_context(messages, recover_tool_results=True)
    assert projection.omitted_tool_results == 1
    assert projection.messages[-1] is focused
    assert original.content == "x" * 351_000


@pytest.mark.parametrize("connector", [" OR ", "\nOR ", "\n或者 "])
def test_partial_language_clause_cannot_exclude_an_alternative(monkeypatch, connector):
    first = "IELTS overall score of at least 7.0"
    full = first + connector + "TOEFL overall score of at least 90 is required."
    monkeypatch.setattr("test_eligibility_comparison.POLICY", full)
    backend = inspection()
    backend.backend.client.data["requirements"][1].update(
        text="Minimum IELTS overall 8.5", excerpt=first
    )
    retained = backend.inspect("https://example.edu/msc", "September 2027")
    assert retained.draft.requirements[1].text == full
    assessment = PreparationProvenance.model_validate(retained.provenance).assessment
    compared = compare_applicant_facts(
        assessment, ApplicantEligibilityFacts(ielts_overall="6.5", toefl_total=105)
    )
    assert compared.eligibility_checks[1].status == "unknown"
    assert compared.applicant_eligibility != "reported_fact_mismatch"


def test_award_cannot_publish_unsupported_conditions_method_or_destination():
    data = terms()
    data["funding"][0].update(
        conditions=["Everyone qualifies", "Apply by 1 December 2027"],
        application_method="Automatic admission",
        application_url="https://unrelated.example/apply",
    )
    retained = service(data).inspect("https://example.edu/msc", "September 2027")
    award = retained.draft.scholarships[0]
    assert award.conditions == [AWARD]
    assert "unknown" in award.application_method
    assert award.application_url is None
    assert "Everyone qualifies" not in award.model_dump_json()


@pytest.mark.parametrize(
    "change",
    [
        {"evidence": [{"text": "Invented GPA 4.0", "source_refs": []}]},
        {"evidence": [{"text": "Invented GPA 4.0", "source_refs": ["profile.name"]}]},
        {"takeaway": "Guaranteed admission"},
        {"impression": "你一定录取"},
    ],
)
def test_profile_review_rejects_unsupported_claims_before_display(setup, change):
    service, _, _, provider, _ = setup
    provider.modify = lambda result: {**result, **change}
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "failed"
    assert result["result"] is None
    assert result["error"]["code"] == "assessment_invalid_output"


def test_profile_reference_cannot_support_institution_rule():
    from uuid import uuid4

    identifier = str(uuid4())
    result = AssessmentResult.model_validate(
        {
            "summary": "Comparison",
            "matches": [
                {
                    "opportunity_id": identifier,
                    "status": "aligned",
                    "rationale": "Comparison",
                    "requirements": [
                        {
                            "text": "GPA 4.0 required",
                            "status": "supported",
                            "source_refs": ["profile.education"],
                        }
                    ],
                }
            ],
        }
    )
    with pytest.raises(ValueError, match="programme evidence"):
        result.validate_scope(
            "matches",
            {
                "allowed_source_refs": {"profile.education": {}},
                "opportunities": [{"id": identifier}],
            },
        )


def test_panel_examples_are_balanced_and_stable_when_readers_are_reordered(setup, monkeypatch):
    from study_abroad.application import profile_review

    service, profile, _, provider, _ = setup
    quotes = {
        perspective: f"Confirmed {perspective}"
        for perspective in ("balanced", "sceptical", "opportunity", "fit_story")
    }
    profile["fields"]["education"] = list(quotes.values())
    provider.modify = lambda report: {
        **report,
        "evidence": [{"text": quotes[report["perspective"]], "source_refs": ["profile.education"]}]
        * 6,
    }
    first = run(service, service.preview("profile_review"))
    assert first["status"] == "succeeded"
    assert len(first["result"]["evidence"]) == 4
    monkeypatch.setattr(profile_review, "AGENTS", tuple(reversed(profile_review.AGENTS)))
    profile["version"] += 1
    second = run(service, service.preview("profile_review"))
    assert second["status"] == "succeeded"
    assert second["result"]["evidence"] == first["result"]["evidence"]


@pytest.mark.parametrize("disclaimer", ["Cannot guarantee admission.", "不能保证录取。"])
def test_negated_outcome_guarantee_is_valid_advice(setup, disclaimer):
    service, _, _, provider, _ = setup
    provider.modify = lambda report: {**report, "takeaway": disclaimer}
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "succeeded"


@pytest.mark.parametrize("question", ["Show the programme source", "查看项目来源"])
def test_directory_tools_retain_exact_listing_links_for_final_answers(
    tmp_path, monkeypatch, question
):
    from test_catalogue_memory_tools import send
    from test_directory_tools import synthetic_directory

    runtime, _, profile, directory = synthetic_directory(monkeypatch, tmp_path)
    chat = runtime.create()["session_id"]
    exploration = send(
        runtime,
        chat,
        question,
        "explore_catalogue",
        {"request": {"tab": "universities", "country": profile.country, "degrees": ["bachelor"]}},
    )
    citations = answer_citations(
        [
            HumanMessage(content=question),
            ToolMessage(
                content=json.dumps(exploration), name="explore_catalogue", tool_call_id="explore"
            ),
        ]
    )
    assert citations
    assert {citation["url"] for citation in citations} == {str(directory.sources[0].url)}
    assert all(citation["checked_at"] == "2026-12-02" for citation in citations)
    detail = send(
        runtime,
        chat,
        question,
        "get_directory_detail",
        {
            "university_id": str(profile.university_id),
            "kind": "programme",
            "name": directory.programmes[0].name,
            "level": "bachelor",
        },
    )
    exact = answer_citations(
        [
            HumanMessage(content=question),
            ToolMessage(
                content=json.dumps(detail), name="get_directory_detail", tool_call_id="detail"
            ),
        ]
    )
    assert len(exact) == 1
    assert exact[0]["title"] == directory.programmes[0].name
    assert exact[0]["url"] == str(directory.sources[0].url)
    assert "eligibility" in exact[0]["applicability"]
