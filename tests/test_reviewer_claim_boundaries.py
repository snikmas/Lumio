"""Profile narratives and alternative source branches share the evidence boundary."""

import pytest
from test_assessments import run
from test_assessments import setup as setup
from test_eligibility_comparison import inspection

from study_abroad.application.eligibility_criteria import ApplicantEligibilityFacts
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance
from study_abroad.application.profile_review import AGENTS, REVIEW_NOTICES


@pytest.mark.parametrize("field", ["takeaway", "impression", "next_action"])
@pytest.mark.parametrize(
    "claim",
    [
        "Your confirmed GPA is 4.0 and you have five publications.",
        "Your IELTS score is 9.0.",
        "你已发表五篇论文，雅思成绩为九分。",
        "Review your five publications before submitting your IELTS score of 9.0.",
    ],
)
def test_all_profile_narrative_fields_reject_invented_facts(setup, field, claim):
    service, _, _, provider, _ = setup
    provider.modify = lambda report: {**report, field: claim}
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "failed"
    assert result["result"] is None
    assert result["error"]["code"] == "assessment_invalid_output"
    assert all(reader["status"] == "invalid" for reader in result["reader_runs"])


def test_prominent_quoted_facts_need_their_own_valid_observation_reference(setup):
    service, _, _, provider, _ = setup
    provider.modify = lambda report: {**report, "takeaway": "Synthetic"}
    missing = run(service, service.preview("profile_review"))
    assert missing["status"] == "failed"
    provider.modify = lambda report: {
        **report,
        "takeaway": "Synthetic",
        "impression": "Synthetic",
        "evidence": [{"text": "Synthetic", "source_refs": ["profile.name"]}],
    }
    grounded = run(service, service.preview("profile_review"))
    assert grounded["status"] == "succeeded"
    assert len(grounded["result"]["readers"]) == 4
    assert all(reader["takeaway"] == "Synthetic" for reader in grounded["result"]["readers"])
    assert all(
        reader["evidence"][0]["source_refs"] == ["profile.name"]
        for reader in grounded["result"]["readers"]
    )


def test_profile_schema_exposes_human_readable_safe_actions_and_neutral_notices(setup):
    service, _, _, provider, _ = setup
    result = run(service, service.preview("profile_review"))
    assert result["status"] == "succeeded"
    assert len(provider.calls) == 4
    for call in provider.calls:
        schema = call["schema"]
        assert set(schema["required"]) == set(schema["properties"])
        assert schema["additionalProperties"] is False
        assert schema["properties"]["next_action"]["enum"] == [agent.example for agent in AGENTS]
        assert "Repeat an exact" in schema["properties"]["takeaway"]["description"]
        assert all(
            notice in schema["properties"]["impression"]["description"] for notice in REVIEW_NOTICES
        )
    assert all(reader["takeaway"] in REVIEW_NOTICES for reader in result["result"]["readers"])


@pytest.mark.parametrize(
    "header",
    [
        "Either of the following tests is acceptable:",
        "以下英语考试任选其一：",
    ],
)
@pytest.mark.parametrize("branch", ["ielts_overall", "toefl_total"])
@pytest.mark.parametrize("prefix", ["", "- ", "2. "])
@pytest.mark.parametrize("separator", ["\n", "\n  \n"])
def test_second_language_branch_retains_header_and_alternative(
    monkeypatch, header, branch, prefix, separator
):
    ielts = "IELTS overall score of at least 7.0 is required."
    toefl = "TOEFL overall score of at least 90 is required."
    policy = header + separator + prefix + ielts + separator + prefix + toefl
    monkeypatch.setattr("test_eligibility_comparison.POLICY", policy)
    backend = inspection()
    selected = ielts if branch == "ielts_overall" else toefl
    item = backend.backend.client.data["requirements"][1]
    item.update(text=selected, excerpt=selected)
    item["comparison"] = {
        "kind": "numeric",
        "field": branch,
        "minimum": "7" if branch == "ielts_overall" else "90",
        "maximum": None,
    }
    result = backend.inspect("https://example.edu/msc", "September 2027")
    assert result.draft.requirements[1].text == policy
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert assessment.eligibility_checks[1].comparison is None
    compared = compare_applicant_facts(
        assessment, ApplicantEligibilityFacts(ielts_overall="8", toefl_total=80)
    )
    assert compared.eligibility_checks[1].status == "unknown"
    assert compared.applicant_eligibility != "reported_fact_mismatch"

@pytest.mark.parametrize("position", ["before", "after"])
def test_language_comparison_does_not_absorb_unrelated_age_limit(monkeypatch, position):
    ielts = "IELTS overall score of at least 7.0 is required."
    age = "Age at most 30 is required."
    lines = (age, ielts) if position == "before" else (ielts, age)
    monkeypatch.setattr("test_eligibility_comparison.POLICY", "\n".join(lines))
    backend = inspection()
    backend.backend.client.data["requirements"][1].update(text=ielts, excerpt=ielts)
    result = backend.inspect("https://example.edu/msc", "September 2027")
    assert result.draft.requirements[1].text == ielts
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    compared = compare_applicant_facts(assessment, ApplicantEligibilityFacts(ielts_overall="8"))
    assert compared.eligibility_checks[1].status == "matched"
