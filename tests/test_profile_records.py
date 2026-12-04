"""Structured profile workflows against isolated, synthetic fixture workspaces."""

import json
from uuid import uuid4

import pytest
from pydantic import ValidationError
from test_browser_workspace import FIXTURES, client, runtime

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.profile import PREFERENCE_FIELDS, fact_values, merge_fields
from study_abroad.domain.models import ApplicationDraft
from study_abroad.domain.profile import RECORD_FIELDS, ProfileFields


def records():
    return {
        "education_records": [
            {
                "id": str(uuid4()),
                "institution": "Fixture College",
                "degree": "BSc",
                "dates": "2020–2024",
                "grade_scale": "3.6 / 4.0",
                "relevant_modules": "Statistics",
            }
        ],
        "test_scores": [
            {
                "id": str(uuid4()),
                "test_type": "IELTS",
                "overall": "7.5",
                "component_scores": {"writing": "7"},
                "test_date": "2025-11-01",
            }
        ],
        "languages": [
            {"id": str(uuid4()), "language": "French", "assessment": "self_assessed", "level": "A2"}
        ],
        "experiences": [
            {
                "id": str(uuid4()),
                "role": "Fixture researcher",
                "organisation": "Fixture lab",
                "dates": "2024–2025",
                "contribution": "Built a synthetic dataset",
                "outcome": "Published a fixture report",
                "evidence": "Applicant notes",
            }
        ],
        "referees": [
            {
                "id": str(uuid4()),
                "name": "Fixture Referee",
                "relationship": "Project supervisor",
                "email": "referee@example.org",
                "application_note": "Fixture MSc",
            }
        ],
    }


def save(c, fields, version=0):
    return c.put(
        "/api/profile",
        json={
            "action_id": str(uuid4()),
            "expected_version": version,
            "confirmed": True,
            "fields": fields,
        },
    )


def test_records_persist_restart_legacy_omission_explicit_clear_and_conflict(tmp_path):
    entered = records()
    with client(runtime(tmp_path)) as c:
        response = save(c, {"education": "Narrative retained", **entered})
        assert response.status_code == 200, response.text
        stored = response.json()["data"]["fields"]
        conflict = save(c, {"test_scores": []})
        assert conflict.status_code == 409
        assert c.get("/api/profile").json()["data"]["fields"] == stored
    with client(runtime(tmp_path)) as c:
        restarted = c.get("/api/profile").json()["data"]
        assert restarted["fields"] == stored
        legacy = save(c, {"background": "Legacy client notes"}, version=1)
        assert legacy.status_code == 200, legacy.text
        for key in RECORD_FIELDS:
            assert legacy.json()["data"]["fields"][key] == stored[key]
        cleared = save(c, {"test_scores": []}, version=2)
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["data"]["fields"]["test_scores"] == []
        assert cleared.json()["data"]["fields"]["education_records"] == stored["education_records"]


def test_records_safe_facts_and_application_snapshot(tmp_path):
    rt = runtime(tmp_path)
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    application_id = str(rt.applications.save(draft))
    with client(rt) as c:
        saved = save(c, records())
        assert saved.status_code == 200, saved.text
        path = f"/api/applications/{application_id}/profile-snapshot"
        preview = c.get(path)
        assert preview.status_code == 200, preview.text
        data = preview.json()["data"]
        proposed = {item["key"]: item["proposed"] for item in data["changes"]}
        assert (
            json.loads(proposed["profile.education_records"])[0]["institution"] == "Fixture College"
        )
        applied = c.post(
            path,
            json={
                "action_id": str(uuid4()),
                "confirmed": True,
                "expected_profile_version": data["expected_profile_version"],
                "expected_application_version": data["expected_application_version"],
            },
        )
        assert applied.status_code == 200, applied.text
        detail = c.get(f"/api/applications/{application_id}").json()["data"]
        for key in RECORD_FIELDS:
            assert detail["profile_snapshot"]["fields"][key] == saved.json()["data"]["fields"][key]
    assert not RECORD_FIELDS & PREFERENCE_FIELDS
    assert all(
        key not in BrowserWorkspace(rt).profile.preferences()["fields"] for key in RECORD_FIELDS
    )


def test_record_sources_must_be_linked_and_version_bound(tmp_path):
    row = records()["education_records"][0]
    with client(runtime(tmp_path)) as c:
        original = c.post(
            "/api/documents",
            content=b"%PDF-1.4 synthetic fixture",
            headers={
                "X-Action-ID": str(uuid4()),
                "X-Document-Name": "fixture.pdf",
                "X-Document-Kind": "transcript",
            },
        )
        assert original.status_code == 200, original.text
        document = original.json()["data"]
        row.update(
            source_document_id=document["document_id"], source_document_version=document["version"]
        )
        assert save(c, {"education_records": [row]}).status_code == 409
        link = c.post(
            "/api/profile/documents",
            json={
                "action_id": str(uuid4()),
                "expected_version": 0,
                "document_id": document["document_id"],
                "document_version": document["version"],
            },
        )
        assert link.status_code == 200, link.text
        assert (
            save(c, {"education_records": [{**row, "source_document_version": 99}]}, 1).status_code
            == 409
        )
        accepted = save(c, {"education_records": [row]}, 1)
        assert accepted.status_code == 200, accepted.text
        assert (
            accepted.json()["data"]["fields"]["education_records"][0]["source_document_version"]
            == document["version"]
        )


@pytest.mark.parametrize(
    "kind,patch",
    [
        ("education_records", {"institution": ""}),
        ("education_records", {"source_document_id": str(uuid4())}),
        ("education_records", {"institution": "x" * 201}),
        ("test_scores", {"overall": "9.5"}),
        ("test_scores", {"overall": "7.1"}),
        ("test_scores", {"overall": True}),
        ("test_scores", {"component_scores": {"writing": "7.1"}}),
        ("test_scores", {"test_type": "TOEFL_iBT", "overall": "121"}),
        (
            "test_scores",
            {"test_type": "TOEFL_iBT", "overall": "100", "component_scores": {"writing": "31"}},
        ),
        (
            "test_scores",
            {"test_type": "GRE", "overall": None, "component_scores": {"verbal": "129"}},
        ),
        (
            "test_scores",
            {
                "test_type": "GRE",
                "overall": None,
                "component_scores": {"analytical_writing": "4.2"},
            },
        ),
        ("test_scores", {"test_type": "GRE", "overall": "300", "component_scores": {}}),
        ("test_scores", {"test_type": "custom", "test_name": "Fixture test", "scale": ""}),
        ("test_scores", {"component_scores": {"unknown": "5"}}),
        ("test_scores", {"overall": None, "component_scores": {}}),
        ("test_scores", {"test_date": "not a date"}),
        ("languages", {"assessment": "certified"}),
        ("languages", {"assessment": "self_assessed", "certification": "inferred"}),
        ("languages", {"level": "other"}),
        ("languages", {"level": "proficient"}),
        ("experiences", {"contribution": ""}),
        ("referees", {"email": "not an email"}),
    ],
)
def test_invalid_record_values(kind, patch):
    row = {**records()[kind][0], **patch}
    with pytest.raises(ValidationError):
        ProfileFields.model_validate({kind: [row]})


@pytest.mark.parametrize(
    "score",
    [
        {"test_type": "IELTS", "overall": "0", "component_scores": {"writing": "9"}},
        {"test_type": "TOEFL_iBT", "overall": "120", "component_scores": {"writing": "30"}},
        {
            "test_type": "GRE",
            "component_scores": {
                "quantitative": "170",
                "verbal": "130",
                "analytical_writing": "5.5",
            },
        },
        {
            "test_type": "custom",
            "test_name": "Fixture scale",
            "scale": "0–200 points",
            "overall": "145.2",
            "component_scores": {"project": "70.5"},
        },
    ],
)
def test_valid_original_test_scales(score):
    fields = ProfileFields.model_validate({"test_scores": [{"id": str(uuid4()), **score}]})
    assert (
        json.loads(fact_values(fields)["profile.test_scores"])[0]["test_type"] == score["test_type"]
    )


def test_record_ids_limits_partial_preferences_and_serialization():
    data = records()
    duplicate = {**data, "education_records": data["education_records"] * 2}
    with pytest.raises(ValidationError):
        ProfileFields.model_validate(duplicate)
    with pytest.raises(ValidationError):
        ProfileFields.model_validate(
            {"languages": [{**data["languages"][0], "id": str(uuid4())} for _ in range(31)]}
        )
    baseline = ProfileFields.model_validate(data)
    patched = merge_fields(
        baseline, ProfileFields(study_preferences="Evening classes"), partial=True
    )
    assert patched.education_records == baseline.education_records
    assert "test_scores" not in ProfileFields().model_dump(mode="json")
    assert ProfileFields(test_scores=[]).model_dump(mode="json")["test_scores"] == []
