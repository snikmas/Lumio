"""Confirmed profile and shared-original recovery against synthetic temp workspaces."""

from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

from test_browser_workspace import FIXTURES, client, runtime

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.domain.models import ApplicationDraft


def save(c, version=0, **fields):
    body = {
        "action_id": str(uuid4()),
        "expected_version": version,
        "confirmed": True,
        "fields": {"education": "Synthetic BSc", **fields},
    }
    result = c.put("/api/profile", json=body)
    assert result.status_code == 200, result.text
    return body, result.json()


def original(c):
    headers = {
        "X-Action-ID": str(uuid4()),
        "X-Document-Name": "synthetic.pdf",
        "X-Document-Kind": "transcript",
    }
    content = b"%PDF-1.4 synthetic original only"
    first = c.post("/api/documents", content=content, headers=headers)
    assert first.status_code == 200, first.text
    assert c.post("/api/documents", content=content, headers=headers).json() == first.json()
    return first.json()["data"]


def application(rt):
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    return str(rt.applications.save(draft))


def test_manual_profile_persists_replay_conflicts_and_shared_original(tmp_path):
    with client(runtime(tmp_path)) as c:
        assert c.get("/api/profile").json()["data"]["version"] == 0
        assert not c.get("/api/profile").json()["data"]["extraction"]["available"]
        body, saved = save(c, budget={"amount": "30000", "currency": "GBP", "period": "year"})
        assert c.put("/api/profile", json=body).json() == saved
        body["action_id"] = str(uuid4())
        stale = c.put("/api/profile", json=body)
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "profile_conflict"
        doc = original(c)
        link = {
            "action_id": str(uuid4()),
            "expected_version": 1,
            "document_id": doc["document_id"],
            "document_version": doc["version"],
        }
        linked = c.post("/api/profile/documents", json=link)
        assert linked.status_code == 200, linked.text
        assert c.post("/api/profile/documents", json=link).json() == linked.json()
        link.update(action_id=str(uuid4()), expected_version=2)
        assert c.post("/api/profile/documents", json=link).json() == linked.json()
        library = c.get("/api/documents").json()["data"]
        assert len(library) == 1
        assert library[0]["profile_associated"]
        assert library[0]["application_ids"] == []
        assert linked.json()["data"]["fields"] == saved["data"]["fields"]
        before = c.get("/api/profile").json()
    with client(runtime(tmp_path)) as c:
        assert c.get("/api/profile").json() == before
        assert c.get(f"/api/documents/{doc['document_id']}/download").content.startswith(b"%PDF")
        assert c.get("/api/documents").json()["data"] == library


def test_explicit_snapshot_isolated_from_profile_edits_and_invalidates_dependencies(tmp_path):
    rt = runtime(tmp_path)
    identifier = application(rt)
    with client(rt) as c:
        save(c)
        document = original(c)
        link = c.post(
            "/api/profile/documents",
            json={
                "action_id": str(uuid4()),
                "expected_version": 1,
                "document_id": document["document_id"],
                "document_version": 1,
            },
        )
        assert link.status_code == 200
        preview = c.get(f"/api/applications/{identifier}/profile-snapshot").json()["data"]
        detail_before = c.get(f"/api/applications/{identifier}").json()["data"]
        assert detail_before["profile_snapshot"] is None
        apply = {
            "action_id": str(uuid4()),
            "confirmed": True,
            "expected_profile_version": preview["expected_profile_version"],
            "expected_application_version": preview["expected_application_version"],
        }
        path = f"/api/applications/{identifier}/profile-snapshot"
        first = c.post(path, json=apply)
        assert first.status_code == 200, first.text
        assert c.post(path, json=apply).json() == first.json()
        detail = c.get(f"/api/applications/{identifier}").json()["data"]
        assert detail["profile_snapshot"]["fields"]["education"] == "Synthetic BSc"
        assert detail["documents"][0]["document_id"] == document["document_id"]
        assert c.get("/api/documents").json()["data"][0]["application_ids"] == [identifier]
        # Create a real dependent confirmation and administrative answers.
        with BrowserWorkspace(rt).workflow() as service:
            app = service.get_application(identifier)
            requirement = app.draft.requirements[0]
            service.confirm_applicant_facts(
                identifier,
                {
                    "facts": [
                        {
                            "key": "current_qualification",
                            "value": "Synthetic BSc",
                            "applicant_confirmed": True,
                        }
                    ],
                    "requirements": [
                        {
                            "requirement_id": str(requirement.requirement_id),
                            "fact_keys": ["profile.education"],
                            "applicant_confirmed_suitable": True,
                        }
                    ],
                },
            )
            service.prepare_administrative_answers(identifier)
            reviewed = service.prepare_submission_review(identifier)
        save(c, version=2, education="Corrected synthetic degree")
        # Profile edits leave the old application and review package untouched.
        with BrowserWorkspace(rt).workflow() as service:
            with service.records.transaction(write=False) as tx:
                state = tx.preparation(UUID(identifier))
                assert state.facts["profile.education"].value == "Synthetic BSc"
            assert state.confirmations and state.answers
            assert reviewed.application_version == service.get_application(identifier).version
        stale = c.post(path, json={**apply, "action_id": str(uuid4())})
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "profile_conflict"
        preview = c.get(path).json()["data"]
        body = {
            "action_id": str(uuid4()),
            "confirmed": True,
            "expected_profile_version": preview["expected_profile_version"],
            "expected_application_version": preview["expected_application_version"],
        }
        result = c.post(path, json=body)
        assert result.status_code == 200, result.text
        with BrowserWorkspace(rt).workflow() as service:
            with service.records.transaction(write=False) as tx:
                state = tx.preparation(UUID(identifier))
                assert state.facts["profile.education"].value == "Corrected synthetic degree"
                assert not state.confirmations and not state.answers
            assert service.get_application(identifier).version > reviewed.application_version
        stale = c.post(path, json={**body, "action_id": str(uuid4())})
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "application_conflict"


def test_concurrent_profile_changes_only_one_wins(tmp_path):
    with client(runtime(tmp_path)) as c:

        def update(value):
            return c.put(
                "/api/profile",
                json={
                    "action_id": str(uuid4()),
                    "expected_version": 0,
                    "confirmed": True,
                    "fields": {"education": value},
                },
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(update, ["Synthetic A", "Synthetic B"]))
        assert sorted(r.status_code for r in results) == [200, 409]
        assert c.get("/api/profile").json()["data"]["version"] == 1


def test_profile_input_validation_and_document_version(tmp_path):
    with client(runtime(tmp_path)) as c:
        for fields in (
            {"budget": {"amount": "0", "currency": "GBP", "period": "year"}},
            {"budget": {"amount": "100", "currency": "GBP"}},
            {"secret": "synthetic"},
        ):
            assert (
                c.put(
                    "/api/profile",
                    json={
                        "action_id": str(uuid4()),
                        "expected_version": 0,
                        "confirmed": True,
                        "fields": fields,
                    },
                ).status_code
                == 422
            )
        for confirmed in (False, 1, "true"):
            assert (
                c.put(
                    "/api/profile",
                    json={
                        "action_id": str(uuid4()),
                        "expected_version": 0,
                        "confirmed": confirmed,
                        "fields": {},
                    },
                ).status_code
                == 422
            )
        document = original(c)
        result = c.post(
            "/api/profile/documents",
            json={
                "action_id": str(uuid4()),
                "expected_version": 0,
                "document_id": document["document_id"],
                "document_version": 2,
            },
        )
        assert result.json()["error"]["code"] == "document_conflict"
        assert not c.get("/api/documents").json()["data"][0]["profile_associated"]
