"""Public catalogue consumers retain facts without shipping duplicated audit bodies."""

import json

import pytest
from test_browser_workspace import client, runtime

from study_abroad.api import discovery
from study_abroad.application import catalogue_explore
from study_abroad.application.discovery import DiscoveryService
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.maintained_catalogue import universities
from study_abroad.infrastructure.sources.scholarship_details import read_scholarship_details


@pytest.mark.parametrize("surface", ["directory", "explore"])
def test_public_facts_and_citations_do_not_copy_audit_bodies(tmp_path, monkeypatch, surface):
    university = next(
        p for p in universities() if p.university_id == identity("university:cn-peking")
    )
    row = read_scholarship_details(university)[0]
    marker = "AUDIT_ONLY_BODY_" * 10_000
    row.provenance[0].evidence_quote = marker
    row.provenance[0].source_document_context = {
        "body_file": "private-audit/example.body",
        "raw": marker,
    }
    original = row.model_dump(mode="json")

    if surface == "directory":
        monkeypatch.setattr(discovery, "read_scholarship_details", lambda _profile: [row])
        with client(runtime(tmp_path)) as browser:
            response = browser.get(
                f"/api/catalogue/universities/{university.university_id}/scholarship-directory"
            )
            assert response.status_code == 200
            result = response.json()["data"]["details"][0]
    else:
        monkeypatch.setattr(catalogue_explore, "read_scholarship_details", lambda _profile: [row])
        service = DiscoveryService(None, catalogue=[], university_profiles=[university])
        matches = catalogue_explore.explore(service, tab="scholarships", query=row.title)["items"]
        result = next(item["details"] for item in matches if item["url"] == str(row.url))

    for key in (
        "university_id",
        "title",
        "url",
        "source_url",
        "reviewed_facts",
        "checked_on",
        "call_status",
        "scope_note",
    ):
        assert result[key] == original[key]
    for public, evidence in zip(result["provenance"], original["provenance"], strict=True):
        for key in ("url", "source_url", "checked_on", "source_body_sha256"):
            assert public[key] == evidence[key]
    encoded = json.dumps(result)
    assert "AUDIT_ONLY_BODY_" not in encoded
    assert "private-audit/example.body" not in encoded
    assert len(encoded) < len(json.dumps(original)) // 10
    assert row.model_dump(mode="json") == original
    result["reviewed_facts"]["benefit"] = "Response caller mutation"
    assert row.model_dump(mode="json") == original
