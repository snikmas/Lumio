"""Direct document association works without an agent session or cloud consent."""

from uuid import uuid4

from test_browser_profile import application, original
from test_browser_workspace import FIXTURES, client, runtime

from study_abroad.domain.models import ApplicationDraft


def request_body(document, version=1):
    return {
        "action_id": str(uuid4()),
        "expected_application_version": version,
        "document_id": document["document_id"],
        "expected_document_version": document["version"],
    }


def test_direct_attachment_without_chat_replays_and_survives_restart(tmp_path):
    rt = runtime(tmp_path)
    identifier = application(rt)
    with client(rt) as c:
        document = original(c)
        body = request_body(document)
        path = f"/api/applications/{identifier}/documents"
        first = c.post(path, json=body)
        assert first.status_code == 200, first.text
        assert first.json()["data"] == {
            "application_id": identifier,
            "document_id": document["document_id"],
            "application_version": 2,
        }
        assert c.post(path, json=body).json() == first.json()
        assert c.get("/api/chats").json()["data"] == []
        detail = c.get(f"/api/applications/{identifier}").json()["data"]
        assert [d["document_id"] for d in detail["documents"]] == [document["document_id"]]
        # A second explicit request is idempotent when the current revision is used.
        assert c.post(path, json=request_body(document, 2)).json() == first.json()
        assert c.get(f"/api/applications/{identifier}").json()["data"] == detail
    with client(runtime(tmp_path)) as c:
        assert c.post(path, json=body).json() == first.json()
        assert c.get(f"/api/applications/{identifier}").json()["data"] == detail
        assert c.get(f"/api/documents/{document['document_id']}/download").content.startswith(
            b"%PDF"
        )


def test_direct_attachment_rejects_stale_target_document_and_changed_request(tmp_path):
    rt = runtime(tmp_path)
    first_app = application(rt)
    other_draft = ApplicationDraft.model_validate_json((FIXTURES / "hku.json").read_text())
    second_app = str(rt.applications.save(other_draft))
    assert first_app != second_app
    with client(rt) as c:
        document = original(c)
        path = f"/api/applications/{first_app}/documents"
        mismatched_document = {**request_body(document), "expected_document_version": 2}
        assert c.post(path, json=mismatched_document).status_code == 409
        assert c.get(f"/api/applications/{first_app}").json()["data"]["documents"] == []
        body = request_body(document)
        assert c.post(path, json=body).status_code == 200
        stale = c.post(path, json=request_body(document))
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "application_conflict"
        # The same receipt cannot be redirected to a different application.
        assert c.post(f"/api/applications/{second_app}/documents", json=body).status_code == 409
        assert c.get(f"/api/applications/{second_app}").json()["data"]["documents"] == []
        assert (
            c.post(
                f"/api/applications/{uuid4()}/documents", json=request_body(document)
            ).status_code
            == 404
        )


def test_direct_attachment_keeps_browser_csrf_and_input_boundary(tmp_path):
    rt = runtime(tmp_path)
    identifier = application(rt)
    with client(rt) as c:
        document = original(c)
        path = f"/api/applications/{identifier}/documents"
        body = request_body(document)
        assert c.post(path, json=body, headers={"X-CSRF-Token": "wrong"}).status_code == 403
        assert c.post(path, json={**body, "expected_application_version": True}).status_code == 422
        assert c.post(path, json={**body, "expected_document_version": 0}).status_code == 422
        assert c.get(f"/api/applications/{identifier}").json()["data"]["documents"] == []
