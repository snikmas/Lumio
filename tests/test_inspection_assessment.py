"""Synthetic sourced fee/funding review retains conditions and explicit eligibility gaps."""

from dataclasses import replace

import pytest
from test_chat_sessions import runtime
from test_live_programme_backend import TEXT, URL, Client, Fetcher, extraction

from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.application.preparation_contracts import PreparationProvenance
from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
    ResearchFailure,
)
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

FEE = "International tuition: GBP 32,000 per academic year, September 2027."
AWARD = (
    "Data Science MSc September 2027 Alumni Award: 10% tuition discount. "
    "Alumni only; competitive selection. Apply separately by 1 June 2027."
)


class TermsFetcher(Fetcher):
    def fetch(self, url):
        return replace(super().fetch(url), text=TEXT + "\n" + FEE + "\n" + AWARD)


def terms():
    data = extraction()
    data["fees"] = [
        {
            "page_index": 0,
            "excerpt": FEE,
            "description": "Tuition",
            "money": {"amount": "32000", "currency": "GBP"},
            "period": "academic_year",
            "academic_year": "2027/2028",
            "student_category": "International",
            "applicable_scope": "International tuition",
            "note": "Fee status and other costs require review.",
        }
    ]
    data["funding"] = [
        {
            "page_index": 0,
            "excerpt": AWARD,
            "name": "Alumni Award",
            "qualification": "master",
            "benefits": [
                {
                    "description": "Tuition discount",
                    "money": None,
                    "tuition_percent": "10",
                    "period": "academic_year",
                }
            ],
            "conditions": ["Alumni only", "Competitive selection", "Apply by 1 June 2027"],
            "application_method": "Separate application",
            "application_url": None,
            "applicable_scope": "Data Science MSc September 2027 alumni",
            "note": "Potential funding only; eligibility and award receipt unknown.",
        }
    ]
    return data


def service(data=None, cache=None):
    return LiveProgrammeInspectionService(
        LiveProgrammeResearch(
            fetcher=TermsFetcher(),
            client=Client(terms() if data is None else data),
            allow_search=False,
        ),
        cache_path=cache,
    )


def test_separate_assessments_preserve_money_conditions_and_sources(tmp_path):
    first = service(cache=tmp_path / "cache").inspect(URL, "September 2027")
    provenance = PreparationProvenance.model_validate(first.provenance)
    assessment = provenance.assessment
    assert assessment is not None
    assert assessment.fee_status == "partial"
    assert assessment.funding_status == "potential"
    assert assessment.applicant_eligibility == "unknown"
    assert str(assessment.fees[0].money.amount) == "32000"
    assert assessment.fees[0].money.currency == "GBP"
    assert assessment.fees[0].period == "academic_year"
    award = assessment.potential_funding[0]
    assert award.conditions == terms()["funding"][0]["conditions"]
    assert award.consideration_state == "needs_review"
    assert award.evidence_state == "uncertain"
    assert assessment.eligibility_checks[0].status == "unknown"
    assert assessment.eligibility_checks[0].criterion == "A bachelor's degree is required."
    citations = {source.evidence_id: source for source in assessment.sources}
    assert citations[assessment.fees[0].evidence_ids[0]].excerpt == FEE
    assert citations[award.evidence_ids[0]].excerpt == AWARD
    assert assessment.unknowns and assessment.next_actions
    reopened = service(cache=tmp_path / "cache").inspect(URL, "September 2027")
    assert reopened.provenance["reused"] is True
    assert reopened.provenance["assessment"] == first.provenance["assessment"]
    assert reopened.draft == first.draft


@pytest.mark.parametrize("category", ["fees", "funding"])
def test_terms_without_exact_source_passage_fail(category):
    data = terms()
    data[category][0]["excerpt"] = "Unsupported invented source terms"
    with pytest.raises(ResearchFailure) as failure:
        service(data).inspect(URL, "September 2027")
    assert failure.value.code == "unsupported_evidence"


def test_unknown_amount_is_not_zero_and_missing_terms_are_not_absence():
    data = terms()
    data["fees"][0]["money"]["amount"] = None
    result = service(data).inspect(URL, "September 2027")
    assert result.draft.fees[0].money.amount is None
    assert result.draft.fees[0].evidence_state == "uncertain"
    missing = service(extraction()).inspect(URL, "September 2027")
    assessment = missing.provenance["assessment"]
    assert assessment["fee_status"] == assessment["funding_status"] == "unknown"
    assert assessment["potential_funding"] == []
    assert any("availability remains unknown" in text for text in assessment["unknowns"])


def test_wren_tool_receives_separate_assessments_without_saving(tmp_path):
    rt = runtime(tmp_path)
    tools = {
        tool.name: tool
        for tool in build_preparation_tools(
            repository=rt.applications,
            inspection_service=service(),
        )
    }
    result = tools["inspect_programme"].invoke({"source_url": URL, "intake": "September 2027"})
    assert result["ok"] is True
    assessment = result["data"]["provenance"]["assessment"]
    assert assessment["fees"][0]["money"]["currency"] == "GBP"
    assert assessment["potential_funding"][0]["conditions"][0] == "Alumni only"
    assert assessment["eligibility_checks"][0]["status"] == "unknown"
    assert rt.applications.list() == []
