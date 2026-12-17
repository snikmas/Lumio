"""Fixed synthetic cases for the local comparison layer. No provider is called."""

import pytest
from test_eligibility_comparison import inspection
from test_live_programme_backend import URL

from study_abroad.application.eligibility_criteria import ApplicantEligibilityFacts
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance


@pytest.mark.parametrize(
    "score, evidence, expected",
    [
        ("8.5", "available", "matched"),
        ("5.5", "available", "mismatched"),
        (None, "available", "unknown"),
        ("8.5", "missing", "unknown"),
        ("8.5", "unrelated", "unknown"),
        ("8.5", "uncertain", "unknown"),
    ],
)
def test_sourced_comparison_and_abstention(score, evidence, expected):
    result = inspection().inspect(URL, "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    language = assessment.eligibility_checks[1]
    if evidence == "missing":
        language.evidence_ids = []
    elif evidence == "unrelated":
        language.evidence_ids = assessment.eligibility_checks[0].evidence_ids
    elif evidence == "uncertain":
        language.evidence_state = "uncertain"
    facts = ApplicantEligibilityFacts(prior_qualification="bachelor", ielts_overall=score)
    compared = compare_applicant_facts(assessment, facts)
    check = compared.eligibility_checks[1]
    assert check.status == expected
    if expected != "unknown":
        assert check.evidence_ids
        assert set(check.evidence_ids) <= {item.evidence_id for item in compared.sources}
    if expected != "matched":
        assert compared.applicant_eligibility != "reported_facts_match"
    assert "not an admission" in compared.limit
