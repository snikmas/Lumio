"""Explicit links preserve local original identity and independent funding progress."""

import sqlite3
from uuid import UUID, uuid4

from test_browser_workspace import client, runtime
from test_document_library import draft, export_body
from test_funding_preparation import FUNDING_PATH, action, data
from test_funding_preparation import reviewed_call_clock as reviewed_call_clock

from study_abroad.infrastructure.documents import LocalDocumentStore

SYNTHETIC_PDF = b"%PDF-1.4 synthetic funding original"


def upload(browser, filename="synthetic-transcript.pdf", kind="transcript"):
    return data(
        browser.post(
            "/api/documents",
            content=SYNTHETIC_PDF,
            headers={
                "X-Action-ID": str(uuid4()),
                "X-Document-Name": filename,
                "X-Document-Kind": kind,
            },
        )
    )


def requirement_for(record, kind):
    return next(
        item["requirement_id"]
        for item in record["snapshot"]["catalogue"]["requirements"]
        if item["document_kind"] == kind
    )


def link_path(requirement_id, document_id, funding_path=FUNDING_PATH):
    return f"{funding_path}/checklist/{requirement_id}/documents/{document_id}"


def link_body(record, document):
    return action(
        funding_preparation_id=record["funding_preparation_id"],
        expected_revision=record["revision"],
        expected_document_version=document["version"],
    )


def assert_error(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code


def test_local_original_link_reopens_with_same_version_and_no_copy(tmp_path, monkeypatch):
    rt = runtime(tmp_path)
    with client(rt) as browser:
        document = upload(browser)
        document_id = document["document_id"]
        library = data(browser.get("/api/library"))
        profile = data(browser.get("/api/profile"))
        assert library["entries"][0]["entry_type"] == "original"
        record = data(browser.put(FUNDING_PATH, json=action()))
        assert record["document_links"] == []
        requirement_id = requirement_for(record, "transcript")
        path = link_path(requirement_id, document_id)
        body = link_body(record, document)
        # Emulate a preparation written before association was available.
        with sqlite3.connect(rt.applications.path) as db:
            db.execute(
                "UPDATE workflow_records SET payload=json_remove(payload, '$.document_links') "
                "WHERE kind='funding_preparation'"
            )
        assert data(browser.get(FUNDING_PATH))["record"] == record

        def unexpected_file_read(*_args):
            raise AssertionError("Associating metadata must not read the document content.")

        with monkeypatch.context() as patch:
            patch.setattr(LocalDocumentStore, "read", unexpected_file_read)
            saved = data(browser.put(path, json=body))
            assert data(browser.put(path, json=body)) == saved
            assert data(browser.put(path, json=link_body(saved, document))) == saved
        assert saved == {
            **record,
            "revision": record["revision"] + 1,
            "document_links": [
                {
                    "requirement_id": requirement_id,
                    "document_id": document_id,
                    "document_version": document["version"],
                }
            ],
        }
        assert data(browser.get("/api/library")) == library
        assert data(browser.get("/api/profile")) == profile
        assert data(browser.get("/api/applications")) == []
        assert data(browser.get("/api/chats")) == []
    assert [file.name for file in (tmp_path / "originals").iterdir()] == [f"{document_id}.pdf"]

    with client(runtime(tmp_path)) as browser:
        assert data(browser.get(FUNDING_PATH))["record"] == saved
        assert data(browser.put(path, json=body)) == saved
        download = browser.get(f"/api/documents/{document_id}/download")
        assert download.status_code == 200
        assert download.content == SYNTHETIC_PDF


def test_link_checks_selected_record_revision_original_version_and_requirement(tmp_path):
    with client(runtime(tmp_path)) as browser:
        document = upload(browser)
        document_id = document["document_id"]
        record = data(browser.put(FUNDING_PATH, json=action()))
        transcript = requirement_for(record, "transcript")
        language = requirement_for(record, "language_test")
        eligibility = requirement_for(record, None)
        path = link_path(transcript, document_id)
        assert (
            browser.put(
                path, json=link_body(record, document), headers={"X-CSRF-Token": "invalid"}
            ).status_code
            == 403
        )
        for field, value in (
            ("expected_revision", True),
            ("expected_document_version", 0),
            ("submit", True),
        ):
            assert (
                browser.put(path, json={**link_body(record, document), field: value}).status_code
                == 422
            )
        for field, value, code in (
            ("funding_preparation_id", str(uuid4()), "funding_conflict"),
            ("expected_document_version", 2, "funding_document_conflict"),
        ):
            response = browser.put(path, json={**link_body(record, document), field: value})
            assert_error(response, 409, code)
        for requirement in (eligibility, str(uuid4())):
            response = browser.put(
                link_path(requirement, document_id), json=link_body(record, document)
            )
            assert_error(response, 404, "funding_requirement_not_found")
        assert_error(
            browser.put(link_path(language, document_id), json=link_body(record, document)),
            409,
            "funding_document_invalid",
        )
        assert_error(
            browser.put(link_path(transcript, uuid4()), json=link_body(record, document)),
            404,
            "document_not_found",
        )
        assert data(browser.get(FUNDING_PATH))["record"] == record

        reviewed = data(
            browser.put(
                f"{FUNDING_PATH}/checklist/{eligibility}",
                json=action(expected_revision=record["revision"], reviewed=True),
            )
        )
        assert_error(browser.put(path, json=link_body(record, document)), 409, "funding_conflict")
        assert data(browser.get(FUNDING_PATH))["record"] == reviewed


def test_receipt_cannot_redirect_link_to_another_award_requirement_or_original(tmp_path):
    with client(runtime(tmp_path)) as browser:
        document = upload(browser)
        alternate = upload(browser, "other-synthetic-transcript.pdf")
        record = data(browser.put(FUNDING_PATH, json=action()))
        transcript = requirement_for(record, "transcript")
        language = requirement_for(record, "language_test")
        body = link_body(record, document)
        saved = data(browser.put(link_path(transcript, document["document_id"]), json=body))
        unsupported = f"/api/funding-preparations/{uuid4()}"
        for path in (
            link_path(transcript, document["document_id"], unsupported),
            link_path(language, document["document_id"]),
            link_path(transcript, alternate["document_id"]),
        ):
            assert_error(browser.put(path, json=body), 409, "action_conflict")
        assert_error(
            browser.put(
                link_path(transcript, document["document_id"], unsupported),
                json=link_body(saved, document),
            ),
            404,
            "funding_not_found",
        )
        assert data(browser.get(FUNDING_PATH))["record"] == saved


def test_existing_original_requires_preparation_and_writing_export_is_rejected(tmp_path):
    with client(runtime(tmp_path)) as browser:
        document = upload(browser)
        assert_error(
            browser.put(
                link_path(uuid4(), document["document_id"]),
                json=action(
                    funding_preparation_id=str(uuid4()),
                    expected_revision=1,
                    expected_document_version=1,
                ),
            ),
            404,
            "funding_not_found",
        )
        assert data(browser.get(FUNDING_PATH))["record"] is None

        draft_id = draft(browser)
        exported = data(browser.post(f"/api/writing/{draft_id}/library", json=export_body()))
        record = data(browser.put(FUNDING_PATH, json=action()))
        assert_error(
            browser.put(
                link_path(requirement_for(record, "transcript"), exported["document_id"]),
                json=link_body(record, exported),
            ),
            409,
            "funding_document_invalid",
        )
        assert data(browser.get(FUNDING_PATH))["record"] == record


def test_source_withdrawal_keeps_original_and_checklist_but_blocks_new_links(tmp_path):
    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.discovery import DiscoveryService
    from study_abroad.application.funding_preparation import CDE_AWARD_ID, FundingPreparationService

    rt = runtime(tmp_path)
    with client(rt) as browser:
        document = upload(browser)
        record = data(browser.put(FUNDING_PATH, json=action()))
        requirement = requirement_for(record, "transcript")
        linked = data(
            browser.put(
                link_path(requirement, document["document_id"]), json=link_body(record, document)
            )
        )
        reviewed = data(
            browser.put(
                f"{FUNDING_PATH}/checklist/{requirement}",
                json=action(expected_revision=linked["revision"], reviewed=True),
            )
        )
    workspace = BrowserWorkspace(rt)
    discovery = DiscoveryService(workspace, catalogue=[])
    service = FundingPreparationService(workspace, discovery)
    view = service.read(CDE_AWARD_ID)
    assert view["record"].model_dump(mode="json")["document_links"] == reviewed["document_links"]
    assert view["record"].reviewed_requirement_ids == [UUID(requirement)]
    assert view["source_status"] == "unavailable"
    assert view["handoff_url"] is None
    with client(runtime(tmp_path)) as browser:
        assert data(browser.get(FUNDING_PATH))["record"] == reviewed
        assert (
            browser.get(f"/api/documents/{document['document_id']}/download").content
            == SYNTHETIC_PDF
        )
