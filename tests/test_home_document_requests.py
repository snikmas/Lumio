"""Applicant-recorded follow-up requests stay scoped and survive a restart."""

from uuid import uuid4

from test_browser_workspace import FIXTURES, client, runtime

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.domain.models import ApplicationDraft


def test_document_request_persists_and_can_be_resolved_without_changing_other_app(tmp_path, draft):
    rt = runtime(tmp_path)
    with BrowserWorkspace(rt).workflow(initialize=True) as service:
        first = service.save_application(draft)
        second_draft = ApplicationDraft.model_validate_json(
            (FIXTURES / "melbourne.json").read_text()
        )
        second = service.save_application(second_draft)
    c = client(rt)
    initial = c.get("/api/home/journey").json()["data"]
    records = {row["application_id"]: row for row in initial}
    current = records[str(first)]
    other = records[str(second)]

    def update(operation, value, expected=200):
        nonlocal current
        response = c.put(
            f"/api/applications/{first}/lifecycle",
            json={
                "action_id": str(uuid4()),
                "expected_version": current["version"],
                "operation": operation,
                "value": value,
            },
        )
        assert response.status_code == expected, response.text
        if expected == 200:
            current = response.json()["data"]

    update("document_request", "Provide certified transcript", 409)
    update("document_request", True, 422)
    update("applicant_reported", True)
    update("document_request", "Provide certified transcript")
    assert current["stage"] == "waiting"
    assert current["document_request"]["text"] == "Provide certified transcript"
    assert current["tasks"][0] == {
        "kind": "document_request",
        "requirement_id": None,
        "text": "Provide certified transcript",
    }
    c.close()
    c = client(runtime(tmp_path))
    records = {row["application_id"]: row for row in c.get("/api/home/journey").json()["data"]}
    assert records[str(first)] == current
    assert records[str(second)] == other
    detail = c.get(f"/api/applications/{first}").json()["data"]
    assert detail["status"]["next_action"]["description"] == "Provide certified transcript"
    update("document_request", None)
    assert current["document_request"] is None
    assert not current["tasks"]
    assert current["stage"] == "waiting"
    c.close()
