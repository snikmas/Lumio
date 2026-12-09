"""Public university enrichment is retrievable without changing applicant state."""

from uuid import uuid4

import pytest
from test_browser_workspace import client, runtime

from study_abroad.api import discovery
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.university_enrichment import read_university_enrichment


def test_university_detail_and_enrichment_endpoint_preserve_public_provenance(tmp_path):
    uid = identity("university:oxford")
    expected = read_university_enrichment(uid).model_dump(mode="json")
    with client(runtime(tmp_path)) as c:
        path = f"/api/catalogue/universities/{uid}"
        assert c.get(f"{path}/enrichment").json()["data"] == expected
        assert c.get(path).json()["data"]["enrichment"] == expected
        assert c.get(path).json()["data"]["enrichment_status"] == "available"
        assert c.get("/api/saved/universities").json()["data"] == []
        assert c.get(f"/api/catalogue/universities/{uuid4()}/enrichment").status_code == 404


def test_missing_enrichment_does_not_hide_known_university(tmp_path, monkeypatch):
    monkeypatch.setattr(discovery, "read_university_enrichment", lambda _: None)
    with client(runtime(tmp_path)) as c:
        path = f"/api/catalogue/universities/{identity('university:oxford')}"
        assert c.get(f"{path}/enrichment").json() == {"ok": True, "data": None}
        result = c.get(path)
        assert result.status_code == 200
        assert result.json()["data"]["enrichment"] is None
        assert result.json()["data"]["enrichment_status"] == "not_indexed"


@pytest.mark.parametrize("error", [ValueError("Invalid snapshot"), FileNotFoundError()])
def test_failed_enrichment_does_not_hide_core_university(tmp_path, monkeypatch, error):
    def fail(_university_id):
        raise error

    monkeypatch.setattr(discovery, "read_university_enrichment", fail)
    with client(runtime(tmp_path)) as c:
        path = f"/api/catalogue/universities/{identity('university:oxford')}"
        response = c.get(path)
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["enrichment"] is None
        assert data["enrichment_status"] == "unavailable"
        assert data["programme_directory_count"] > 0
        enrichment = c.get(f"{path}/enrichment")
        assert enrichment.status_code == 503
        assert enrichment.json()["error"]["code"] == "enrichment_unavailable"
