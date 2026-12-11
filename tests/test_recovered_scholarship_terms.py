"""Preserve source restrictions found during the dated scholarship recovery."""

import pytest

from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.scholarship_details import read_scholarship_details
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory


@pytest.fixture(scope="module")
def recovered():
    profiles = {p.university_id: p for p in universities()}
    return {
        key: read_scholarship_details(profiles[identity(f"university:{key}")])
        for key in ("mcgill", "ottawa", "sydney", "anu", "queensland", "wisconsin")
    }


def award(rows, title):
    matches = [row for row in rows if row.title == title]
    assert len(matches) == 1
    return matches[0]


def test_calendar_award_does_not_inherit_the_next_sections_application_deadline(recovered):
    row = award(recovered["mcgill"], "ROWLINSON TRAVELLING PRIZE")
    facts = row.reviewed_facts
    assert "no application" in facts["application_route"].lower()
    assert "automatically" in facts["application_route"]
    assert "Rhodes" in facts["eligibility"]
    assert "April" not in facts["published_terms"]


def test_legacy_vanier_closure_overrides_vendor_placeholder_deadlines(recovered):
    rows = [row for row in recovered["ottawa"] if "Vanier" in row.title]
    assert len(rows) == 3
    for row in rows:
        assert row.call_status == "historical_closed_replaced_program"
        assert "no longer accepting applications" in row.reviewed_facts["closure_successor_notice"]
        for variant in row.reviewed_facts["competition_variants"]:
            assert variant["status"] == "historical_closed_replaced_program"
            assert not str(variant.get("application_deadline_iso", "")).startswith("9999")


def test_sydney_retains_the_published_directory_audience_without_inventing_exclusivity(recovered):
    row = award(recovered["sydney"], "AE and FAQ Stephens Scholarship")
    context = row.reviewed_facts["directory_context"]
    assert context["audience_labels"] == ["domestic"]
    assert context["study_level_labels"] == ["postgraduate research"]
    assert context["scope_is_not_an_exclusive_eligibility_conclusion"] is True


def test_anu_substantive_benefits_replace_contradictory_cms_widgets(recovered):
    merit = award(
        recovered["anu"], "ANU College of Business & Economics Postgraduate Merit Scholarship"
    )
    assert merit.reviewed_facts["benefit"] != "testing"
    assert "letter of offer" in merit.reviewed_facts["benefit"]
    humanitarian = award(recovered["anu"], "ANU Humanitarian Scholarship")
    benefit = humanitarian.reviewed_facts["benefit"]
    assert "Year 1 $21,132" in benefit and "Year 4 $13,680" in benefit
    assert "100% tuition" in benefit
    assert "closed" in humanitarian.call_status


def test_uq_rounds_keep_distinct_deadlines_commencement_and_closed_audience(recovered):
    row = award(
        recovered["queensland"],
        "Graduate Research School Scholarships (UQGRSS) – includes Research Training Program (RTP)",
    )
    assert "undated" not in row.call_status
    rounds = row.reviewed_facts["application_rounds"]
    upcoming = [entry for entry in rounds if entry["round_name_as_published"]]
    assert [entry["application_deadline_iso"] for entry in upcoming] == [
        "2027-01-25",
        "2027-05-31",
        "2027-10-04",
    ]
    assert all(entry["eligible_commencement_intake_as_published"] for entry in upcoming)
    closed = next(entry for entry in rounds if entry["application_deadline_iso"] == "2026-08-31")
    assert "closed" in closed["call_status"]
    assert closed["published_audience_scope"] == "Domestic and onshore international applicants"
    assert "EOI" in row.reviewed_facts["application_route"]
    assert "Step 2: Submit a full application" in row.reviewed_facts["application_route"]


def test_conflicting_wisconsin_description_is_not_attached_to_the_listed_award(recovered):
    title = "Ashtiani Family Trust STAR Scholarship"
    assert all(row.title != title for row in recovered["wisconsin"])
    profile = next(p for p in universities() if p.university_id == identity("university:wisconsin"))
    assert any(row.title == title for row in read_scholarship_directory(profile).awards)
