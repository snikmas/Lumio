"""Adversarial extractor outputs cannot turn a matching quotation into false facts."""

from decimal import Decimal

import pytest
from test_eligibility_comparison import inspection
from test_inspection_assessment import FEE, service, terms

from study_abroad.application.eligibility_criteria import (
    ApplicantEligibilityFacts,
    NumericCriterion,
)
from study_abroad.application.inspection_assessment import compare_applicant_facts
from study_abroad.application.preparation_contracts import PreparationProvenance


@pytest.mark.parametrize(
    "proposal",
    [
        {"kind": "numeric", "field": "ielts_overall", "minimum": None, "maximum": "7"},
        {"kind": "numeric", "field": "age", "minimum": "7", "maximum": None},
        {"kind": "numeric", "field": "toefl_total", "minimum": "7", "maximum": None},
    ],
)
@pytest.mark.parametrize("score", ["6.5", "8"])
def test_direction_and_field_must_match_the_source(proposal, score):
    backend = inspection()
    backend.backend.client.data["requirements"][1]["comparison"] = proposal
    result = backend.inspect("https://example.edu/msc", "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert assessment.eligibility_checks[1].comparison is None
    compared = compare_applicant_facts(assessment, ApplicantEligibilityFacts(ielts_overall=score))
    assert compared.eligibility_checks[1].status == "unknown"


@pytest.mark.parametrize(
    "source",
    [
        "IELTS overall score of more than 7.0 is required.",
        "IELTS overall score of at least 7.0 is normally required unless exempt.",
        "IELTS overall score of at least 7.0 OR TOEFL overall score of at least 90 is required.",
    ],
)
def test_exclusive_conditional_and_alternative_rules_stay_unknown(monkeypatch, source):
    monkeypatch.setattr("test_eligibility_comparison.POLICY", source)
    result = inspection().inspect("https://example.edu/msc", "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert assessment.eligibility_checks[1].comparison is None
    compared = compare_applicant_facts(assessment, ApplicantEligibilityFacts(ielts_overall="8"))
    assert compared.eligibility_checks[1].status == "unknown"


def test_reopened_legacy_preview_cannot_compare_an_ungrounded_operator():
    result = inspection().inspect("https://example.edu/msc", "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assessment.eligibility_checks[1].comparison = NumericCriterion(
        field="ielts_overall",
        maximum=Decimal("7"),
    )
    for score in ("6.5", "8"):
        compared = compare_applicant_facts(
            assessment, ApplicantEligibilityFacts(ielts_overall=score)
        )
        assert compared.eligibility_checks[1].status == "unknown"


@pytest.mark.parametrize(
    "money",
    [
        {"amount": "1", "currency": "USD"},
        {"amount": "32000", "currency": "USD"},
        {"amount": "1", "currency": "GBP"},
    ],
)
def test_fee_amount_and_currency_must_be_grounded_as_one_expression(money):
    data = terms()
    data["fees"][0]["money"] = money
    result = service(data).inspect("https://example.edu/msc", "September 2027")
    assessment = PreparationProvenance.model_validate(result.provenance).assessment
    assert result.draft.fees == []
    assert assessment.fee_status == "unknown"
    assert any(source.excerpt == FEE for source in assessment.sources)
    assert any("Fee value or period remains unknown" in gap for gap in assessment.unknowns)


def test_unsupported_fee_period_and_cohort_are_not_published_as_facts():
    data = terms()
    data["fees"][0]["period"] = "once"
    assert service(data).inspect("https://example.edu/msc", "September 2027").draft.fees == []
    valid = service().inspect("https://example.edu/msc", "September 2027").draft.fees[0]
    assert valid.academic_year is None
    assert valid.money.amount == Decimal("32000")
    assert valid.money.currency == "GBP"
    assert valid.period == "academic_year"


def test_award_cannot_replace_ten_percent_with_full_tuition():
    data = terms()
    data["funding"][0]["benefits"][0]["tuition_percent"] = "100"
    data["funding"][0]["benefits"][0]["description"] = "100% tuition discount"
    result = service(data).inspect("https://example.edu/msc", "September 2027")
    benefit = result.draft.scholarships[0].benefits[0]
    assert benefit.tuition_percent is None
    assert benefit.money is None
    assert "unknown" in benefit.description
    assert "100" not in benefit.description
    valid = service().inspect("https://example.edu/msc", "September 2027").draft.scholarships[0]
    assert valid.benefits[0].tuition_percent == Decimal("10")
    assert valid.benefits[0].period is None


def test_wrong_award_cash_currency_is_unknown():
    data = terms()
    benefit = data["funding"][0]["benefits"][0]
    benefit["tuition_percent"] = None
    benefit["money"] = {"currency": "USD", "amount": "1000"}
    result = service(data).inspect("https://example.edu/msc", "September 2027")
    checked = result.draft.scholarships[0].benefits[0]
    assert checked.money is None
    assert "unknown" in checked.description


@pytest.mark.parametrize(
    "source",
    [
        "Award: up to 100% tuition discount.",
        "Award: 10-100% tuition discount.",
        "Award: 100% tuition is not covered.",
    ],
)
def test_benefit_ranges_caps_and_exclusions_cannot_become_exact_percentages(source):
    from study_abroad.application.source_grounding import grounded_benefit
    from study_abroad.domain.models import ScholarshipBenefit

    result = grounded_benefit(
        ScholarshipBenefit(description="Full tuition", tuition_percent=100, period=None),
        source,
    )
    assert result.tuition_percent is None
    assert "unknown" in result.description


def test_inclusive_age_maximum_has_real_useful_source_grounding():
    from study_abroad.application.source_grounding import criterion_is_grounded

    criterion = NumericCriterion(field="age", maximum=35)
    assert criterion_is_grounded(criterion, "Applicants must be aged at most 35.")
    assert not criterion_is_grounded(criterion, "Applicants must be aged under 35.")
    assert not criterion_is_grounded(criterion, "Applicants must be aged at least 35.")


@pytest.mark.parametrize(
    "connector", ["-", "–", "—", "−", "‑", " to ", "to", " TO ", "~", "/", " or ", "±", "…"]
)
def test_monetary_range_endpoints_are_never_exact_fee_or_cash_values(connector):
    from study_abroad.application.source_grounding import grounded_benefit, grounded_fee
    from study_abroad.domain.models import Money, ScholarshipBenefit

    fee = service().inspect("https://example.edu/msc", "September 2027").draft.fees[0]
    fee_source = f"International tuition: GBP 32,000{connector}40,000 per academic year."
    assert grounded_fee(fee, fee_source) is None
    cash = ScholarshipBenefit(
        description="Award", money=Money(amount=1000, currency="GBP"), period="once"
    )
    result = grounded_benefit(cash, f"Award: GBP 1,000{connector}5,000 once.")
    assert result.money is None
    assert "unknown" in result.description


@pytest.mark.parametrize(
    "quote",
    [
        "GBP 1,000–GBP 5,000",
        "1,000 GBP–5,000 GBP",
        "1,000–5,000 GBP",
        "GBP 1,000to5,000",
        "GBP 1,000…5,000",
        "GBP 1k-5k",
        "GBP 1,000 and 5,000",
        "GBP 1,000 — £5,000",
    ],
)
def test_repeated_reversed_and_abbreviated_currency_ranges_stay_unknown(quote):
    from study_abroad.application.source_grounding import grounded_benefit
    from study_abroad.domain.models import Money, ScholarshipBenefit

    # Even an abbreviated first endpoint cannot be treated as an exact GBP 1.
    amount = 1 if "1k" in quote else 1000
    cash = ScholarshipBenefit(
        description="Award", money=Money(amount=amount, currency="GBP"), period="once"
    )
    assert grounded_benefit(cash, f"Award: {quote} once.").money is None


def test_academic_year_range_does_not_hide_a_single_exact_fee():
    from study_abroad.application.source_grounding import grounded_benefit, grounded_fee
    from study_abroad.domain.models import Money, ScholarshipBenefit

    fee = service().inspect("https://example.edu/msc", "September 2027").draft.fees[0]
    checked = grounded_fee(fee, "International tuition: GBP 32,000 per academic year, 2027–2028.")
    assert checked is not None and checked.money.amount == Decimal("32000")
    cash = ScholarshipBenefit(
        description="Award", money=Money(amount=1000, currency="GBP"), period="once"
    )
    assert grounded_benefit(cash, "Award: GBP 1,000 once.").money.amount == Decimal("1000")
